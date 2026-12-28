/** GitLab merge request pipeline: one comment, and the report as an artifact. Informs, never blocks. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { analyze, type Input } from './analyze.ts';
import { Api, message, required, type CiInput } from './api.ts';
import { toHtml } from './html.ts';
import { MARKER, toMarkdown } from './markdown.ts';
import { encodePart } from './summary.ts';
import { toText } from './text.ts';

interface User {
  id: number;
  username: string;
}
interface Note {
  id: number;
  body: string;
  system: boolean;
  type: string | null;
  created_at: string;
  author: User;
  position?: { head_sha?: string };
}
interface Version {
  head_commit_sha: string;
  base_commit_sha: string;
  created_at: string;
}

/** Exit code when the report exists, but something like the comment failed. The job template shows it as a warning. */
const TROUBLE = 2;

/** GitLab runs lines that start with a slash as commands, with the rights of the token's owner. */
const noQuickActions = (s: string) => s.replace(/^(\s*)\//gm, '$1\\/');

/** The last approval or diff comment by a person who isn't the author, and the version it was about. */
export function lastReview(notes: Note[], versions: Version[], authorId: number, botId: number) {
  const newest = [...versions].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const n of [...notes].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    if (n.author.id === authorId || n.author.id === botId || /^(project|group)_\d+_bot/.test(n.author.username)) continue;
    if (n.system ? !n.body.startsWith('approved this merge request') : n.type !== 'DiffNote') continue;
    // GitLab moves a comment's position along with every push, and a comment can come late on an old version. The older one is safe.
    const dated = newest.findIndex((v) => Date.parse(v.created_at) <= Date.parse(n.created_at));
    const version = dated < 0 ? undefined : newest[Math.max(dated, n.system ? -1 : newest.findIndex((v) => v.head_commit_sha === n.position?.head_sha))];
    if (version) return { who: n.author.username, base: version.base_commit_sha, head: version.head_commit_sha };
  }
  return undefined;
}

export async function runGitLab({ git, env, log, html }: CiInput): Promise<number> {
  const need = (name: string) => required(env, name);
  const iid = need('CI_MERGE_REQUEST_IID');
  const project = need('CI_MERGE_REQUEST_PROJECT_ID');
  const target = need('CI_MERGE_REQUEST_TARGET_BRANCH_NAME');
  const base = need('CI_MERGE_REQUEST_DIFF_BASE_SHA');
  // In a merged results pipeline CI_COMMIT_SHA is a temporary merge, and this is the branch's own commit.
  const head = env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA || need('CI_COMMIT_SHA');
  // In a pipeline that runs in the fork, "origin" is the fork, whose copy of the target branch proves nothing.
  // The target project can be read from there if it is public, or if the runner's git has access.
  const inFork = !!env.CI_PROJECT_ID && env.CI_PROJECT_ID !== project;
  git.need(base);
  git.need(head);
  const url = env.CI_MERGE_REQUEST_PROJECT_URL;
  const tip = !inFork ? git.tip(target) : url ? git.tip(target, `${url}.git`) : undefined;

  let trouble = false;
  const warn = (s: string) => {
    trouble = true;
    log(`WARNING: ${s}`);
  };

  const token = env.FOCUS_TOKEN?.trim();
  let api: Api | undefined;
  let me: User | undefined;
  let notes: Note[] = [];
  let since: Input['since'];
  const mr = `/projects/${encodeURIComponent(project)}/merge_requests/${encodeURIComponent(iid)}`;
  if (token) {
    try {
      const client = new Api(need('CI_API_V4_URL'), { 'PRIVATE-TOKEN': token });
      const [info, user, list, versions] = await Promise.all([client.call<{ author: User }>('GET', mr), client.call<User>('GET', '/user'), client.all<Note>(`${mr}/notes?sort=desc&order_by=created_at`), client.all<Version>(`${mr}/versions`)]);
      [api, me, notes] = [client, user, list];
      since = lastReview(list, versions, info.author.id, user.id);
    } catch (err) {
      warn(`The GitLab API can't be used, so there is no comment. ${message(err)}`);
    }
  } else if (inFork) log('No comment, because pipelines in a fork have no FOCUS_TOKEN.');
  else warn('No comment, because FOCUS_TOKEN is not set. If you set it, check that it isn\'t "protected": those are hidden from unprotected branches.');
  if (since) {
    try {
      git.need(since.base);
      git.need(since.head);
    } catch (err) {
      log(`Can't show what is new since the last review. ${message(err)}`);
      since = undefined;
    }
  }

  const report = await analyze({ git, base, head, mapFrom: tip ?? base, ...(tip ? {} : { oldMap: true }), label: `${env.CI_MERGE_REQUEST_PROJECT_PATH ?? project}!${iid}`, ...(since ? { since } : {}) });
  const source = env.CI_MERGE_REQUEST_SOURCE_PROJECT_URL || env.CI_PROJECT_URL;
  if (source) report.blob = { base: `${source}/-/blob/${base}/`, head: `${source}/-/blob/${head}/`, style: 'gitlab' };
  if (env.CI_MERGE_REQUEST_PROJECT_URL) report.url = `${env.CI_MERGE_REQUEST_PROJECT_URL}/-/merge_requests/${iid}`;
  log(toText(report, report.views[0], true));

  let reportUrl: string | undefined;
  if (html) {
    const file = resolve(git.cwd, html);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, toHtml(report));
    const inside = relative(env.CI_PROJECT_DIR || git.cwd, file);
    // Works as soon as the job has uploaded its artifacts.
    if (env.CI_JOB_URL && !inside.startsWith('..') && !isAbsolute(inside)) reportUrl = `${env.CI_JOB_URL}/artifacts/file/${inside.split(/[\\/]/).map(encodePart).join('/')}`;
    log(`Report: ${reportUrl ?? file}`);
  }

  if (api && me) {
    // Only our own: someone else's comment may just quote the marker.
    const old = notes.find((n) => n.author.id === me.id && n.body.startsWith(MARKER));
    const body = noQuickActions(toMarkdown(report, report.views[0], { ...(reportUrl ? { reportUrl } : {}), ...(old ? { previous: old.body } : {}) }));
    try {
      if (old) await api.call('PUT', `${mr}/notes/${old.id}`, { body });
      else await api.call('POST', `${mr}/notes`, { body });
      log(old ? 'Comment updated.' : 'Comment posted.');
    } catch (err) {
      warn(`The comment couldn't be posted. ${message(err)}`);
    }
  }
  return trouble ? TROUBLE : 0;
}
