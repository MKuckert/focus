import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runGitHub } from '../src/github.ts';
import { lastReview, runGitLab } from '../src/gitlab.ts';
import { toHtml } from '../src/html.ts';
import { MARKER, toMarkdown } from '../src/markdown.ts';
import { toText } from '../src/text.ts';
import { api, repo, review } from './helpers.ts';

const MAP = JSON.stringify({ areas: [{ name: 'gate', check: 'Still denies', level: 'critical', code: ['a.go'] }] });
const before = { '.focus.json': MAP, 'a.go': 'package a\n\nfunc x() {\n\ta()\n}\n', 'b.md': 'x\n' };
const after = { 'a.go': 'package a\n\nfunc x() {\n\tb()\n}\n', 'b.md': 'y\n' };

/** A clone with main and a feature branch, like a CI checkout. */
function change() {
  const origin = repo();
  const base = origin.commit(before);
  origin.run('checkout', '-q', '-b', 'feature');
  const first = origin.commit(after);
  const head = origin.commit({ 'b.md': 'z\n' });
  origin.run('config', 'uploadpack.allowAnySHA1InWant', 'true');
  const work = repo();
  work.run('remote', 'add', 'origin', `file://${origin.dir}`);
  work.run('fetch', '-q', '--depth=1', 'origin', head);
  work.run('checkout', '-q', head);
  return { origin, work, base, first, head };
}

test('names from the change cannot break the page, the comment or the terminal', async () => {
  const nasty = '</script><img src=x onerror=alert(1)>\u001b[31m.md';
  const r = await review({ '.focus.json': JSON.stringify({ areas: [{ name: 'all', check: 'c', code: ['**'] }] }) }, { [nasty.replace('/', '')]: '</script><!--\n', 'a`b @all [x](y).md': '/close\n' });
  const html = toHtml(r);
  assert.equal(html.match(/<\/script>/g)!.length, 2);
  assert.ok(!html.includes('<img'));
  assert.ok(!toText(r, r.views[0], false).includes('\u001b'));
  const md = toMarkdown(r, r.views[0]);
  assert.ok(md.includes('`` a`b @all [x](y).md ``'));
  assert.ok(md.split('\n').every((l) => !l.startsWith('/')));
});

test('the report page allows exactly its own script', () => {
  const html = readFileSync('dist/report.html', 'utf8');
  assert.match(html, /default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-/);
  assert.ok(!/https?:\/\/(?!github\.com\/yuvraj|www\.w3\.org)/.test(html.replace(/https\?:/g, '')));
});

test('ticks stay until their area changes', async () => {
  const r = await review(before, after);
  const first = toMarkdown(r, r.views[0]);
  const ticked = first.replace('- [ ]', '- [x]');
  assert.match(toMarkdown(r, r.views[0], { previous: ticked }), /- \[x\] \*\*gate/);
  const other = await review(before, { ...after, 'a.go': 'package a\n\nfunc x() {\n\tc()\n}\n' });
  assert.match(toMarkdown(other, other.views[0], { previous: ticked }), /- \[ \] \*\*gate/);
});

const gitlabEnv = (c: ReturnType<typeof change>, url: string): NodeJS.ProcessEnv => ({
  CI_MERGE_REQUEST_IID: '7', CI_MERGE_REQUEST_PROJECT_ID: '1', CI_PROJECT_ID: '1', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main',
  CI_MERGE_REQUEST_DIFF_BASE_SHA: c.base, CI_COMMIT_SHA: c.head, CI_API_V4_URL: url, CI_PROJECT_URL: 'https://gl.example/g/p', CI_MERGE_REQUEST_PROJECT_URL: 'https://gl.example/g/p',
  CI_MERGE_REQUEST_PROJECT_PATH: 'g/p', CI_JOB_URL: 'https://gl.example/g/p/-/jobs/5', CI_PROJECT_DIR: c.work.dir, FOCUS_TOKEN: 'secret',
});

