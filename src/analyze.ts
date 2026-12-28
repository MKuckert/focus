import { createHash } from 'node:crypto';
import type { Git } from './git.ts';
import { isSource, parseSource, type Sym } from './lang.ts';
import { isInlineTest, MAP_FILE, parseMap, rate, type Entry, type FocusMap } from './map.ts';
import type { Rating, Report, Unit, View } from './types.ts';
import { toDrafts, type Draft } from './units.ts';

export interface Input {
  git: Git;
  /** Where the change started. */
  base: string;
  head: string;
  /** Commit whose map applies by default. Usually the tip of the target branch. */
  mapFrom: string;
  /** The target branch's current map couldn't be read, so mapFrom is only the next best. */
  oldMap?: boolean;
  label: string;
  /** Both ends of the change when someone last reviewed it. */
  since?: { who?: string; base: string; head: string };
}

/** New classes are shown whole up to this size, and by member beyond. */
const WHOLE = 150;

export async function analyze(input: Input): Promise<Report> {
  const { git, base, head } = input;
  const files = git.changes(base, head);
  let drafts = await toDrafts(files);
  const baseText = git.file(input.mapFrom, MAP_FILE);
  // A branch that is behind has an old map, not a new one. Only its own edits count.
  const headText = git.file(head, MAP_FILE);
  const edited = headText !== git.file(base, MAP_FILE) && headText !== baseText;
  const maps = [parseMap(baseText)];
  if (edited) maps.push(parseMap(headText));

  const ratings = new Map<Draft, Rating[]>(flatten(drafts).map((d) => [d, maps.map((m) => rate(m, d.diff, d.before, d.after))]));
  drafts = dropQuiet(drafts, ratings);
  const all = flatten(drafts);
  const paths = git.paths(head);
  const views = await Promise.all(
    maps.map(async (m, i): Promise<View> => ({
      id: i ? 'head' : 'base',
      areas: m.areas.map(({ name, check, level }) => ({ name, check, level })),
      ratings: [],
      dead: await deadEntries(git, head, m, paths),
      newFiles: newFiles(m, files.filter((f) => f.status === 'added').map((f) => f.newPath), [...paths, ...files.map((f) => f.oldPath)]),
      removedTests: all.filter((d) => isRemovedTest(m, d.unit)).map((d) => `${d.unit.path}: ${d.unit.name}`),
      errors: m.errors,
      broken: m.broken,
      missing: (i ? headText : baseText) === undefined,
    })),
  );

  const units: Unit[] = [];
  const emit = (d: Draft) => {
    if (canMerge(d, ratings)) {
      units.push(merged(d));
      ratings.get(d)!.forEach((r, i) => views[i]!.ratings.push({ ...r, hits: flatten([d]).flatMap((x) => ratings.get(x)![i]!.hits) }));
      return;
    }
    units.push(d.unit);
    ratings.get(d)!.forEach((r, i) => views[i]!.ratings.push(r));
    d.children.forEach(emit);
  };
  const line = (d: Draft) => (d.unit.kind === 'file' ? 0 : (d.unit.lines[0]?.[2] || d.unit.lines[0]?.[1] || 0));
  drafts.sort((a, b) => (a.unit.path < b.unit.path ? -1 : a.unit.path > b.unit.path ? 1 : line(a) - line(b))).forEach(emit);

  const report: Report = { label: input.label, base, head, hasMap: baseText !== undefined, ...(input.oldMap ? { oldMap: true } : {}), units, views: views as [View] };
  if (input.since) {
    const { who, base: b, head: h } = input.since;
    const seen = new Set(flatten(await toDrafts(git.changes(b, h))).flatMap((d) => [d.unit.id, merged(d).id]));
    for (const u of units) if (seen.has(u.id)) u.seen = true;
    report.since = { sha: h, ...(who ? { who } : {}) };
  }
  return report;
}

const flatten = (drafts: Draft[]): Draft[] => drafts.flatMap((d) => [d, ...flatten(d.children)]);

/** Drops symbols that only came along with their file or class, unless a map says something else about them. */
function dropQuiet(drafts: Draft[], ratings: Map<Draft, Rating[]>): Draft[] {
  const files = new Map(drafts.filter((d) => d.unit.kind === 'file').map((d) => [d.unit.path, ratings.get(d)!]));
  /** Whether the unit above says it all. What may be skipped can't speak for what may not. */
  const told = (d: Draft, above: Rating[] | undefined) =>
    ratings.get(d)!.every((r, i) => r.areas.every((a) => above?.[i]!.areas.includes(a)) && (r.level === 'safe' || above?.[i]!.level !== 'safe'));
  const visit = (d: Draft, above: Rating[] | undefined): Draft[] => {
    if (d.quiet && told(d, above)) return d.children.flatMap((c) => visit(c, above));
    // Shown as one, a class needs all its members.
    if (canMerge(d, ratings)) return [d];
    const children = d.children.flatMap((c) => visit(c, ratings.get(d)));
    if (children.length !== d.children.length) d.complete = false;
    d.children = children;
    return [d];
  };
  return drafts.flatMap((d) => visit(d, files.get(d.unit.path)));
}

