import { counts, facts, lines, link, mapDifference, mapNotes, moveText, noMap, plural, size, summarize, title } from '../summary.ts';
import { type DiffLine, type Level, type Report, type Unit, type View } from '../types.ts';
import { squarify } from './treemap.ts';

const report = JSON.parse(document.getElementById('data')!.textContent!) as Report;
const app = document.getElementById('app')!;
const LEVEL_NAME: Record<Level, string> = { critical: 'Critical', high: 'High', medium: 'Medium', skim: 'Skim', safe: 'Marked safe' };

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (v !== undefined && v !== false) el.setAttribute(k === 'className' ? 'class' : k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

// What has been read is remembered by content, so it survives new pushes until that change itself changes.
const STORE = `focus:${report.label}`;
const read = new Set<string>(load());
function load(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify([...read]));
  } catch {
    // Storage can be blocked, for example in a sandboxed frame. Ticks then last until the page closes.
  }
}

let view: View = report.views[0];
let onlyNew = false;
let current: number | undefined;
let cards = new Map<number, HTMLDetailsElement>();
/** Refreshes everything that shows progress. */
let progress = () => {};

const shown = (i: number) => !onlyNew || !report.units[i]!.seen;

function render() {
  cards = new Map();
  current = undefined;
  const s = summarize(report, view);
  const groups = s.close.map((g) => ({ ...g, units: g.units.filter(shown) })).filter((g) => g.units.length);
  const skim = s.skim.filter(shown);
  const safe = s.safe.filter(shown);
  const close = groups.flatMap((g) => g.units);
  document.title = `focus: ${report.label}`;

  const total = report.units.filter((_, i) => shown(i)).length;
  const label = h('div', { className: 'label muted' }, report.url && /^https?:/.test(report.url) ? h('a', { href: report.url }, report.label) : report.label);
  const headline = close.length ? `Read ${close.length} of ${plural(total, 'change')} closely` : !total ? 'Nothing new' : noMap(report, view) ? 'Nothing is marked' : 'Nothing here needs a close read';
  const left = h('span', { className: 'muted' });

  app.replaceChildren(
    h('header', {}, label, h('h1', {}, headline), h('span', { className: 'muted' }, `${lines(report, close)} of ${plural(lines(report, [...close, ...skim, ...safe]), 'line')}`), left),
    controls(),
    ...notes(),
    treemap(),
    legend(),
    h('div', { className: 'columns' },
      navigation(groups, skim),
      h('main', {},
        ...groups.map((g) => h('section', {},
          h('h2', {}, g.name, chip(g.level)),
          h('p', {}, g.checks.length ? `Check: ${g.checks.join(' ')}` : ''),
          ...g.units.map((i) => card(i, true)))),
        byFile('Skim', 'Not marked in the map. That doesn’t mean it’s safe.', skim),
        byFile('Marked safe', 'The map says these can be skipped.', safe),
      ),
    ),
  );
  progress = () => {
    const done = close.filter((i) => read.has(report.units[i]!.id)).length;
    left.textContent = close.length ? `${done} of ${close.length} read` : '';
    const bar = document.querySelector<HTMLElement>('.bar i');
    if (bar) bar.style.width = `${close.length ? (100 * done) / close.length : 0}%`;
    for (const el of document.querySelectorAll<HTMLElement>('[data-unit]')) el.classList.toggle('done', read.has(report.units[Number(el.dataset.unit)]!.id));
  };
  progress();
  drawMap();
}

function controls(): HTMLElement {
  const out = h('div', { className: 'controls' });
  const other = report.views[1];
  if (other) {
    const button = (v: View, text: string) => h('button', { type: 'button', 'aria-pressed': String(view === v), onclick: () => { view = v; render(); } }, text);
    const d = mapDifference(report)!;
    const change = [d.up.length && `${d.up.length} read more closely`, d.down.length && `${d.down.length} less closely`].filter(Boolean).join(', ');
    out.append(
      h('div', { className: 'switch', role: 'group', 'aria-label': 'Map' }, button(report.views[0], report.hasMap ? 'Map of the target branch' : 'No map (target branch)'), button(other, other.missing ? 'No map (deleted by this change)' : 'New map of this change')),
      h('span', { className: 'muted' }, change ? `${other.missing ? 'Without the map' : 'With the new map'}: ${change}.` : 'The new map rates everything the same.'),
    );
  }
  if (report.since) {
    const box = h('input', { type: 'checkbox', onchange: () => { onlyNew = box.checked; render(); } });
    box.checked = onlyNew;
    out.append(h('label', {}, box, ` Only what is new since ${report.since.who ?? 'the last review'} (${report.since.sha.slice(0, 8)})`));
  }
  return out;
}