test('gitlab: posts a comment, then updates it, from a shallow checkout', async () => {
  const c = change();
  let notes: unknown[] = [];
  const versions = [{ head_commit_sha: c.head, base_commit_sha: c.base, created_at: '2026-01-03T00:00:00Z' }, { head_commit_sha: c.first, base_commit_sha: c.base, created_at: '2026-01-01T00:00:00Z' }];
  const server = await api((method, path) => (path.endsWith('/user') ? { id: 9, username: 'bot' } : path.endsWith('/notes') ? (method === 'GET' ? notes : {}) : path.endsWith('/versions') ? versions : path.endsWith('/merge_requests/7') ? { author: { id: 1, username: 'author' } } : method === 'PUT' ? {} : undefined));
  const logs: string[] = [];
  const run = () => runGitLab({ git: c.work.git, env: gitlabEnv(c, server.url), log: (s) => logs.push(s), html: 'focus-report/index.html' });
  assert.equal(await run(), 0, logs.join('\n'));
  const post = server.calls.find((x) => x.method === 'POST')!;
  const body = post.body!.body as string;
  assert.equal(post.headers['private-token'], 'secret');
  assert.ok(body.startsWith(MARKER));
  assert.ok(body.includes('https://gl.example/g/p/-/jobs/5/artifacts/file/focus-report/index.html'));
  assert.ok(body.includes(`https://gl.example/g/p/-/blob/${c.head}/a.go#L3-5`));
  assert.ok(readFileSync(join(c.work.dir, 'focus-report/index.html'), 'utf8').includes('g/p!7'));
  assert.ok(!logs.join('\n').includes('secret'));

  notes = [
    { id: 3, body: `${MARKER} quoted`, system: false, type: null, created_at: '2026-01-02T00:00:00Z', author: { id: 2, username: 'ann' } },
    { id: 4, body, system: false, type: null, created_at: '2026-01-02T00:00:00Z', author: { id: 9, username: 'bot' } },
    { id: 5, body: 'approved this merge request', system: true, type: null, created_at: '2026-01-02T00:00:00Z', author: { id: 2, username: 'ann' } },
  ];
  assert.equal(await run(), 0);
  const put = server.calls.find((x) => x.method === 'PUT')!;
  assert.ok(put.path.endsWith('/notes/4'));
  assert.match(put.body!.body as string, /Since `ann` reviewed `\w{8}`: 1 change new or different/);
});

test('gitlab: without a working API the report still exists, and the job says so', async () => {
  const c = change();
  const server = await api(() => 401);
  const logs: string[] = [];
  const env = gitlabEnv(c, server.url);
  assert.equal(await runGitLab({ git: c.work.git, env, log: (s) => logs.push(s), html: 'r.html' }), 2);
  assert.ok(logs.some((l) => l.includes('answered 401')));
  assert.ok(readFileSync(join(c.work.dir, 'r.html'), 'utf8').length > 1000);
  delete env.FOCUS_TOKEN;
  assert.equal(await runGitLab({ git: c.work.git, env, log: () => {} }), 2);
});

test('gitlab: the last review skips the author, bots and plain comments', () => {
  const note = (id: number, type: string | null, day: number, username = 'ann') => ({ id: day, body: 'x', system: false, type, created_at: `2026-01-0${day}T00:00:00Z`, author: { id, username }, position: { head_sha: 'h1' } });
  const v = [{ head_commit_sha: 'h1', base_commit_sha: 'b1', created_at: '2026-01-01T00:00:00Z' }];
  assert.deepEqual(lastReview([note(2, 'DiffNote', 2), note(1, 'DiffNote', 3), note(3, null, 4), note(5, 'DiffNote', 5, 'project_1_bot')], v, 1, 9), { who: 'ann', base: 'b1', head: 'h1' });
  assert.equal(lastReview([], v, 1, 9), undefined);
  // A comment written on an old version after a newer one arrived is about the old one.
  const both = [...v, { head_commit_sha: 'h2', base_commit_sha: 'b1', created_at: '2026-01-01T12:00:00Z' }];
  assert.equal(lastReview([note(2, 'DiffNote', 2)], both, 1, 9)?.head, 'h1');
  // GitLab moves a comment's position along with every push, so only its date tells which version it was about.
  const later = [...v, { head_commit_sha: 'h2', base_commit_sha: 'b1', created_at: '2026-01-05T00:00:00Z' }];
  assert.equal(lastReview([Object.assign(note(2, 'DiffNote', 2), { position: { head_sha: 'h2' } })], later, 1, 9)?.head, 'h1');
});

