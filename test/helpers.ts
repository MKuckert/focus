import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after } from 'node:test';
import { analyze } from '../src/analyze.ts';
import { Git } from '../src/git.ts';

export type Files = Record<string, string | Buffer | null>;

const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((f) => f()));

/** A throwaway repository. null deletes a file. */
export function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'focus-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Test');
  run('config', 'user.email', 'test@example.com');
  return {
    dir, run, git: new Git(dir),
    commit(files: Files): string {
      for (const [path, text] of Object.entries(files)) {
        const file = join(dir, path);
        mkdirSync(dirname(file), { recursive: true });
        if (text === null) rmSync(file);
        else writeFileSync(file, text);
      }
      run('add', '-A');
      run('commit', '-q', '--allow-empty', '-m', 'x');
      return run('rev-parse', 'HEAD');
    },
  };
}

export async function review(before: Files, after: Files) {
  const r = repo();
  const base = r.commit(before);
  const head = r.commit(after);
  return analyze({ git: r.git, base, head, mapFrom: base, label: 'test' });
}

export interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  headers: IncomingMessage['headers'];
}

/** A JSON API that answers from a function and records every call. */
export async function api(answer: (method: string, path: string) => unknown) {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const path = req.url!.replace(/\?.*/, '');
      calls.push({ method: req.method!, path, body: data ? JSON.parse(data) : undefined, headers: req.headers });
      const a = answer(req.method!, path);
      res.statusCode = a === undefined ? 404 : typeof a === 'number' ? a : 200;
      res.end(JSON.stringify(typeof a === 'number' || a === undefined ? {} : a));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanup.push(() => server.close());
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
