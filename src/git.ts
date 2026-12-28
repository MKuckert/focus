import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { isAscii, isUtf8 } from 'node:buffer';

export interface ChangedFile {
  status: 'added' | 'deleted' | 'changed';
  oldPath: string;
  newPath: string;
  oldMode: string;
  newMode: string;
  oldText: string;
  newText: string;
  /** Object ids, to tell versions of a binary apart. */
  oldId: string;
  newId: string;
  /** Not text. The text of that side is empty then. */
  oldBinary: boolean;
  newBinary: boolean;
  /** One side is UTF-8 and the other isn't. */
  recoded: boolean;
  /** The line endings changed, on all lines or on some. */
  newEndings: boolean;
}

function endings(s: string): string {
  const all = s.split('\n').length - 1;
  const crlf = s.split('\r\n').length - 1;
  return !all ? '' : !crlf ? 'LF' : crlf === all ? 'CRLF' : 'mixed';
}

/** Text that isn't UTF-8 is read byte by byte, so different bytes never look the same. */
const decode = (b: Buffer) => (isUtf8(b) ? b.toString('utf8') : new TextDecoder('windows-1252').decode(b));

const SUBMODULE = '160000';
const NO_OBJECT = /^0+$/;

/** Reads a repository as data: only git objects, no working tree files, no textconv or external diff tools. */
export class Git {
  readonly cwd: string;
  constructor(cwd: string) {
    this.cwd = cwd;
  }

  run(args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}): string {
    return this.bytes(args, opts).toString('utf8');
  }

  private bytes(args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}): Buffer {
    try {
      return execFileSync('git', args, { cwd: this.cwd, maxBuffer: 2 ** 30, input: opts.input ?? '', env: { ...(opts.env ?? process.env), GIT_TERMINAL_PROMPT: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      const e = err as { stderr?: Buffer; message: string };
      throw new Error(`git ${args[0]} failed: ${e.stderr?.toString().trim() || e.message}`);
    }
  }

  try(args: string[]): string | undefined {
    try {
      return this.run(args).trim();
    } catch {
      return undefined;
    }
  }

  commit(rev: string): string {
    const sha = this.try(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
    if (!sha) throw new Error(`"${rev}" is not a commit in this repository`);
    return sha;
  }

  /** Makes sure a commit is here. CI checkouts often hold only a few. */
  need(sha: string) {
    const has = () => this.try(['cat-file', '-e', `${sha}^{commit}`]) !== undefined;
    if (has()) return;
    // --depth on a full clone would cut its history.
    const depth = this.try(['rev-parse', '--is-shallow-repository']) === 'true' ? ['--depth=1'] : [];
    this.run(['fetch', '--quiet', '--no-tags', ...depth, 'origin', sha]);
    if (!has()) throw new Error(`Commit ${sha} is not available. Try a full checkout (depth 0).`);
  }

  /** The newest commit of a branch. */
  tip(branch: string, remote = 'origin'): string | undefined {
    const depth = this.try(['rev-parse', '--is-shallow-repository']) === 'true' ? ['--depth=1'] : [];
    if (this.try(['fetch', '--quiet', '--no-tags', ...depth, remote, `refs/heads/${branch}`]) === undefined) return undefined;
    return this.try(['rev-parse', 'FETCH_HEAD']);
  }

  /** The working tree as a git tree, with uncommitted and new files, but without changes to one of them. The real index stays untouched. */
  snapshot(except?: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'focus-'));
    try {
      const index = join(dir, 'index');
      const real = this.run(['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
      if (existsSync(real)) {
        copyFileSync(real, index);
        // Git compares contents only for files changed since the index was written. A copy with a new date would hide edits.
        const date = statSync(real).mtimeMs / 1000 - 1;
        utimesSync(index, date, date);
      }
      const env = { ...process.env, GIT_INDEX_FILE: index };
      const top = this.run(['rev-parse', '--show-toplevel']).trim();
      const path = except && relative(top, join(top, this.run(['rev-parse', '--show-prefix']).trim(), relative(this.cwd, resolve(this.cwd, except))));
      this.run(['-C', top, 'add', '-A', ...(path && !path.startsWith('..') ? ['--', '.', `:(exclude,top,literal)${path}`] : [])], { env });
      return this.run(['write-tree'], { env }).trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  file(rev: string, path: string): string | undefined {
    if (this.try(['cat-file', '-e', `${rev}:${path}`]) === undefined) return undefined;
    return this.run(['cat-file', 'blob', `${rev}:${path}`]);
  }

  paths(rev: string): string[] {
    return this.run(['ls-tree', '-r', '-z', '--full-tree', '--name-only', rev]).split('\0').filter(Boolean);
  }

  changes(base: string, head: string): ChangedFile[] {
    const fields = this.run(['diff-tree', '-r', '-z', '-M', '--raw', '--no-abbrev', '--full-index', base, head]).split('\0');
    const files: ChangedFile[] = [];
    for (let i = 0; i + 1 < fields.length; ) {
      const [oldMode, newMode, oldId, newId, letter] = fields[i++]!.slice(1).split(' ') as [string, string, string, string, string];
      const oldPath = fields[i++]!;
      const newPath = /^[RC]/.test(letter) ? fields[i++]! : oldPath;
      files.push({ status: letter[0] === 'A' ? 'added' : letter[0] === 'D' ? 'deleted' : 'changed', oldPath, newPath, oldMode, newMode, oldId, newId, oldText: '', newText: '', oldBinary: false, newBinary: false, recoded: false, newEndings: false });
    }
    const blobs = this.blobs(files.flatMap((f) => [f.oldMode === SUBMODULE ? '' : f.oldId, f.newMode === SUBMODULE ? '' : f.newId]));
    return files.map((f) => {
      const side = (id: string, mode: string) => (mode === SUBMODULE ? Buffer.from(`Submodule commit ${id}\n`) : (blobs.get(id) ?? Buffer.alloc(0)));
      const a = side(f.oldId, f.oldMode);
      const b = side(f.newId, f.newMode);
      const [oldBinary, newBinary] = [a, b].map((x) => x.subarray(0, 8000).includes(0)) as [boolean, boolean];
      const recoded = !oldBinary && !newBinary && !isAscii(a) && !isAscii(b) && isUtf8(a) !== isUtf8(b);
      const oldText = oldBinary ? '' : decode(a);
      const newText = newBinary ? '' : decode(b);
      const [x, y] = [endings(oldText), endings(newText)];
      return { ...f, oldBinary, newBinary, recoded, newEndings: !!x && !!y && x !== y, oldText, newText };
    });
  }

  blobs(ids: string[]): Map<string, Buffer> {
    const want = [...new Set(ids)].filter((id) => id && !NO_OBJECT.test(id));
    const out = new Map<string, Buffer>();
    if (!want.length) return out;
    const data = this.bytes(['cat-file', '--batch'], { input: want.join('\n') + '\n' });
    let at = 0;
    for (const id of want) {
      const end = data.indexOf(10, at);
      const [, type, size] = data.subarray(at, end).toString().split(' ');
      if (type !== 'blob') throw new Error(`Object ${id} is missing. Try a full checkout (depth 0).`);
      out.set(id, data.subarray(end + 1, end + 1 + Number(size)));
      at = end + 2 + Number(size);
    }
    return out;
  }
}