test('github: writes the report, then comments with its link', async () => {
  const c = change();
  const server = await api((method, path) =>
    path.includes('/compare/') ? { merge_base_commit: { sha: c.base } } : path.endsWith('/reviews') ? [{ user: { login: 'ann', type: 'User' }, commit_id: c.first, state: 'APPROVED' }] : path.endsWith('/comments') ? (method === 'GET' ? [] : {}) : undefined);
  const event = join(c.work.dir, '..', `${c.head}.json`);
  writeFileSync(event, JSON.stringify({ pull_request: { number: 4, html_url: 'https://github.com/o/r/pull/4', user: { login: 'me', type: 'User' }, base: { sha: c.base }, head: { sha: c.head } } }));
  const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_API_URL: server.url, GITHUB_TOKEN: 't' };
  await runGitHub({ git: c.work.git, env, log: () => {}, html: 'f.html' });
  assert.ok(!server.calls.some((x) => x.method === 'POST'));
  await runGitHub({ git: c.work.git, env: { ...env, FOCUS_REPORT_URL: 'https://github.com/o/r/artifact' }, log: () => {} });
  const body = server.calls.find((x) => x.method === 'POST')!.body!.body as string;
  assert.ok(body.includes('(https://github.com/o/r/artifact)'));
  assert.ok(body.includes(`https://github.com/o/r/blob/${c.head}/a.go#L3-L5`));
  assert.ok(body.includes('Since `ann` reviewed'));
});

test('command line: reviews uncommitted and new files without touching the index', () => {
  const g = repo();
  g.commit(before);
  g.run('checkout', '-q', '-b', 'feature');
  writeFileSync(join(g.dir, 'a.go'), after['a.go']);
  writeFileSync(join(g.dir, 'new.go'), 'package a\n');
  const cli = (...args: string[]) => execFileSync('node', [resolve('dist/cli.js'), ...args], { cwd: g.dir, encoding: 'utf8' });
  const out = cli();
  assert.match(out, /CRITICAL {2}gate: Still denies\n {2}a\.go:4 {2}x {2}\+1 −1/);
  assert.match(out, /new\.go is new next to marked code/);
  assert.equal(g.run('status', '--porcelain'), 'M a.go\n?? new.go');
  assert.match(cli('check'), /is fine/);
  assert.equal(spawnSync('node', [resolve('dist/cli.js'), 'nope'], { cwd: g.dir }).status, 1);
});

test('command line: check does not pass on control characters from the map', () => {
  const g = repo();
  g.commit({ '.focus.json': JSON.stringify({ '\u001b[31m': 1, areas: [{ name: '\u001b[2J', check: 'c', code: ['\u001b]0;x'] }] }) });
  const out = spawnSync('node', [resolve('dist/cli.js'), 'check'], { cwd: g.dir, encoding: 'utf8' });
  assert.equal(out.status, 1);
  assert.match(out.stdout, /matches nothing/);
  assert.ok(!(out.stdout + out.stderr).includes('\u001b'));
});

test('github: updates its own comment, also with a personal token', async () => {
  const c = change();
  const comments = [{ id: 1, body: `${MARKER} by someone else`, user: { login: 'ann', type: 'User' } }, { id: 2, body: `${MARKER} mine`, user: { login: 'me', type: 'User' } }];
  const server = await api((method, path) =>
    path === '/user' ? { login: 'me' } : path.includes('/compare/') ? { merge_base_commit: { sha: c.base } } : path.endsWith('/reviews') ? [] : path.endsWith('/issues/4/comments') ? comments : method === 'PATCH' ? {} : undefined);
  const event = join(c.work.dir, '.git', 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 4, html_url: 'https://github.com/o/r/pull/4', user: { login: 'x', type: 'User' }, base: { sha: c.base }, head: { sha: c.head } } }));
  await runGitHub({ git: c.work.git, env: { GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_API_URL: server.url, GITHUB_TOKEN: 't' }, log: () => {} });
  assert.deepEqual(server.calls.filter((x) => x.method !== 'GET').map((x) => `${x.method} ${x.path}`), ['PATCH /repos/o/r/issues/comments/2']);
});

