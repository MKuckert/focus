import { isClose, LEVELS, type Level, type Report, type Unit, type View } from './types.ts';

/** Units that belong together because of the same area or pattern. Every unit is in exactly one group. */
export interface Group {
  name: string;
  checks: string[];
  level: Level;
  /** Indices into Report.units. */
  units: number[];
}

export interface Summary {
  close: Group[];
  skim: number[];
  safe: number[];
}

/** Sorts units under the most serious area they belong to, in the map's order. */
export function summarize(r: Report, v: View): Summary {
  const groups = new Map<string, Group & { order: number }>();
  const skim: number[] = [];
  const safe: number[] = [];
  v.ratings.forEach((rating, i) => {
    if (!isClose(rating.level)) return void (rating.level === 'safe' ? safe : skim).push(i);
    const areas = [...rating.areas].sort((a, b) => LEVELS.indexOf(v.areas[a]!.level) - LEVELS.indexOf(v.areas[b]!.level) || a - b);
    const area = areas[0] === undefined ? undefined : v.areas[areas[0]]!;
    const hit = rating.hits[0];
    const key = area ? `a${areas[0]}` : `p${hit!.name}`;
    const g = groups.get(key) ?? { name: area?.name ?? hit!.name, checks: [area?.check ?? hit!.check].filter(Boolean), level: area?.level ?? rating.level, units: [], order: areas[0] ?? 1e6 };
    g.units.push(i);
    if (LEVELS.indexOf(rating.level) < LEVELS.indexOf(g.level)) g.level = rating.level;
    groups.set(key, g);
  });
  const close = [...groups.values()].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.order - b.order);
  return { close: close.map(({ order: _, ...g }) => g), skim, safe };
}

export const size = (u: Unit) => u.added + u.removed;
export const lines = (r: Report, units: number[]) => units.reduce((n, i) => n + size(r.units[i]!), 0);
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const counts = (u: Unit) => [u.added ? `+${u.added}` : '', u.removed ? `−${u.removed}` : ''].filter(Boolean).join(' ') || (u.move ? '' : '±0');

export const title = (u: Unit) => u.name || (u.status === 'changed' ? 'rest of the file' : 'whole file');

/** "moved from src/a.go, body unchanged" */
export function moveText(u: Unit): string {
  if (!u.move) return '';
  const { how, path, name } = u.move;
  const from = how === 'reordered' ? 'moved within the file' : how === 'renamed' ? `renamed from ${name}` : `moved from ${path}${name === u.name ? '' : `, was ${name}`}`;
  return `${from}, ${size(u) ? 'body changed' : 'body unchanged'}`;
}

export function facts(u: Unit): string {
  return [u.move ? moveText(u) : u.kind === 'file' ? '' : u.status === 'added' ? 'new' : u.status === 'deleted' ? 'deleted' : '', ...u.notes].filter(Boolean).join(', ');
}

/** What the map needs once this change is merged. If the change edits the map, that is its new map. */
export function mapNotes(r: Report): string[] {
  const v = r.views[1] ?? r.views[0];
  const out = r.views.flatMap((x) => x.errors.map((e) => `Error in the ${x.id === 'head' ? 'new map' : "target branch's map"}: ${e}`));
  const moves = new Map<string, { from: string; to: string; names: string[] }>();
  v.ratings.forEach((x, i) => {
    if (!x.behind) return;
    const u = r.units[i]!;
    const from = u.move?.path ?? u.oldPath ?? u.path;
    const m = moves.get(`${from}\n${u.path}`) ?? { from, to: u.path, names: [] };
    m.names.push(title(u));
    moves.set(`${from}\n${u.path}`, m);
  });
  for (const { from, to, names } of moves.values()) {
    const list = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    out.push(from === to ? `Marked code in ${to} has new names the map doesn't cover: ${list}` : `Marked code moved from ${from} to ${to}, which the map doesn't cover: ${list}`);
  }
  for (const d of v.dead) out.push(`"${d.entry}" (${d.area}) matches nothing`);
  const told = new Set([...moves.values()].map((m) => m.to));
  for (const f of v.newFiles) if (!told.has(f)) out.push(`${f} is new next to marked code. Does it belong to an area?`);
  return out;
}

/** How the change's own map would rate it differently. */
export function mapDifference(r: Report): { up: number[]; down: number[] } | undefined {
  const [a, b] = r.views;
  if (!b) return undefined;
  const rank = (v: View, i: number) => LEVELS.indexOf(v.ratings[i]!.level);
  const all = r.units.map((_, i) => i);
  return { up: all.filter((i) => rank(b, i) < rank(a, i)), down: all.filter((i) => rank(b, i) > rank(a, i)) };
}

/** Link to the unit's lines in the repository. */
export function link(r: Report, u: Unit): string | undefined {
  if (!r.blob) return undefined;
  const gone = u.status === 'deleted';
  const at = gone ? 1 : 2;
  const nos = u.lines.map((l) => l[at]).filter(Boolean);
  const path = (gone ? (u.oldPath ?? u.path) : u.path).split('/').map(encodeURIComponent).join('/');
  const changed = u.lines.filter((l) => l[0] !== ' ').map((l) => l[at]).filter(Boolean);
  // A symbol links to all of it. The rest of a file is scattered, so it links to its first change.
  const from = u.kind === 'file' ? changed[0] : nos[0];
  const to = u.kind === 'file' ? undefined : nos.at(-1);
  const range = from ? `#L${from}${to && to !== from ? `-${r.blob.style === 'github' ? 'L' : ''}${to}` : ''}` : '';
  return (gone ? r.blob.base : r.blob.head) + path + range;
}
