import { also, counts, facts, lines, mapDifference, mapNotes, plural, size, summarize, title } from './summary.ts';
import type { Report, View } from './types.ts';

const firstLine = (u: Report['units'][number]) => {
  const l = u.lines.find((x) => x[0] !== ' ') ?? u.lines[0];
  return l ? l[2] || l[1] : 0;
};

/** File, symbol and area names can come from the change and must not control the terminal. */
export const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');

/** The report for a terminal. */
export function toText(r: Report, v: View, color: boolean): string {
  const paint = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const tone = { critical: '1;31', high: '33', medium: '36', skim: '0', safe: '2' };
  const s = summarize(r, v);
  const close = s.close.flatMap((g) => g.units);
  const total = r.units.reduce((n, u) => n + size(u), 0);
  const out = [paint('1', `${clean(r.label)}: read ${close.length} of ${plural(r.units.length, 'change')} closely, ${lines(r, close)} of ${plural(total, 'line')}`)];
  if (!r.hasMap && v.id === 'base') out.push('There is no .focus.json yet, so nothing is marked.');

  for (const g of s.close) {
    out.push('', `${paint(tone[g.level], g.level.toUpperCase())}  ${paint('1', clean(g.name))}${g.checks.length ? `: ${clean(g.checks.join(' '))}` : ''}`);
    for (const i of g.units) {
      const u = r.units[i]!;
      const seen = u.seen ? ' (seen)' : '';
      out.push(`  ${clean(`${u.path}${firstLine(u) ? `:${firstLine(u)}` : ''}`)}  ${paint('1', clean(title(u)))}  ${counts(u)}  ${paint('2', clean([facts(u), ...also(v, i, g)].filter(Boolean).join(', ')) + seen)}`.trimEnd());
    }
  }
  const files = (list: number[]) => {
    const by = new Map<string, number[]>();
    for (const i of list) by.set(r.units[i]!.path, [...(by.get(r.units[i]!.path) ?? []), i]);
    for (const [path, us] of by) out.push(`  ${clean(path)}  ${plural(us.length, 'change')}, ${plural(lines(r, us), 'line')}`);
  };
  if (s.skim.length) {
    out.push('', `${paint('1', 'SKIM')}  ${plural(s.skim.length, 'change')}, ${plural(lines(r, s.skim), 'line')}`);
    files(s.skim);
  }
  if (s.safe.length) {
    out.push('', paint('2', `SAFE  ${plural(s.safe.length, 'change')}, ${plural(lines(r, s.safe), 'line')}`));
    files(s.safe);
  }
  const notes = mapNotes(r);
  if (v.removedTests.length) notes.unshift(...v.removedTests.map((t) => `Test removed: ${t}`));
  const diff = mapDifference(r);
  if (diff && v.id === 'base') notes.unshift(`This change ${r.views[1]!.missing ? 'deletes the map. Without it' : 'edits the map. With its own map'}, ${diff.up.length} would be read more closely and ${diff.down.length} less. See --own-map.`);
  if (notes.length) out.push('', paint('1', 'NOTES'), ...notes.map((n) => `  ${clean(n)}`));
  return out.join('\n') + '\n';
}