function notes(): HTMLElement[] {
  const out: HTMLElement[] = [];
  const box = (name: string, list: string[]) => {
    if (list.length) out.push(h('details', { className: 'notes', open: list.length <= 6 }, h('summary', {}, `${name} (${list.length})`), h('ul', {}, ...list.map((t) => h('li', {}, t)))));
  };
  const none = noMap(report, view);
  if (none) out.push(h('div', { className: 'notes' }, none));
  box('The map may need an update', mapNotes(report));
  box('Tests removed', view.removedTests);
  return out;
}

const chip = (l: Level) => h('span', { className: `chip ${l}` }, LEVEL_NAME[l]);

// ---------------------------------------------------------------- treemap

const treemap = () => h('div', { className: 'map', role: 'group', 'aria-label': 'All changes by size' });
const legend = () =>
  h('div', { className: 'legend' },
    ...(['critical', 'high', 'medium', 'skim', 'safe'] as Level[]).filter((l) => view.ratings.some((r) => r.level === l)).map((l) => h('span', {}, h('i', { className: l }), LEVEL_NAME[l])),
    report.units.some((u) => u.move) && h('span', {}, h('i', { className: 'tile moved safe', style: 'position:static;padding:0' }), 'Moved or renamed'),
    h('span', {}, 'Area: changed lines. Keys: j and k to step, x to mark as read.'));

