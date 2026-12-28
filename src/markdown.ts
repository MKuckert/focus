import { createHash } from 'node:crypto';
import { also, counts, facts, lines, link, mapDifference, mapNotes, noMap, plural, size, summarize, title } from './summary.ts';
import type { Report, View } from './types.ts';

export const MARKER = '<!-- focus -->';

/** Room below GitHub's limit of 65,536 characters. */
const MAX_LENGTH = 60_000;

/** Text for Markdown that may come from the change: no markup, no mentions, no line breaks. */
const plain = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>#|~&!]/g, '\\$&').replace(/@/g, '@\u200b');
const code = (s: string) => {
  const t = s.replace(/[\s\x00-\x1f]+/g, ' ');
  const fence = '`'.repeat(Math.max(0, ...(t.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  return fence.length > 1 ? `${fence} ${t} ${fence}` : `\`${t}\``;
};

export interface MarkdownOptions {
  /** Link to the interactive report. */
  reportUrl?: string;
  /** The comment as it is now, to keep its ticks. */
  previous?: string;
}

/** The report as a comment. Ticks stay until something in their area changes. */
export function toMarkdown(r: Report, v: View, o: MarkdownOptions = {}): string {
  const s = summarize(r, v);
  const close = s.close.flatMap((g) => g.units);
  const total = r.units.reduce((n, u) => n + size(u), 0);
  const none = noMap(r, v);
  const head = [MARKER, close.length ? `### Read ${close.length} of ${plural(r.units.length, 'change')} closely` : none ? '### Nothing is marked' : '### Nothing here needs a close read', ''];
  const parts = [`${lines(r, close)} of ${total} changed lines are in marked code. Skim the rest.`];
  if (none) parts.splice(0, 1, none.replace('.focus.json', '`.focus.json`'));
  if (r.since) {
    const fresh = r.units.filter((u) => !u.seen).length;
    parts.push(`Since ${r.since.who ? `${code(r.since.who)} reviewed` : 'the last review of'} ${code(r.since.sha.slice(0, 8))}: ${fresh ? `${plural(fresh, 'change')} new or different.` : 'nothing new.'}`);
  }
  if (o.reportUrl) parts.push(`**[Open the report](${o.reportUrl})**`);
  head.push(parts.join(' '), '');

  const body: string[] = [];
  const diff = mapDifference(r);
  if (diff && v.id === 'base') body.push(`> This change ${r.views[1]!.missing ? 'deletes' : 'edits'} the map. The ratings here use the target branch's map. ${r.views[1]!.missing ? 'Without it' : 'With the new one'}, ${diff.up.length} would be read more closely and ${diff.down.length} less. The report can switch between both.`, '');

  const row = (i: number, notes: string[]) => {
    const u = r.units[i]!;
    const url = link(r, u);
    const name = u.name ? code(u.name) : title(u);
    const extra = [counts(u), plain(facts(u)), u.seen ? 'already reviewed' : '', ...notes.map(plain)].filter(Boolean).join(', ');
    return `  - ${url ? `[${name}](${url})` : name} in ${code(u.path)}${extra ? `: ${extra}` : ''}`;
  };
  for (const g of s.close) {
    const digest = createHash('sha256').update(g.units.map((i) => r.units[i]!.id).join()).digest('hex').slice(0, 12);
    const tag = `<!-- ${digest} -->`;
    const ticked = o.previous?.split('\n').some((l) => /^- \[x\]/i.test(l) && l.includes(tag));
    body.push(`- [${ticked ? 'x' : ' '}] **${plain(g.name)}** (${g.level})${g.checks.length ? `: ${plain(g.checks.join(' '))}` : ''} ${tag}`);
    const shown = g.units.slice(0, 25);
    body.push(...shown.map((i) => row(i, also(v, i, g))));
    if (g.units.length > shown.length) body.push(`  - and ${g.units.length - shown.length} more`);
  }
  if (s.close.length) body.push('');

  if (v.removedTests.length) body.push(`**${plural(v.removedTests.length, 'test')} removed:** ${v.removedTests.slice(0, 10).map(code).join(', ')}${v.removedTests.length > 10 ? ` and ${v.removedTests.length - 10} more` : ''}`, '');
  const notes = mapNotes(r);
  if (notes.length) {
    body.push('**The map may need an update:**', '', ...notes.slice(0, 15).map((n) => `- ${plain(n)}`));
    if (notes.length > 15) body.push(`- and ${notes.length - 15} more`);
    body.push('');
  }

  const details = (name: string, list: number[]) => {
    if (!list.length) return;
    const by = new Map<string, number[]>();
    for (const i of list) by.set(r.units[i]!.path, [...(by.get(r.units[i]!.path) ?? []), i]);
    const files = [...by].slice(0, 100).map(([path, us]) => {
      const names = us.map((i) => r.units[i]!).filter((u) => u.name).map((u) => code(u.name));
      return `- ${code(path)}, ${plural(lines(r, us), 'line')}${names.length ? `: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}` : ''}`;
    });
    if (by.size > 100) files.push(`- and ${by.size - 100} more files`);
    body.push(`<details><summary>${name}: ${plural(by.size, 'file')}, ${plural(lines(r, list), 'line')}</summary>`, '', ...files, '', '</details>', '');
  };
  details('Skim', s.skim);
  details('Marked safe', s.safe);

  let out = [...head, ...body].join('\n').trimEnd() + '\n';
  if (out.length > MAX_LENGTH) out = out.slice(0, out.lastIndexOf('\n', MAX_LENGTH)) + '\n\nThe rest is in the report.\n';
  return out;
}