/** A class that is new, gone or moved as a whole reads better in one piece, if the maps treat all of it alike. */
function canMerge(d: Draft, ratings: Map<Draft, Rating[]>): boolean {
  if (!d.children.length) return false;
  const parts = flatten([d]);
  const state = (u: Unit) => (u.move && !u.added && !u.removed ? `${u.move.how} ${u.move.path}` : u.move ? undefined : u.status === 'changed' ? undefined : u.status);
  const mark = (x: Draft) => JSON.stringify(ratings.get(x)!.map((r) => [r.level, r.areas, r.behind]));
  if (!state(d.unit) || !parts.every((p) => (p.complete || !p.children.length) && state(p.unit) === state(d.unit) && mark(p) === mark(d))) return false;
  // Not every member is part of the change: this isn't the whole class.
  if (!parts.every((p) => p.complete)) return false;
  return parts.reduce((n, p) => n + p.unit.added + p.unit.removed, 0) <= WHOLE;
}

function merged(d: Draft): Unit {
  if (!d.children.length) return d.unit;
  const parts = flatten([d]).map((p) => p.unit);
  const by = d.unit.status === 'deleted' ? 1 : 2;
  const lines = parts.flatMap((u) => u.lines).sort((a, b) => a[by] - b[by]);
  const sum = (f: (u: Unit) => number) => parts.reduce((n, u) => n + f(u), 0);
  return {
    ...d.unit,
    id: createHash('sha256').update(parts.map((u) => u.id).join()).digest('hex').slice(0, 16),
    lines,
    added: sum((u) => u.added),
    removed: sum((u) => u.removed),
    omitted: sum((u) => u.omitted),
    notes: [...d.unit.notes, `with ${parts.length - 1} member${parts.length > 2 ? 's' : ''}`],
  };
}

function isRemovedTest(map: FocusMap, u: Unit): boolean {
  if (u.status !== 'deleted' || u.kind === 'file') return false;
  if (!map.isTest(u.path) && !isInlineTest(u.path, u.name)) return false;
  if (u.kind === 'test') return true;
  // Helpers and fixtures aren't tests. Go names them, the others annotate them.
  if (u.path.endsWith('.go')) return /^(Test|Fuzz|Benchmark|Example)/.test(u.name);
  return (u.kind === 'method' || u.kind === 'function') && u.lines.some((l) => /^\s*(@(\w*Test)\b|#\[(\w+::)*test|\[(Fact|Theory|Test|TestCase|TestMethod)\b)/.test(l[3]));
}

/** New source files in a directory where the map marks something, and that the map doesn't mention. */
function newFiles(map: FocusMap, added: string[], paths: string[]): string[] {
  const dir = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
  const code = map.areas.flatMap((a) => a.code).filter((e) => !e.exclude);
  const covered = (p: string) => [...code, ...map.safe].some((e) => e.path(p));
  const marked = new Set(paths.filter((p) => isSource(p) && code.some((e) => e.path(p))).map(dir));
  return added.filter((p) => isSource(p) && !map.isTest(p) && marked.has(dir(p)) && !covered(p));
}

/** Map entries that select nothing at a commit. A rename has to update the map. */
export async function deadEntries(git: Git, rev: string, map: FocusMap, paths = git.paths(rev)): Promise<View['dead']> {
  const symbols = new Map<string, Promise<string[] | undefined>>();
  // undefined: can't be parsed completely, so any symbol may be in there.
  const names = (path: string) => {
    let s = symbols.get(path);
    if (!s) {
      s = (async () => {
        const parsed = await parseSource(path, git.file(rev, path) ?? '');
        const all = (list: Sym[]): string[] => list.flatMap((x) => [...x.names, ...all(x.children)]);
        return parsed && !parsed.broken.length ? all(parsed.symbols) : isSource(path) ? undefined : [];
      })();
      symbols.set(path, s);
    }
    return s;
  };
  const isDead = async (e: Entry) => {
    const files = paths.filter(e.path);
    if (!e.symbol) return !files.length;
    for (const f of files) if ((await names(f))?.some(e.symbol) ?? true) return false;
    return true;
  };
  const out: View['dead'] = [];
  const groups = [...map.areas.slice(0, -1).map((a) => ({ name: a.name, code: a.code })), { name: 'safe', code: map.safe }, ...map.patterns.map((p) => ({ name: p.name, code: p.code }))];
  for (const g of groups) for (const e of g.code) if (await isDead(e)) out.push({ area: g.name, entry: e.text });
  return out;
}
