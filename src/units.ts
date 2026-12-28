import { createHash } from 'node:crypto';
import type { ChangedFile } from './git.ts';
import { isSource, parseSource, type Sym } from './lang.ts';
import { diffLines, increasing, type Line } from './linediff.ts';
import type { Side } from './map.ts';
import type { DiffLine, Move, SymbolKind, Unit } from './types.ts';

/** A unit with what is needed to rate it. */
export interface Draft {
  unit: Unit;
  /** The complete diff. The unit's own lines may be cut for display. */
  diff: DiffLine[];
  before?: Side;
  after?: Side;
  /** Units of the members of a class, module or test suite. */
  children: Draft[];
  /** Every member changed too, so the whole can be shown as one. */
  complete: boolean;
  /** Unchanged, only its file was renamed or its class changed places. Worth showing if a map marks the symbol. */
  quiet?: boolean;
}

/** One side of a symbol. */
interface Item {
  file: number;
  path: string;
  kind: SymbolKind;
  names: string[];
  name: string;
  /** Name without its container. */
  short: string;
  parent?: Item;
  members: number;
  /** Only its own lines. Those of members belong to the members. */
  lines: Line[];
  unparsed: boolean;
}

const MAX_LINES = 3000;
/** Long runs of unchanged lines are cut in symbols longer than this. */
const FULL_CONTEXT = 300;

const toLines = (text: string): Line[] => {
  const lines = text.split('\n').map((t, i) => ({ no: i + 1, text: t.endsWith('\r') ? t.slice(0, -1) : t }));
  if (lines.at(-1)?.text === '') lines.pop();
  return lines;
};
const blank = (l: Line) => !l.text.trim();
/** A blank line that only separates code. */
const isGap = (l: Line) => blank(l) && !l.inString;

interface Tree {
  items: Item[];
  /** Lines outside all symbols. */
  rest: Line[];
  restUnparsed: boolean;
}

async function read(file: number, path: string, source: string, binary: boolean): Promise<Tree> {
  const text = source.replace(/^\uFEFF/, '');
  const lines = toLines(text);
  const parsed = text ? await parseSource(path, text) : undefined;
  if (!parsed) return { items: [], rest: lines, restUnparsed: isSource(path) && (binary || text !== '') };
  const mark = (from: number, to: number, exact: boolean) => {
    for (const l of lines.slice(from - 1, to)) Object.assign(l, { inString: true, ...(exact ? { exact } : {}) });
  };
  for (const s of parsed.strings) mark(s.from, s.to, s.exact);
  // Broken code may hide a string.
  for (const [from, to] of parsed.broken) mark(from, to, true);
  const items: Item[] = [];
  const isBroken = (own: Line[]) => parsed.broken.some(([a, b]) => own.some((l) => a <= l.no && l.no <= b));
  /** Lines of a range that no member covers. Blank lines between members say nothing. */
  const own = (from: number, to: number, members: Sym[]) => {
    const all = lines.slice(from - 1, to);
    if (!members.length) return all;
    return all.filter((l) => !isGap(l) && !members.some((m) => m.from <= l.no && l.no <= m.to));
  };
  const add = (s: Sym, parent?: Item) => {
    const name = s.names[0]!;
    const ownLines = own(s.from, s.to, s.children);
    const item: Item = {
      file, path, kind: s.kind, names: s.names, name,
      short: parent && name.startsWith(`${parent.name}.`) ? name.slice(parent.name.length + 1) : name.slice(name.lastIndexOf('.') + 1),
      ...(parent ? { parent } : {}),
      members: s.children.length,
      lines: ownLines,
      unparsed: isBroken(ownLines),
    };
    items.push(item);
    for (const c of s.children) add(c, item);
  };
  for (const s of parsed.symbols) add(s);
  const rest = own(1, lines.length, parsed.symbols).filter((l) => !isGap(l));
  return { items, rest, restUnparsed: isBroken(rest) };
}

/**
 * Removes the shared indentation, so code can move between a class and a module without looking changed.
 * Where indentation is content, it stays, unless the result is only used to find similar code.
 */
function dedent(lines: Line[], all = false): Line[] {
  let indent = Infinity;
  for (const l of lines) if (!blank(l) && (all || !l.exact)) indent = Math.min(indent, /^\s*/.exec(l.text)![0].length);
  return indent > 0 && Number.isFinite(indent) ? lines.map((l) => (l.exact && !all ? l : { no: l.no, text: l.text.slice(indent) })) : lines;
}