test('gitlab: a pipeline in a fork uses the map of the target project', async () => {
  const c = change();
  c.origin.run('checkout', '-q', 'main');
  c.origin.commit({ '.focus.json': JSON.stringify({ areas: [{ name: 'docs', check: 'c', level: 'critical', code: ['b.md'] }] }) });
  symlinkSync(c.origin.dir, `${c.origin.dir}.git`);
  // In a fork, origin has an old copy of the target branch.
  const run = async (project: string) => {
    const logs: string[] = [];
    const env = { ...gitlabEnv(c, 'http://127.0.0.1:1'), CI_PROJECT_ID: '2', CI_MERGE_REQUEST_PROJECT_URL: project, FOCUS_TOKEN: '' };
    assert.equal(await runGitLab({ git: c.work.git, env, log: (s) => logs.push(s) }), 0);
    return logs.join('\n');
  };
  try {
    const good = await run(`file://${c.origin.dir}`);
    assert.match(good, /docs/);
    assert.doesNotMatch(good, /couldn't be read/);
  } finally {
    unlinkSync(`${c.origin.dir}.git`);
  }
  const bad = await run(`file://${c.origin.dir}/nope`);
  assert.match(bad, /gate/);
  assert.match(bad, /current map of the target branch couldn't be read/);
});

test('a review of the current version is a baseline too', async () => {
  const c = change();
  const server = await api((method, path) =>
    path.includes('/compare/') ? { merge_base_commit: { sha: c.base } } : path.endsWith('/reviews') ? [{ user: { login: 'ann', type: 'User' }, commit_id: c.head, state: 'APPROVED' }] : path.endsWith('/comments') ? (method === 'GET' ? [] : {}) : undefined);
  const event = join(c.work.dir, '.git', 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 4, html_url: 'https://github.com/o/r/pull/4', user: { login: 'me', type: 'User' }, base: { sha: c.base }, head: { sha: c.head } } }));
  await runGitHub({ git: c.work.git, env: { GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_API_URL: server.url, GITHUB_TOKEN: 't' }, log: () => {} });
  assert.match(server.calls.find((x) => x.method === 'POST')!.body!.body as string, /Since `ann` reviewed `\w{8}`: nothing new/);

  const gl = await api((method, path) => (path.endsWith('/user') ? { id: 9, username: 'bot' } : path.endsWith('/notes') ? (method === 'GET' ? [{ id: 5, body: 'approved this merge request', system: true, type: null, created_at: '2026-01-04T00:00:00Z', author: { id: 2, username: 'ann' } }] : {}) : path.endsWith('/versions') ? [{ head_commit_sha: c.head, base_commit_sha: c.base, created_at: '2026-01-03T00:00:00Z' }] : { author: { id: 1, username: 'author' } }));
  assert.equal(await runGitLab({ git: c.work.git, env: gitlabEnv(c, gl.url), log: () => {} }), 0);
  assert.match(gl.calls.find((x) => x.method === 'POST')!.body!.body as string, /Since `ann` reviewed `\w{8}`: nothing new/);
});

test("the comment for the change's own map doesn't claim to use the target branch's", async () => {
  const r = await review({ 'a.go': before['a.go'] }, { '.focus.json': MAP, 'a.go': after['a.go'] });
  assert.match(toMarkdown(r, r.views[0]), /has no `\.focus\.json` yet[\s\S]*use the target branch's map/);
  assert.doesNotMatch(toMarkdown(r, r.views[1]!), /has no `\.focus\.json` yet|use the target branch's map/);
});

test('parentheses in a path do not end its link', async () => {
  const r = await review({ '.focus.json': MAP.replace('a.go', '**') }, { 'fix).go': 'package a\n' });
  r.blob = { base: 'https://x/b/', head: 'https://x/h/', style: 'github' };
  assert.ok(toMarkdown(r, r.views[0]).includes('(https://x/h/fix%29.go#L1)'));
});

test('github: file names cannot give the runner commands, and a failed comment does not fail the job', async () => {
  const c = change();
  c.work.run('checkout', '-q', '-b', 'evil');
  const head = c.work.commit({ '::error::pwned': 'x\n' });
  const server = await api((method, path) => (path.includes('/compare/') ? { merge_base_commit: { sha: c.base } } : path.endsWith('/reviews') ? [] : path.endsWith('/comments') && method === 'GET' ? [] : 502));
  const event = join(c.work.dir, '.git', 'event.json');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 4, html_url: 'https://github.com/o/r/pull/4', user: { login: 'x', type: 'User' }, base: { sha: c.base }, head: { sha: head } } }));
  const logs: string[] = [];
  assert.equal(await runGitHub({ git: c.work.git, env: { GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_API_URL: server.url, GITHUB_TOKEN: 't' }, log: (s) => logs.push(s) }), 0);
  const lines = logs.join('\n').split('\n').map((l) => l.trim());
  const stop = lines.findIndex((l) => l.startsWith('::stop-commands::'));
  const end = lines.indexOf(`::${lines[stop]!.slice('::stop-commands::'.length)}::`);
  const evil = lines.findIndex((l) => l.startsWith('::error::pwned'));
  assert.ok(stop >= 0 && stop < evil && evil < end);
  assert.ok(lines[stop]!.length > 40);
  assert.ok(lines.slice(end).some((l) => l.startsWith('::warning::') && l.includes('502')));
});