function drawMap() {
  const host = document.querySelector<HTMLElement>('.map')!;
  const units = report.units.map((_, i) => i).filter(shown);
  const isSafe = (i: number) => view.ratings[i]!.level === 'safe';
  const rest = units.filter((i) => !isSafe(i)).reduce((n, i) => n + Math.max(2, size(report.units[i]!)), 0);
  // A huge lockfile that is marked safe must not push everything else into a corner.
  const allSafe = units.filter(isSafe).reduce((n, i) => n + Math.max(2, size(report.units[i]!)), 0);
  const shrink = rest ? Math.min(1, (rest * 0.12) / (allSafe || 1)) : 1;
  const value = (i: number) => Math.max(2, size(report.units[i]!)) * (isSafe(i) ? shrink : 1);
  const files = new Map<string, number[]>();
  for (const i of units) files.set(report.units[i]!.path, [...(files.get(report.units[i]!.path) ?? []), i]);
  host.hidden = !units.length;

  const tiles: HTMLElement[] = [];
  // Next to a huge file, a small one still needs a tile to click on.
  const [w, high] = [host.clientWidth, host.clientHeight];
  const pixels = Math.max(60, (12 * Math.min(w, high)) / Math.max(1, files.size - 1));
  const least = (pixels * units.reduce((n, i) => n + value(i), 0)) / (w * high || 1);
  const items = [...files].map(([path, list]) => ({ value: Math.max(least, list.reduce((n, i) => n + value(i), 0)), data: { path, list } }));
  for (const f of squarify(items, 0, 0, host.clientWidth, host.clientHeight)) {
    const named = f.w > 70 && f.h > 44;
    if (named) {
      // Shortened from the left, because the end of a path says more.
      const name = h('div', { className: 'file-name', title: f.data.path }, `\u200e${f.data.path}`);
      Object.assign(name.style, { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w - 6}px` });
      tiles.push(name);
    }
    const top = named ? 16 : 0;
    for (const t of squarify(f.data.list.map((i) => ({ value: value(i), data: i })), f.x, f.y + top, Math.max(1, f.w - 4), Math.max(1, f.h - top - 4))) {
      const u = report.units[t.data]!;
      const level = view.ratings[t.data]!.level;
      const text = `${title(u)} in ${u.path}: ${LEVEL_NAME[level]}, ${[counts(u), facts(u)].filter(Boolean).join(', ')}`;
      const el = h('button', { type: 'button', className: `tile ${level}${u.move ? ' moved' : ''}`, 'data-unit': t.data, title: text, 'aria-label': text, onclick: () => go(t.data) }, t.w > 46 && t.h > 20 && h('span', {}, u.name || u.path.slice(u.path.lastIndexOf('/') + 1)));
      Object.assign(el.style, { left: `${t.x}px`, top: `${t.y}px`, width: `${Math.max(1, t.w - 1.5)}px`, height: `${Math.max(1, t.h - 1.5)}px`, ...(t.w < 14 || t.h < 10 ? { padding: '0' } : {}) });
      tiles.push(el);
    }
  }
  host.replaceChildren(...tiles);
  progress();
}
let width = 0;
new ResizeObserver(() => {
  if (app.clientWidth === width) return;
  width = app.clientWidth;
  if (document.querySelector('.map')) drawMap();
}).observe(app);

// ---------------------------------------------------------------- lists

function navigation(groups: { name: string; units: number[] }[], skim: number[]): HTMLElement {
  const item = (i: number, text: string) => h('a', { href: '#', 'data-unit': i, title: `${report.units[i]!.path} ${report.units[i]!.name}`, onclick: (e: Event) => { e.preventDefault(); go(i); } }, h('span', {}, text), h('span', { className: 'muted' }, counts(report.units[i]!)));
  const files = new Map<string, number>();
  for (const i of skim) if (!files.has(report.units[i]!.path)) files.set(report.units[i]!.path, i);
  const short = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  return h('nav', { 'aria-label': 'Changes' },
    h('div', { className: 'bar' }, h('i')),
    ...groups.flatMap((g) => [h('h3', {}, g.name), ...g.units.map((i) => item(i, report.units[i]!.name || short(report.units[i]!.path)))]),
    skim.length > 0 && h('h3', {}, 'Skim'),
    ...[...files].map(([path, i]) => h('a', { href: '#', title: path, onclick: (e: Event) => { e.preventDefault(); go(i, false); } }, h('span', {}, short(path)))));
}

function byFile(name: string, text: string, units: number[]): HTMLElement | null {
  if (!units.length) return null;
  const files = new Map<string, number[]>();
  for (const i of units) files.set(report.units[i]!.path, [...(files.get(report.units[i]!.path) ?? []), i]);
  const body = h('div', {});
  const openAll = h('button', { type: 'button', className: 'link', onclick: () => units.forEach((i) => (cards.get(i)!.open = true)) }, 'Open all');
  for (const [path, list] of files) body.append(h('h4', {}, path), ...list.map((i) => card(i, false)));
  return h('section', {}, h('h2', {}, name, h('span', { className: 'muted' }, `${plural(list(units).size, 'file')}, ${plural(lines(report, units), 'line')}`)), h('p', { className: 'muted' }, text, ' ', openAll), body);
}
const list = (units: number[]) => new Set(units.map((i) => report.units[i]!.path));

function card(i: number, close: boolean): HTMLDetailsElement {
  const u = report.units[i]!;
  const url = link(report, u);
  const at = u.lines.find((l) => l[0] !== ' ') ?? u.lines[0];
  const where = `${u.path}${at ? `:${at[2] || at[1]}` : ''}`;
  const tick = h('input', { type: 'checkbox', onchange: () => mark(i, tick.checked) });
  tick.checked = read.has(u.id);
  const stop = (e: Event) => e.stopPropagation();
  const el = h('details', { className: 'unit', 'data-unit': i },
    h('summary', {},
      h('span', { className: 'name' }, title(u)),
      close && h('span', { className: 'path' }, url ? h('a', { href: url, target: '_blank', rel: 'noopener', onclick: stop }, where) : where),
      h('span', { className: 'count' }, counts(u)),
      u.move && h('span', { className: 'fact move' }, moveText(u)),
      h('span', { className: 'fact muted' }, u.move ? u.notes.join(', ') : facts(u)),
      !close && url && h('a', { className: 'path', href: url, target: '_blank', rel: 'noopener', onclick: stop }, 'code'),
      u.seen && h('span', { className: 'fact muted' }, 'already reviewed'),
      h('label', { className: 'read', onclick: stop }, tick, 'Read')),
  );
  let filled = false;
  const fill = () => {
    if (filled || !el.open) return;
    filled = true;
    el.append(unitBody(u, i));
  };
  el.addEventListener('toggle', fill);
  // What was read before, and moves without a change, stay folded.
  el.open = close && !read.has(u.id) && !u.seen && !(u.move && !size(u));
  fill();
  cards.set(i, el);
  return el;
}

function unitBody(u: Unit, i: number): HTMLElement {
  const body = h('div', { className: 'body' });
  const rating = view.ratings[i]!;
  const home = summarize(report, view).close.find((g) => g.units.includes(i));
  const extra = [
    ...rating.areas.map((a) => view.areas[a]!).filter((a) => a.name !== home?.name || (a.check && !home.checks.includes(a.check))).map((a) => `Also in ${a.name}: ${a.check}`),
    ...rating.hits.map((x) => `${x.name}, line ${x.line}. ${x.check}`),
    rating.behind && `Marked because of where it was. The map ${rating.behind === 'lower' ? 'rates its new place lower' : 'doesn’t cover its new place'}.`,
    rating.unparsed && 'Part of this file couldn’t be parsed, so it counts as marked.',
  ].filter((x): x is string => !!x);
  if (extra.length) body.append(h('p', { className: 'muted' }, ...extra.flatMap((t, n) => (n ? [h('br'), t] : [t]))));
  if (u.move && !size(u)) {
    const show = h('button', { type: 'button', className: 'link', onclick: () => show.parentElement!.replaceWith(diff(u, rating.hits.map((x) => x.line), true)) }, 'Show the code');
    body.append(h('p', {}, 'Nothing changed in the body. ', u.lines.length > 0 && show));
  } else if (u.lines.length) body.append(diff(u, rating.hits.map((x) => x.line), false));
  else body.append(h('p', { className: 'muted' }, 'No lines to show.'));
  if (u.omitted) body.append(h('p', { className: 'muted' }, `${plural(u.omitted, 'more line')} not shown.`));
  return body;
}

// ---------------------------------------------------------------- diff

/** The part between the common start and end of two lines. */
function middle(a: string, b: string): [number, number, number] | undefined {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  // Two lines with little in common are easier to read without marks.
  return (s + e) * 3 >= Math.max(a.trim().length, b.trim().length) ? [s, a.length - e, b.length - e] : undefined;
}

function diff(u: Unit, hits: number[], all: boolean): HTMLElement {
  const rows = h('tbody', {});
  const ls = u.lines;
  // Pair each removed line with the added line that replaced it.
  const marks = new Map<number, [number, number]>();
  for (let i = 0; i < ls.length; ) {
    let d = i;
    while (ls[d]?.[0] === '-') d++;
    let a = d;
    while (ls[a]?.[0] === '+') a++;
    if (d > i && a - d === d - i)
      for (let k = 0; k < d - i; k++) {
        const m = middle(ls[i + k]![3], ls[d + k]![3]);
        if (!m) continue;
        marks.set(i + k, [m[0], m[1]]);
        marks.set(d + k, [m[0], m[2]]);
      }
    i = Math.max(a, i + 1);
  }
  const row = (l: DiffLine, i: number) => {
    const m = marks.get(i);
    const t = l[3];
    const code = m && m[1] > m[0] ? [t.slice(0, m[0]), h('mark', {}, t.slice(m[0], m[1])), t.slice(m[1])] : [t];
    const kind = l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : '';
    return h('tr', { className: `${kind}${kind && hits.includes(l[2] || l[1]) ? ' hit' : ''}` }, h('td', { className: 'no' }, l[1] ? String(l[1]) : ''), h('td', { className: 'no' }, l[2] ? String(l[2]) : ''), h('td', { className: 'code', 'data-op': l[0] }, ...code));
  };
  const near = (i: number) => all || ls.slice(Math.max(0, i - 3), i + 4).some((l) => l[0] !== ' ');
  let oldNo = 0;
  let newNo = 0;
  for (let i = 0; i < ls.length; i++) {
    let end = i;
    while (end < ls.length && !near(end)) end++;
    if (end - i > 1) {
      const from = i;
      const gap: HTMLElement = h('tr', { className: 'gap' }, h('td', { colspan: 3 }, h('button', { type: 'button', onclick: () => gap.replaceWith(...ls.slice(from, end).map((l, k) => row(l, from + k))) }, plural(end - from, 'unchanged line'))));
      rows.append(gap);
      [, oldNo, newNo] = ls[end - 1]!;
      i = end - 1;
      continue;
    }
    const l = ls[i]!;
    const jump = (l[1] && oldNo && l[1] > oldNo + 1) || (l[2] && newNo && l[2] > newNo + 1);
    if (jump && i) rows.append(h('tr', { className: 'gap' }, h('td', { colspan: 3 }, '⋯')));
    rows.append(row(l, i));
    oldNo = l[1] || oldNo;
    newNo = l[2] || newNo;
  }
  return h('div', { className: 'scroll' }, h('table', { className: 'diff' }, rows));
}

// ---------------------------------------------------------------- moving around

function go(i: number, open = true) {
  const el = cards.get(i);
  if (!el) return;
  if (current !== undefined) cards.get(current)?.classList.remove('current');
  current = i;
  el.classList.add('current');
  if (open) el.open = true;
  el.scrollIntoView({ block: 'start' });
  el.querySelector('summary')!.focus({ preventScroll: true });
}

function mark(i: number, on: boolean) {
  const id = report.units[i]!.id;
  if (on) read.add(id);
  else read.delete(id);
  save();
  const el = cards.get(i)!;
  el.querySelector<HTMLInputElement>('.read input')!.checked = on;
  el.open = !on;
  progress();
}

addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const order = [...cards.keys()];
  const at = current === undefined ? -1 : order.indexOf(current);
  if (e.key === 'j' && at + 1 < order.length) go(order[at + 1]!);
  else if (e.key === 'k' && at > 0) go(order[at - 1]!);
  else if (e.key === 'x' && current !== undefined) {
    const on = !read.has(report.units[current]!.id);
    mark(current, on);
    if (on && at + 1 < order.length) go(order[at + 1]!);
  }
});

render();
