/** GitHub pull request workflow: one comment, and the report for the action to upload. Informs, never blocks. */
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { analyze, type Input } from './analyze.ts';
import { Api, message, required, type CiInput } from './api.ts';
import { toHtml } from './html.ts';
import { MARKER, toMarkdown } from './markdown.ts';
import { toText } from './text.ts';

interface User {
  login: string;
  type: string;
}
interface Review {
  user: User | null;
  commit_id: string | null;
  state: string;
}
interface Comment {
  id: number;
  body?: string;
  user: User | null;
}
interface Event {
  pull_request?: { number: number; html_url: string; user: User; base: { sha: string; ref: string }; head: { sha: string } };
}

export function lastReview(reviews: Review[], author: string) {
  // GitHub lists them oldest first.
  const r = reviews.findLast((x) => x.user && x.user.type !== 'Bot' && x.user.login !== author && x.commit_id && x.state !== 'PENDING');
  return r && { who: r.user!.login, head: r.commit_id! };
}

export async function runGitHub({ git, env, log, html }: CiInput): Promise<number> {
  const repo = required(env, 'GITHUB_REPOSITORY');
  const pr = (JSON.parse(readFileSync(required(env, 'GITHUB_EVENT_PATH'), 'utf8')) as Event).pull_request;
  if (!pr) throw new Error('This is not a pull request event.');
  const api = new Api(env.GITHUB_API_URL || 'https://api.github.com', { Authorization: `Bearer ${required(env, 'GITHUB_TOKEN')}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
  // The checkout is usually too shallow to find where a branch started.
  const fork = async (head: string) => (await api.call<{ merge_base_commit: { sha: string } }>('GET', `/repos/${repo}/compare/${pr.base.sha}...${head}?per_page=1`)).merge_base_commit.sha;
  const head = pr.head.sha;
  const base = await fork(head);
  for (const sha of [base, head, pr.base.sha]) git.need(sha);

  // The event's base can be old, above all when a job runs again.
  const tip = git.tip(pr.base.ref);

  let since: Input['since'];
  try {
    const last = lastReview(await api.all<Review>(`/repos/${repo}/pulls/${pr.number}/reviews`), pr.user.login);
    if (last) {
      const from = await fork(last.head);
      git.need(from);
      git.need(last.head);
      since = { ...last, base: from };
    }
  } catch (err) {
    log(`Can't show what is new since the last review. ${message(err)}`);
  }

  const report = await analyze({ git, base, head, mapFrom: tip ?? pr.base.sha, ...(tip ? {} : { oldMap: true }), label: `${repo}#${pr.number}`, ...(since ? { since } : {}) });
  const blob = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/blob`;
  report.blob = { base: `${blob}/${base}/`, head: `${blob}/${head}/`, style: 'github' };
  report.url = pr.html_url;

  if (html) {
    const file = resolve(git.cwd, html);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, toHtml(report));
    log(`Report: ${file}`);
    // The action uploads the file first and then calls again without --html, to comment with its link.
    return 0;
  }

  // The runner obeys lines that start with "::", and a file name can.
  const stop = randomUUID();
  log(`::stop-commands::${stop}`);
  log(toText(report, report.views[0], true));
  log(`::${stop}::`);
  const options = env.FOCUS_REPORT_URL ? { reportUrl: env.FOCUS_REPORT_URL } : {};
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, toMarkdown(report, report.views[0], options));
  try {
    const comments = await api.all<Comment>(`/repos/${repo}/issues/${pr.number}/comments`);
    // A workflow's own token may not ask who it is, but it always posts as a bot.
    const me = await api.call<User>('GET', '/user').then((u) => u.login, () => undefined);
    const old = comments.find((c) => (me ? c.user?.login === me : c.user?.type === 'Bot') && c.body?.startsWith(MARKER));
    const body = toMarkdown(report, report.views[0], { ...options, ...(old?.body ? { previous: old.body } : {}) });
    if (old) await api.call('PATCH', `/repos/${repo}/issues/comments/${old.id}`, { body });
    else await api.call('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body });
    log(old ? 'Comment updated.' : 'Comment posted.');
  } catch (err) {
    // For example, pull requests from forks get a read-only token. The report is in the job summary then.
    log(`::warning::The comment couldn't be posted. ${message(err).replace(/[\r\n%]/g, ' ')}`);
  }
  return 0;
}