test('a pattern hit in an area is named with its check, and only raises its own unit', async () => {
  const m = JSON.stringify({ areas: [{ name: 'ui', check: 'looks ok', level: 'medium', code: ['a.go'] }], patterns: [{ name: 'Raw SQL', check: 'no injection', level: 'critical', match: 'query' }, { name: 'Todo', check: 'finish it', match: 'todo' }] });
  const go = (a: string, b: string) => `package a\n\nfunc x() {\n\t${a}\n}\n\nfunc y() {\n\t${b}\n}\n`;
  const r = await review({ '.focus.json': m, 'a.go': go('a()', 'b()') }, { 'a.go': go('query()', 'todo()') });
  const md = toMarkdown(r, r.views[0]);
  assert.match(md, /\*\*Raw SQL\*\* \(critical\): no injection.*\n {2}- `x`.*also in ui: looks ok\n- \[ \] \*\*ui\*\* \(medium\): looks ok.*\n {2}- `y`.*also in Todo: finish it/);
  const text = toText(r, r.views[0], false);
  assert.match(text, /CRITICAL {2}Raw SQL: no injection\n.*x.*also in ui: looks ok\n\nMEDIUM {2}ui: looks ok\n.*y.*also in Todo: finish it/);
});

test('github: uses the map at the tip of the target branch', async () => {
  const c = change();
  c.origin.run('checkout', '-q', 'main');
  c.origin.commit({ '.focus.json': JSON.stringify({ areas: [{ name: 'docs', check: 'c', level: 'critical', code: ['b.md'] }] }) });
  const server = await api((method, path) => (path.includes('/compare/') ? { merge_base_commit: { sha: c.base } } : path.endsWith('/comments') && method !== 'GET' ? {} : path === '/user' ? 403 : []));
  const event = join(c.work.dir, '.git', 'event.json');
  const run = async (ref: string) => {
    writeFileSync(event, JSON.stringify({ pull_request: { number: 4, html_url: 'https://github.com/o/r/pull/4', user: { login: 'x', type: 'User' }, base: { sha: c.base, ref }, head: { sha: c.head } } }));
    await runGitHub({ git: c.work.git, env: { GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: event, GITHUB_API_URL: server.url, GITHUB_TOKEN: 't' }, log: () => {} });
    return server.calls.filter((x) => x.method === 'POST').at(-1)!.body!.body as string;
  };
  assert.match(await run('main'), /\*\*docs\*\*/);
  const old = await run('gone');
  assert.match(old, /\*\*gate\*\*/);
  assert.match(old, /current map of the target branch couldn't be read/);
});

test('patterns with one name and two checks show both', async () => {
  const p = (check: string, match: string) => ({ name: 'Raw SQL', check, match });
  const r = await review({ '.focus.json': JSON.stringify({ patterns: [p('No user input', 'aaa'), p('Has a limit', 'bbb')] }) }, { 'a.txt': 'aaa\n', 'b.txt': 'bbb\n' });
  assert.match(toMarkdown(r, r.views[0]), /Raw SQL\*\* \(medium\): No user input Has a limit/);
});

test('a broken map is not mistaken for nothing to read', async () => {
  const r = await review({ '.focus.json': '{ "areas": [], }', 'a.go': before['a.go'] }, { 'a.go': after['a.go'] });
  const md = toMarkdown(r, r.views[0]);
  assert.match(md, /### Nothing is marked/);
  assert.match(md, /`\.focus\.json` can't be read, so nothing is marked/);
  assert.match(toText(r, r.views[0], false), /\.focus\.json can't be read, so nothing is marked/);
  const none = await review({ 'a.go': before['a.go'] }, { 'a.go': after['a.go'] });
  assert.match(toMarkdown(none, none.views[0]), /### Nothing is marked/);
});

test('command line: the report is not part of the next review, and a clone without history says so', () => {
  const c = change();
  const g = repo();
  g.commit(before);
  g.run('checkout', '-q', '-b', 'feature');
  writeFileSync(join(g.dir, 'a.go'), after['a.go']);
  const cli = (cwd: string, ...args: string[]) => spawnSync('node', [resolve('dist/cli.js'), ...args], { cwd, encoding: 'utf8' });
  mkdirSync(join(g.dir, 'sub'));
  for (let i = 0; i < 2; i++) assert.match(cli(join(g.dir, 'sub'), '--html', 'report.html').stdout, /of 1 change closely/);
  c.origin.run('checkout', '-q', 'main');
  c.origin.commit({ 'theirs.txt': 'x\n' });
  c.work.run('fetch', '-q', '--depth=1', 'origin', 'main:refs/remotes/origin/main');
  const out = cli(c.work.dir);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /git fetch --unshallow/);
});