const joined = (lines: Line[]) => lines.map((l) => l.text).join('\n');
/** Text with the symbol's own name taken out, to recognise renames. */
const nameless = (i: Item) => joined(dedent(i.lines, true)).split(/\b/).map((w) => (w === i.short ? '\0' : w)).join('');

/** Share of lines two bodies have in common, from 0 to 1. Lines like `}` don't count. */
function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const counts = new Map<string, number>();
  for (const l of a) counts.set(l, (counts.get(l) ?? 0) + 1);
  let common = 0;
  for (const l of b) {
    const n = counts.get(l) ?? 0;
    if (n) {
      common++;
      counts.set(l, n - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

const isCallable = (k: SymbolKind) => k === 'function' || k === 'method' || k === 'property';
const sameKind = (a: Item, b: Item) => a.kind === b.kind || (isCallable(a.kind) && isCallable(b.kind));

/** Finds which old symbol became which new one: first in place, then anywhere in the change. */
function match(olds: Item[], news: Item[]): Map<Item, Item> {
  const pairs = new Map<Item, Item>();
  const taken = new Set<Item>();
  const take = (o: Item, n: Item) => {
    pairs.set(n, o);
    taken.add(o);
  };
  const openOld = () => olds.filter((o) => !taken.has(o));
  const openNew = () => news.filter((n) => !pairs.has(n));
  const text = new Map([...olds, ...news].map((i) => [i, nameless(i)]));
  const bags = new Map([...olds, ...news].map((i) => [i, text.get(i)!.split('\n').map((l) => l.trim()).filter((l) => l.length > 2)]));
  const like = (o: Item, n: Item) => (text.get(o) === text.get(n) ? 1 : similarity(bags.get(o)!, bags.get(n)!));

  /** Pairs the best candidates that share a key, if they are similar enough. */
  const pass = (key: (i: Item) => string | undefined, least: number) => {
    const groups = new Map<string, Item[]>();
    for (const o of openOld()) {
      const k = key(o);
      if (k !== undefined) groups.set(k, [...(groups.get(k) ?? []), o]);
    }
    const found: { o: Item; n: Item; s: number }[] = [];
    for (const n of openNew()) {
      const k = key(n);
      for (const o of (k !== undefined && groups.get(k)) || []) {
        if (!sameKind(o, n)) continue;
        const s = like(o, n);
        if (s >= least) found.push({ o, n, s });
      }
    }
    found.sort((a, b) => b.s - a.s);
    for (const { o, n } of found) if (!taken.has(o) && !pairs.has(n)) take(o, n);
  };

  pass((i) => `${i.file}\n${i.name}`, 0);
  pass((i) => `${i.short}\n${text.get(i)}`, 1);
  pass((i) => i.name, 0.4);
  pass((i) => i.short, 0.6);
  // A new name needs more evidence. One-liners are too often alike by chance.
  pass((i) => (bags.get(i)!.length >= 3 ? text.get(i) : undefined), 1);
  pass((i) => (bags.get(i)!.length >= 2 ? `${i.file}\n${text.get(i)}` : undefined), 1);
  if (openOld().length * openNew().length <= 1_000_000) pass((i) => (bags.get(i)!.length >= 4 ? '' : undefined), 0.75);
  return pairs;
}

function trim(lines: DiffLine[], full: boolean, kind: Unit['kind']): { lines: DiffLine[]; omitted: number } {
  let out = lines;
  if (!full) {
    const near = new Set<number>();
    lines.forEach((l, i) => {
      if (l[0] !== ' ') for (let k = i - 3; k <= i + 3; k++) near.add(k);
    });
    // Without any change, as in a move, it's the code itself that is of interest.
    if (near.size || kind === 'file') out = lines.filter((_, i) => near.has(i));
  }
  return { lines: out.slice(0, MAX_LINES), omitted: Math.max(0, out.length - MAX_LINES) };
}

const count = (lines: DiffLine[], op: '+' | '-') => lines.reduce((n, l) => n + (l[0] === op ? 1 : 0), 0);
const squash = (lines: Line[]) => lines.map((l) => l.text.replace(/\s+/g, '')).join('');

/** Line numbers before which an unmoved symbol starts, on both sides. Lines must not slip past them unseen. */
type Cut = [number, number];

function pieces(lines: Line[], at: number[]): Line[][] {
  const out: Line[][] = [[]];
  for (const l of lines) {
    while (out.length <= at.length && l.no >= at[out.length - 1]!) out.push([]);
    out.at(-1)!.push(l);
  }
  while (out.length <= at.length) out.push([]);
  return out;
}

/** Both sides in pieces that belong together. */
function align(a: Line[], b: Line[], cuts: Cut[]): [Line[], Line[]][] {
  const y = pieces(b, cuts.map((c) => c[1]));
  return pieces(a, cuts.map((c) => c[0])).map((x, i) => [x, y[i]!]);
}
const isSame = (a: Line[], b: Line[], cuts: Cut[]) => align(a, b, cuts).every(([x, y]) => joined(x) === joined(y));

function build(path: string, oldPath: string | undefined, kind: Unit['kind'], name: string, a: Line[] | undefined, b: Line[] | undefined, move?: Move, notes: string[] = [], content = '', cuts: Cut[] = []): Pick<Draft, 'unit' | 'diff'> {
  const [x, y] = move ? [dedent(a ?? []), dedent(b ?? [])] : [a ?? [], b ?? []];
  const parts = align(x, y, cuts);
  const diff = parts.flatMap(([p, q]) => diffLines(p, q));
  const added = count(diff, '+');
  const removed = count(diff, '-');
  if (a && b && added + removed) {
    if (parts.every(([p, q]) => squash(p) === squash(q))) notes = [...notes, 'only whitespace changed'];
    else if (joined(x) === joined(y)) notes = [...notes, 'lines moved past other symbols'];
  }
  const id = createHash('sha256')
    .update(JSON.stringify([path, oldPath, kind, name, move, notes, a && joined(x), b && joined(y), content, diff.filter((l) => l[0] !== ' ').map((l) => l[0] + l[3])]))
    .digest('hex')
    .slice(0, 16);
  const unit: Unit = {
    id, path, ...(oldPath && oldPath !== path ? { oldPath } : {}), kind, name,
    status: !a ? 'added' : !b ? 'deleted' : 'changed',
    ...(move ? { move } : {}),
    notes, added, removed, ...trim(diff, kind !== 'file' && diff.length <= FULL_CONTEXT, kind),
  };
  return { unit, diff };
}

const side = (i: Item): Side => ({ path: i.path, names: i.names, unparsed: i.unparsed });

/** Turns changed files into units. Every changed line ends up in exactly one, except blank lines between symbols. */
export async function toDrafts(files: ChangedFile[]): Promise<Draft[]> {
  const before: Tree[] = [];
  const after: Tree[] = [];
  for (const [i, f] of files.entries()) {
    before.push(await read(i, f.oldPath, f.status === 'added' ? '' : f.oldText, f.oldBinary));
    after.push(await read(i, f.newPath, f.status === 'deleted' ? '' : f.newText, f.newBinary));
  }
  const olds = before.flatMap((t) => t.items);
  const news = after.flatMap((t) => t.items);
  const pairs = match(olds, news);
  const reordered = findReordered(pairs, news);
  const cuts = findCuts(pairs, news, reordered);
  const movedAlong = (i: Item): boolean => !!i.parent && (reordered.has(i.parent) || movedAlong(i.parent));

  const drafts = new Map<Item, Draft>();
  for (const n of news) {
    const o = pairs.get(n);
    const file = files[n.file]!;
    if (!o) {
      drafts.set(n, { ...build(n.path, undefined, n.kind, label(n), undefined, n.lines), after: side(n), children: [], complete: false });
      continue;
    }
    const how = o.file !== n.file ? 'moved' : o.name !== n.name ? 'renamed' : reordered.has(n) ? 'reordered' : undefined;
    const quiet = !how && isSame(o.lines, n.lines, cuts.get(n) ?? []);
    if (quiet && o.path === n.path && !movedAlong(n)) continue;
    const move: Move | undefined = how || quiet ? { how: how ?? (o.path === n.path ? 'reordered' : 'moved'), path: o.path, name: label(o) } : undefined;
    drafts.set(n, { ...(quiet ? { quiet } : {}), ...build(n.path, move ? undefined : file.oldPath, n.kind, label(n), o.lines, n.lines, move, [], '', cuts.get(n)), before: side(o), after: side(n), children: [], complete: false });
  }
  const gone = new Set(pairs.values());
  for (const o of olds)
    if (!gone.has(o)) {
      const f = files[o.file]!;
      const path = f.status === 'deleted' ? f.oldPath : f.newPath;
      drafts.set(o, { ...build(path, f.oldPath, o.kind, label(o), o.lines, undefined), before: side(o), children: [], complete: false });
    }

  const out: Draft[] = [];
  for (const [item, d] of drafts) {
    const parent = item.parent && drafts.get(item.parent);
    if (parent) parent.children.push(d);
    else out.push(d);
  }
  for (const [item, d] of drafts) d.complete = d.children.length === item.members;

  files.forEach((f, i) => {
    const rest = restOf(f, before[i]!, after[i]!, [...drafts.values()].some((d) => d.before?.path === f.oldPath || d.after?.path === f.newPath), cuts.get(i));
    if (rest) out.push(rest);
  });
  return out;
}

const label = (i: Item) => (i.names.length > 4 ? [...i.names.slice(0, 3), `${i.names.length - 3} more`] : i.names).join(', ');

/** Symbols that changed places within their file. The fewest that explain the new order. */
function findReordered(pairs: Map<Item, Item>, news: Item[]): Set<Item> {
  const groups = new Map<Item | number, Item[]>();
  for (const n of news) {
    const o = pairs.get(n);
    if (!o || o.file !== n.file) continue;
    const key = n.parent ?? n.file;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const out = new Set<Item>();
  for (const list of groups.values()) {
    const kept = new Set(increasing(list.map((n) => pairs.get(n)!.lines[0]?.no ?? 0)));
    list.forEach((n, i) => {
      if (!kept.has(i)) out.add(n);
    });
  }
  return out;
}

/** For each class and file, where its members start that kept their order. */
function findCuts(pairs: Map<Item, Item>, news: Item[], reordered: Set<Item>): Map<Item | number, Cut[]> {
  const groups = new Map<Item | number, Cut[]>();
  for (const n of news) {
    const o = pairs.get(n);
    if (!o || reordered.has(n) || (n.parent ? pairs.get(n.parent) !== o.parent : o.parent || o.file !== n.file)) continue;
    const key = n.parent ?? n.file;
    const list = groups.get(key) ?? [];
    list.push([o.lines[0]?.no ?? 0, n.lines[0]?.no ?? 0]);
    groups.set(key, list);
  }
  for (const [key, list] of groups) groups.set(key, increasing(list.map((c) => c[0])).map((i) => list[i]!));
  return groups;
}

/** What changed in a file outside its symbols, and facts about the file itself. */
function restOf(f: ChangedFile, a: Tree, b: Tree, hasUnits: boolean, cuts: Cut[] = []): Draft | undefined {
  const path = f.status === 'deleted' ? f.oldPath : f.newPath;
  const notes: string[] = [];
  if (f.status === 'changed' && f.oldPath !== f.newPath) notes.push(`file renamed from ${f.oldPath}`);
  if (f.status === 'changed' && f.oldMode !== f.newMode) notes.push(`mode ${f.oldMode} → ${f.newMode}`);
  if (f.status === 'added') notes.push('new file');
  if (f.status === 'deleted') notes.push('file deleted');
  const binary = f.oldBinary || f.newBinary;
  if (binary) notes.push('binary');
  if (f.recoded) notes.push('encoding changed');
  if (f.newEndings) notes.push('line endings changed');
  const facts = binary || notes.some((n) => /^(mode|file renamed|encoding|line endings)/.test(n));
  const oldLines = f.status === 'added' ? undefined : a.rest;
  const newLines = f.status === 'deleted' ? undefined : b.rest;
  const same = isSame(a.rest, b.rest, cuts);
  if (same && !facts) {
    if (hasUnits) return undefined;
    // Something must have changed: line endings, blank lines, or an empty file came or went.
    if (f.status === 'changed') notes.push('only blank lines or line endings changed');
  }
  const names: string[] = [];
  const draft: Draft = { ...build(path, f.oldPath, 'file', '', oldLines, newLines, undefined, notes, binary ? `${f.oldId} ${f.newId}` : '', cuts), children: [], complete: false };
  if (oldLines) draft.before = { path: f.oldPath, names, unparsed: a.restUnparsed };
  if (newLines) draft.after = { path: f.newPath, names, unparsed: b.restUnparsed };
  return draft;
}
