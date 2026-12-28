import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, deadEntries } from '../src/analyze.ts';
import { parseMap } from '../src/map.ts';
import { mapNotes } from '../src/summary.ts';
import type { Report } from '../src/types.ts';
import { repo, review, type Files } from './helpers.ts';

const fn = (name: string, ...body: string[]) => `func ${name}() {\n${body.map((l) => `\t${l}\n`).join('')}}\n`;
const BODY = ['open()', 'check(user)', 'log(user)', 'store(user)', 'close()'];
const map = (o: object) => `${JSON.stringify(o)}\n`;
const area = (...code: string[]) => ({ name: 'gate', check: 'Still denies', level: 'critical', code });

/** One line per unit: "level path name status move +a -r". */
const list = (r: Report, view = 0) =>
  r.units.map((u, i) => [r.views[view]!.ratings[i]!.level, u.path, u.name || '-', u.status, u.move && `${u.move.how}:${u.move.path}:${u.move.name}`, `+${u.added}`, `-${u.removed}`].filter(Boolean).join(' '));

test('changes are attributed to symbols', async () => {
  const r = await review({ 'a.go': `package a\n\nimport "x"\n\n${fn('keep', ...BODY)}\n${fn('edit', ...BODY)}` }, { 'a.go': `package a\n\nimport "y"\n\n${fn('keep', ...BODY)}\n${fn('edit', ...BODY, 'more()')}\n${fn('fresh', 'x()')}` });
  assert.deepEqual(list(r), ['skim a.go - changed +1 -1', 'skim a.go edit changed +1 -0', 'skim a.go fresh added +3 -0']);
});

test('a moved function shows where it came from, and only what changed in its body', async () => {
  const before = { 'a.go': `package a\n\n${fn('x', ...BODY)}\n${fn('y', ...BODY.map((l) => `y.${l}`))}\n${fn('z', 'z()')}` };
  const r = await review(before, { 'a.go': `package a\n\n${fn('z', 'z()')}`, 'b.go': `package a\n\n${fn('x', ...BODY)}\n${fn('y', ...BODY.map((l) => `y.${l}`), 'y.new()')}` });
  assert.deepEqual(list(r), ['skim b.go - added +1 -0', 'skim b.go x changed moved:a.go:x +0 -0', 'skim b.go y changed moved:a.go:y +1 -0']);
});

test('renames, with and without a move, and new order', async () => {
  const other = ['a1()', 'a2()', 'a3()', 'a4()'];
  const r = await review({ 'a.go': `package a\n\n${fn('one', ...BODY)}\n${fn('two', ...other)}\n${fn('three', 'q()')}` }, { 'a.go': `package a\n\n${fn('three', 'q()')}\n${fn('uno', ...BODY)}`, 'b.go': `package a\n\n${fn('dos', ...other)}` });
  assert.deepEqual(list(r).slice(0, 2).sort(), ['skim a.go three changed reordered:a.go:three +0 -0', 'skim a.go uno changed renamed:a.go:one +1 -1']);
  assert.ok(list(r).includes('skim b.go dos changed moved:a.go:two +1 -1'));
});

test('a method that leaves its class is still recognised despite new indentation', async () => {
  const body = ['open();', 'check(user);', 'store(user);', 'close();'];
  const r = await review({ 'a.ts': `class A {\n  keep() {}\n\n  save() {\n${body.map((l) => `    ${l}\n`).join('')}  }\n}\n` }, { 'a.ts': 'class A {\n  keep() {}\n}\n', 'b.ts': `export function save() {\n${body.map((l) => `  ${l}\n`).join('')}}\n` });
  assert.deepEqual(list(r), ['skim b.ts save changed moved:a.ts:A.save +1 -1']);
});

test('short lookalikes are not called moves', async () => {
  const r = await review({ 'a.go': `package a\n\n${fn('one', 'return')}` }, { 'a.go': 'package a\n', 'b.go': `package a\n\n${fn('two', 'return')}` });
  assert.ok(!r.units.some((u) => u.move));
});

test('marked code stays marked when it moves, and the map is told', async () => {
  const before: Files = { '.focus.json': map({ areas: [area('src/gate.go', 'src/main.go#run')] }), 'src/gate.go': `package a\n\n${fn('decide', ...BODY)}`, 'src/main.go': `package a\n\n${fn('run', ...BODY.slice(1))}\n${fn('usage', 'print()')}` };
  const r = await review(before, { 'src/gate.go': null, 'src/new.go': `package a\n\n${fn('decide', ...BODY, 'x()')}`, 'src/main.go': `package a\n\n${fn('run', ...BODY.slice(1), 'x()')}\n${fn('usage', 'print(1)')}` });
  assert.deepEqual(list(r).filter((l) => !l.includes(' - ')), ['critical src/main.go run changed +1 -0', 'skim src/main.go usage changed +1 -1', 'critical src/new.go decide changed +1 -0']);
  assert.ok(r.units.some((u) => u.notes.includes('file renamed from src/gate.go')));
  const v = r.views[0];
  assert.equal(v.ratings[r.units.findIndex((u) => u.name === 'decide')]!.behind, 'uncovered');
  assert.deepEqual(v.dead, [{ area: 'gate', entry: 'src/gate.go' }]);
});

test('the target branch rates by default, and the new map is a second view', async () => {
  const before: Files = { '.focus.json': map({ areas: [area('a.go')] }), 'a.go': `package a\n\n${fn('x', 'a()')}`, 'b.go': `package a\n\n${fn('y', 'a()')}` };
  const r = await review(before, { '.focus.json': map({ areas: [area('b.go')], safe: ['a.go'] }), 'a.go': `package a\n\n${fn('x', 'b()')}`, 'b.go': `package a\n\n${fn('y', 'b()')}` });
  assert.deepEqual(list(r, 0), ['high .focus.json - changed +1 -1', 'critical a.go x changed +1 -1', 'skim b.go y changed +1 -1']);
  assert.deepEqual(list(r, 1), ['high .focus.json - changed +1 -1', 'safe a.go x changed +1 -1', 'critical b.go y changed +1 -1']);
});

test('a first map in the change marks nothing until it is chosen', async () => {
  const r = await review({ 'a.go': `package a\n\n${fn('x', 'a()')}` }, { '.focus.json': map({ areas: [area('a.go')] }), 'a.go': `package a\n\n${fn('x', 'b()')}` });
  assert.equal(r.hasMap, false);
  assert.deepEqual(r.views.map((v) => v.ratings[1]!.level), ['skim', 'critical']);
});

test('a branch that is behind gets no second view for a map it never touched', async () => {
  const g = repo();
  const base = g.commit({ '.focus.json': map({ areas: [] }), 'a.go': 'package a\n' });
  g.run('checkout', '-q', '-b', 'feature');
  const head = g.commit({ 'a.go': `package a\n\n${fn('x', 'a()')}` });
  g.run('checkout', '-q', 'main');
  const tip = g.commit({ '.focus.json': map({ areas: [area('a.go')] }) });
  const r = await analyze({ git: g.git, base, head, mapFrom: tip, label: 't' });
  assert.equal(r.views.length, 1);
  assert.equal(r.views[0].ratings[0]!.level, 'critical');
});

test('only the map can say safe, and only for both sides of a move', async () => {
  const r = await review(
    { '.focus.json': map({ safe: ['gen/', '*.lock'] }), 'real.go': `package a\n\n${fn('x', ...BODY)}\n${fn('y', 'a()')}`, 'a.lock': '1\n', 'package-lock.json': '{}\n' },
    { 'real.go': `package a\n\n${fn('y', 'a()')}`, 'gen/x.go': `package a\n\n${fn('x', ...BODY)}`, 'a.lock': '2\n', 'package-lock.json': '{ }\n' },
  );
  assert.deepEqual(list(r), ['safe a.lock - changed +1 -1', 'safe gen/x.go - added +1 -0', 'skim gen/x.go x changed moved:real.go:x +0 -0', 'skim package-lock.json - changed +1 -1']);
});

test('excluded entries, tests and patterns', async () => {
  const before: Files = { '.focus.json': map({ areas: [area('src/', '!src/render.go')], patterns: [{ name: 'Skips', check: 'Why?', match: '\\bSkip\\(', code: ['**/*_test.go'] }] }), 'src/a.go': 'package a\n', 'src/render.go': 'package a\n', 'src/a_test.go': `package a\n\n${fn('TestA', 'a()')}\n${fn('TestB', 'b()')}\n${fn('helper', 'h()')}` };
  const r = await review(before, { 'src/a.go': 'package b\n', 'src/render.go': 'package b\n', 'src/a_test.go': `package a\n\n${fn('TestA', 't.Skip()')}` });
  assert.deepEqual(list(r), ['critical src/a.go - changed +1 -1', 'medium src/a_test.go TestA changed +1 -1', 'skim src/a_test.go TestB deleted +0 -3', 'skim src/a_test.go helper deleted +0 -3', 'skim src/render.go - changed +1 -1']);
  assert.deepEqual(r.views[0].removedTests, ['src/a_test.go: TestB']);
});

test('code that does not parse counts as every symbol the map names in that file', async () => {
  const r = await review({ '.focus.json': map({ areas: [area('a.go#decide')] }), 'a.go': `package a\n\n${fn('decide', 'a()')}\n${fn('other', 'a()')}` }, { 'a.go': `package a\n\n${fn('decide', 'a()')}\n${fn('other', 'if {{{ b(')}` });
  assert.ok(r.units.some((_, i) => r.views[0].ratings[i]!.level === 'critical' && r.views[0].ratings[i]!.unparsed));
});

test('a new class is one unit while it is small, and its members are when it is large', async () => {
  const cls = (n: number) => `class A {\n${Array.from({ length: n }, (_, i) => `  m${i}() {\n    return ${i};\n  }\n`).join('')}}\n`;
  const small = await review({ 'x.md': '' }, { 'a.ts': cls(3) });
  assert.deepEqual(list(small), ['skim a.ts A added +11 -0']);
  assert.deepEqual(small.units[0]!.lines.map((l) => l[2]), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal((await review({ 'x.md': '' }, { 'a.ts': cls(60) })).units.length, 61);
  // A mark on one member keeps the members apart.
  const marked = await review({ '.focus.json': map({ areas: [area('a.ts#A.m1')] }) }, { 'a.ts': cls(3) });
  assert.ok(list(marked).includes('critical a.ts A.m1 added +3 -0'));
});

test('files without readable changes are still listed', async () => {
  const g = repo();
  const base = g.commit({ 'crlf.go': 'package a\n', 'bin': 'a\0b', 'old name.txt': 'same\ntext\nhere\n', 'run.sh': 'x\n' });
  g.run('mv', 'old name.txt', 'new "name".txt');
  g.run('update-index', '--chmod=+x', 'run.sh');
  g.run('commit', '-q', '-m', 'x');
  g.run('config', 'core.fileMode', 'false');
  const head = g.commit({ 'crlf.go': 'package a\r\n', 'bin': 'a\0c', 'empty': '' });
  const r = await analyze({ git: g.git, base, head, mapFrom: base, label: 't' });
  assert.deepEqual(r.units.map((u) => `${u.path}: ${u.notes.join(', ')}`), ['bin: binary', 'crlf.go: line endings changed', 'empty: new file', 'new "name".txt: file renamed from old name.txt', 'run.sh: mode 100644 → 100755']);
});

test('since the last review: a rebase changes nothing, an edit does', async () => {
  const g = repo();
  const first = { 'a.go': `package a\n\n${fn('x', ...BODY)}\n${fn('y', ...BODY)}`, 'b.go': 'package a\n' };
  const base1 = g.commit(first);
  g.run('checkout', '-q', '-b', 'f');
  const head1 = g.commit({ 'a.go': `package a\n\n${fn('x', ...BODY, 'n()')}\n${fn('y', ...BODY, 'n()')}` });
  g.run('checkout', '-q', '-b', 'g', base1);
  const base2 = g.commit({ 'b.go': 'package b\n', 'a.go': `package a\n\n${fn('top', 'x()')}\n${fn('x', ...BODY)}\n${fn('y', ...BODY)}` });
  const head2 = g.commit({ 'a.go': `package a\n\n${fn('top', 'x()')}\n${fn('x', ...BODY, 'n()')}\n${fn('y', ...BODY, 'other()')}` });
  const r = await analyze({ git: g.git, base: base2, head: head2, mapFrom: base2, label: 't', since: { base: base1, head: head1 } });
  assert.deepEqual(r.units.map((u) => [u.name, !!u.seen]), [['x', true], ['y', false]]);
});

test('dead entries', async () => {
  const g = repo();
  const head = g.commit({ 'a.go': `package a\n\n${fn('x', 'a()')}` });
  const m = parseMap(map({ areas: [area('a.go', 'a.go#x', 'a.go#y', 'b.go')], safe: ['*.lock'] }));
  assert.deepEqual((await deadEntries(g.git, head, m)).map((d) => d.entry), ['a.go#y', 'b.go', '*.lock']);
});

// Ways in which marked code could end up unmarked, or unmarked code skippable.

test('deleting the map is a new map that marks nothing', async () => {
  const r = await review({ '.focus.json': map({ areas: [area('a.go')] }), 'a.go': 'package a\n' }, { '.focus.json': null, 'a.go': 'package b\n' });
  assert.deepEqual(r.views.map((v) => v.ratings[1]!.level), ['critical', 'skim']);
  assert.deepEqual(r.views.map((v) => v.missing), [false, true]);
});

test('symbols survive when the other side is binary', async () => {
  const before = { '.focus.json': map({ areas: [area('a.go#decide')] }), 'a.go': `package a\n\n${fn('decide', ...BODY)}` };
  const r = await review(before, { 'a.go': 'a\0b' });
  assert.ok(list(r).includes('critical a.go decide deleted +0 -7'));
  const both = await review({ ...before, 'a.go': 'a\0b' }, { 'a.go': 'a\0c' });
  assert.equal(both.views[0].ratings[0]!.level, 'critical');
});

test('a file too large to parse counts as every symbol the map names in it', async () => {
  const big = `// ${'x'.repeat(1_600_000)}\n`;
  const m = map({ areas: [area('a.go#decide')] });
  const r = await review({ '.focus.json': m, 'a.go': `package a\n${big}` }, { 'a.go': `package b\n${big}` });
  assert.equal(r.views[0].ratings[0]!.level, 'critical');
  assert.deepEqual(r.views[0].dead, []);
});

test('entries apply to each name of a shared declaration', async () => {
  const change = async (m: object) => {
    const r = await review({ '.focus.json': map(m), 'a.go': 'package a\n\nvar x, y = 1, 2\n' }, { 'a.go': 'package a\n\nvar x, y = 3, 2\n' });
    return r.views[0].ratings[0]!.level;
  };
  assert.equal(await change({ areas: [area('a.go#x', '!a.go#y')] }), 'critical');
  assert.equal(await change({ areas: [area('a.go', '!a.go#x', '!a.go#y')] }), 'skim');
  assert.equal(await change({ safe: ['a.go#x'] }), 'skim');
  assert.equal(await change({ safe: ['a.go', '!a.go#y'] }), 'skim');
  assert.equal(await change({ safe: ['a.go#x', 'a.go#y'] }), 'safe');
});

test('code that does not parse is not safe because of a symbol entry', async () => {
  const change = async (...safe: string[]) => {
    const r = await review({ '.focus.json': map({ safe }), 'a.go': 'package a\n' }, { 'a.go': 'package a\n\n)))) {{{ ((\n' });
    return r.units.map((_, i) => r.views[0].ratings[i]!.level);
  };
  assert.ok((await change('a.go#other')).every((l) => l === 'skim'));
  assert.ok((await change('a.go', '!a.go#other')).every((l) => l === 'skim'));
  assert.ok((await change('a.go')).every((l) => l === 'safe'));
});

test('patterns also see lines that are too many to show', async () => {
  const lines = Array.from({ length: 3500 }, (_, i) => `line ${i}\n`).join('');
  const r = await review({ '.focus.json': map({ patterns: [{ name: 'p', check: 'c', match: 'danger' }] }) }, { 'a.txt': `${lines}danger\n` });
  assert.equal(r.units[0]!.omitted, 501);
  assert.equal(r.views[0].ratings[0]!.level, 'medium');
});

test('marked symbols of a renamed file are shown as moved, the others are not', async () => {
  const text = `package a\n\n${fn('decide', ...BODY)}\n${fn('other', 'x()')}`;
  const r = await review({ '.focus.json': map({ areas: [area('a.go#decide')] }), 'a.go': text }, { 'a.go': null, 'b.go': text });
  assert.deepEqual(list(r), ['skim b.go - changed +0 -0', 'critical b.go decide changed moved:a.go:decide +0 -0']);
  assert.equal(r.views[0].ratings[1]!.behind, 'uncovered');
  // If the whole file is marked, its own entry says it all.
  const whole = await review({ '.focus.json': map({ areas: [area('a.go')] }), 'a.go': text }, { 'a.go': null, 'b.go': text });
  assert.deepEqual(list(whole), ['critical b.go - changed +0 -0']);
});

test('a marked class in a renamed file is one unit, and changes next to it stay', async () => {
  const text = (n: number) => `class A {\n  a() {}\n\n  b() {}\n}\n\nclass B {\n  c() {}\n\n  d() {\n    return ${n};\n  }\n}\n`;
  const r = await review({ '.focus.json': map({ areas: [area('a.ts#A')] }), 'a.ts': text(1) }, { 'a.ts': null, 'b.ts': text(2) });
  assert.deepEqual(list(r), ['skim b.ts - changed +0 -0', 'critical b.ts A changed moved:a.ts:A +0 -0', 'skim b.ts B.d changed +1 -1']);
});

test('another binary is another change', async () => {
  const id = async (b: string) => (await review({ 'x.png': 'a\0a' }, { 'x.png': b })).units[0]!.id;
  assert.notEqual(await id('a\0b'), await id('a\0c'));
  assert.equal(await id('a\0b'), await id('a\0b'));
});

test('extensions that are names of object properties', async () => {
  const r = await review({ 'x.md': '' }, { 'notes.constructor': 'x\n', 'notes.__proto__': 'x\n' });
  assert.equal(r.units.length, 2);
});

test('blank lines inside a string are content', async () => {
  const ts = (gap: string) => `class A {\n  text = \`a\n${gap}b\`;\n\n  m() {}\n}\n`;
  const r = await review({ '.focus.json': map({ areas: [area('a.ts#A')] }), 'a.ts': ts('\n') }, { 'a.ts': ts('') });
  assert.deepEqual(list(r), ['critical a.ts A changed +0 -1']);
  const sql = (gap: string) => `describe("x", () => {\n  run(\`a\n${gap}b\`);\n\n  it("y", () => {});\n});\n`;
  assert.deepEqual(list(await review({ 'a.ts': sql('\n') }, { 'a.ts': sql('') })), ['skim a.ts x changed +0 -1']);
  const top = (gap: string) => `run(\`a\n${gap}b\`);\n\nfunction f() {}\n`;
  assert.deepEqual(list(await review({ 'a.ts': top('\n') }, { 'a.ts': top('') })), ['skim a.ts - changed +0 -1']);
  // Between members they still say nothing.
  const gap = (n: string) => `class A {\n  a() {}\n${n}  b() {}\n}\n`;
  assert.deepEqual((await review({ 'a.ts': gap('\n') }, { 'a.ts': gap('\n\n') })).units.map((u) => u.kind), ['file']);
});

test('new indentation of a moved function counts only inside strings', async () => {
  const body = (pad: string, text: string) => [`open();`, `const t = \`one`, `${text}two\`;`, `check(t);`, `store(t);`].map((l, i) => (i === 2 ? l : pad + l)).join('\n');
  const inClass = (text: string) => `class A {\n  keep() {}\n\n  save() {\n${body('    ', text)}\n  }\n}\n`;
  const alone = (text: string) => `export function save() {\n${body('  ', text)}\n}\n`;
  const moved = async (a: string, b: string) => {
    const u = (await review({ 'a.ts': inClass(a) }, { 'a.ts': 'class A {\n  keep() {}\n}\n', 'b.ts': alone(b) })).units.find((x) => x.name === 'save')!;
    assert.equal(u.move?.name, 'A.save');
    return `+${u.added} -${u.removed}`;
  };
  assert.equal(await moved('      ', '      '), '+1 -1');
  assert.equal(await moved('      ', '    '), '+2 -2');
  assert.equal(await moved('', ''), '+1 -1');
});

test('marked members show up when their class changes places', async () => {
  const A = 'class A {\n  one() {\n    a();\n  }\n\n  two() {\n    b();\n  }\n}\n';
  const B = 'class B {\n  main() {\n    c();\n  }\n\n  other() {\n    d();\n  }\n}\n';
  const swap = (...code: string[]) => review({ '.focus.json': map({ areas: [area(...code)] }), 'a.ts': `${A}\n${B}` }, { 'a.ts': `${B}\n${A}` });
  const moved = (await swap('nothing.ts')).units.find((u) => u.move)!.name;
  assert.deepEqual(list(await swap(`a.ts#${moved}.${moved === 'A' ? 'two' : 'other'}`)), [`skim a.ts ${moved} changed reordered:a.ts:${moved} +0 -0`, `critical a.ts ${moved}.${moved === 'A' ? 'two' : 'other'} changed reordered:a.ts:${moved}.${moved === 'A' ? 'two' : 'other'} +0 -0`]);
  // The class says it for all its members.
  assert.deepEqual(list(await swap(`a.ts#${moved}`)), [`critical a.ts ${moved} changed reordered:a.ts:${moved} +0 -0`]);
});

test('unchanged members are not listed next to their moved class', async () => {
  const text = (n: number) => `class A {\n  a() {}\n\n  b() {}\n\n  c() {\n    return ${n};\n  }\n}\n`;
  const r = await review({ '.focus.json': map({ areas: [area('a.ts#A')] }), 'a.ts': text(1) }, { 'a.ts': null, 'b.ts': text(2) });
  assert.deepEqual(list(r).filter((l) => l.startsWith('critical')), ['critical b.ts A changed moved:a.ts:A +0 -0', 'critical b.ts A.c changed +1 -1']);
});

test('entries for symbols in broken code are not called dead', async () => {
  const g = repo();
  const rev = g.commit({ 'a.go': 'package a\n\n)))) {{{ ((\nfunc decide( {\n', 'b.go': 'package b\n' });
  const dead = await deadEntries(g.git, rev, parseMap(map({ areas: [area('a.go#decide', 'b.go#gone')] })));
  assert.deepEqual(dead.map((d) => d.entry), ['b.go#gone']);
});

test('text that is not UTF-8 is still compared', async () => {
  const latin = (s: string) => Buffer.from(s, 'latin1');
  const r = await review({ 'a.go': latin(`package a\n\n${fn('x', 's("é")')}`) }, { 'a.go': latin(`package a\n\n${fn('x', 's("è")')}`) });
  assert.deepEqual(list(r), ['skim a.go x changed +1 -1']);
  assert.ok(r.units[0]!.lines.some((l) => l[3].includes('è')));
  const converted = await review({ 'a.txt': latin('é\n') }, { 'a.txt': 'é\n' });
  assert.deepEqual(converted.units[0]!.notes, ['encoding changed']);
});

test('exclusions also apply to tests an entry spells out', async () => {
  const level = async (path: string, text: (n: number) => string, ...code: string[]) => {
    const r = await review({ '.focus.json': map({ areas: [area(...code)] }), [path]: text(1) }, { [path]: text(2) });
    return r.views[0].ratings[0]!.level;
  };
  const go = (n: number) => `package a\n\nvar x = ${n}\n`;
  assert.equal(await level('src/a_test.go', go, 'src/*_test.go'), 'critical');
  assert.equal(await level('src/a_test.go', go, 'src/*_test.go', '!src/'), 'skim');
  const rs = (n: number) => `mod tests {\n    fn a() {\n        x(${n});\n    }\n}\n`;
  assert.equal(await level('src/a.rs', rs, 'src/a.rs#tests'), 'critical');
  assert.equal(await level('src/a.rs', rs, 'src/a.rs#tests', '!src/a.rs'), 'skim');
});

test('a very long function does not stop the report', async () => {
  const long = (n: number) => `package a\n\nfunc x() {\n${'\ta()\n'.repeat(200_000)}\tb(${n})\n}\n`;
  const r = await review({ 'a.go': long(1) }, { 'a.go': long(2) });
  assert.deepEqual(list(r), ['skim a.go x changed +1 -1']);
});

test('a line that moves past a symbol is a change', async () => {
  const f = 'function routes() {\n  a();\n  b();\n}\n';
  const top = await review({ 'a.ts': `init();\napp.use(auth);\n\n${f}` }, { 'a.ts': `init();\n\n${f}\napp.use(auth);\n` });
  assert.deepEqual(list(top), ['skim a.ts - changed +1 -1']);
  assert.deepEqual(top.units[0]!.notes, ['lines moved past other symbols']);
  const cls = (a: string, b: string, n: number) => `class A {\n${a}  m() {\n    x();\n  }\n${b}\n  n() {\n    return ${n};\n  }\n}\n`;
  const inner = await review({ '.focus.json': map({ areas: [area('a.ts#A')] }), 'a.ts': cls('  v = this.f();\n', '', 1) }, { 'a.ts': cls('', '  v = this.f();\n', 2) });
  assert.deepEqual(list(inner), ['critical a.ts A changed +1 -1', 'critical a.ts A.n changed +1 -1']);
  const cs = (a: string, b: string) => `class A {\n#if DEBUG\n  void A1() { x(); }\n${a}\n  void B1() {\n    y();\n  }\n${b}}\n`;
  assert.ok((await review({ 'a.cs': cs('#endif\n', '') }, { 'a.cs': cs('', '#endif\n') })).units.some((u) => u.added === 1 && u.removed === 1));
  // Also when the class moves to another file at the same time.
  const both = await review({ 'a.ts': cls('  v = this.f();\n', '', 1), 'k.ts': 'k();\n' }, { 'a.ts': null, 'b.ts': cls('', '  v = this.f();\n', 1), 'k.ts': 'l();\n' });
  assert.ok(both.units.some((u) => u.name === 'A' && u.added === 1 && u.removed === 1), list(both).join('\n'));
  // A symbol that moves doesn't drag the lines around it along.
  const g = 'function g() {\n  c();\n  d();\n}\n';
  const h = 'function h() {\n  e();\n  i();\n}\n';
  const swap = await review({ 'a.ts': `${f}\none();\n\n${g}\ntwo();\n\n${h}` }, { 'a.ts': `one();\n\n${g}\ntwo();\n\n${h}\n${f}` });
  assert.deepEqual(list(swap), ['skim a.ts routes changed reordered:a.ts:routes +0 -0']);
});

test('new line endings are mentioned next to other changes', async () => {
  const r = await review({ 's.sh': 'a\r\nb\r\n' }, { 's.sh': 'a\nc\n' });
  assert.deepEqual(r.units[0]!.notes, ['line endings changed']);
  const go = `package a\n\n${fn('x', 'a()')}`;
  const sym = await review({ 'a.go': go }, { 'a.go': go.replace('a()', 'b()').replace(/\n/g, '\r\n') });
  assert.deepEqual(sym.units.map((u) => u.notes), [['line endings changed'], []]);
});

test('a long symbol that moved unchanged still has its code', async () => {
  const text = `package a\n\n${fn('x', ...Array.from({ length: 400 }, (_, i) => `a(${i})`))}`;
  const r = await review({ 'a.go': `${text}\n${fn('y', 'z()')}` }, { 'a.go': `package a\n\n${fn('y', 'z()')}`, 'b.go': text });
  const u = r.units.find((x) => x.name === 'x')!;
  assert.deepEqual([u.move?.how, u.lines.length, u.omitted], ['moved', 402, 0]);
});

test('a safe file or class does not hide a symbol that is not safe', async () => {
  const text = `package a\n\n${fn('x', ...BODY)}\n${fn('y', 'z()')}`;
  const r = await review({ '.focus.json': map({ safe: ['**', '!a.go#x'] }), 'a.go': text }, { 'a.go': null, 'b.go': text });
  assert.deepEqual(list(r), ['safe b.go - changed +0 -0', 'skim b.go x changed moved:a.go:x +0 -0']);
  const cls = (n: string) => `class ${n} {\n  one() {\n    a();\n  }\n\n  two() {\n    b();\n  }\n}\n`;
  const swap = (...safe: string[]) => review({ '.focus.json': map({ safe }), 'a.ts': `${cls('A')}\n${cls('B')}` }, { 'a.ts': `${cls('B')}\n${cls('A')}` });
  const moved = (await swap()).units[0]!.name;
  assert.deepEqual((await swap('a.ts', `!a.ts#${moved}.two`)).units.map((u) => u.name), [moved, `${moved}.two`]);
});

test('an entry with alternatives spells out tests too', async () => {
  const level = async (path: string, code: string) => {
    const r = await review({ '.focus.json': map({ areas: [area(code)] }), [path]: 'a();\n' }, { [path]: 'b();\n' });
    return `${r.views[0].ratings[0]!.level} ${r.views[0].dead.length}`;
  };
  assert.equal(await level('src/a.test.ts', 'src/*.{test,spec}.ts'), 'critical 0');
  assert.equal(await level('src/a.test.ts', 'src/{a,b}.{ts,test.ts}'), 'critical 0');
  assert.equal(await level('src/a.test.ts', 'src/*.{ts,js}'), 'skim 1');
  // Only the alternative that names tests brings them in.
  assert.equal(await level('src/b.test.ts', 'src/{*,a.test}.ts'), 'skim 1');
});

test('a member that came along is measured by its class, not by the rest of the file', async () => {
  const cls = (n: string) => `class ${n} {\n  one() {\n    a${n}();\n  }\n\n  two() {\n    b${n}();\n  }\n}\n`;
  const swap = (m: object) => review({ '.focus.json': map(m), 'a.ts': `x();\n\n${cls('A')}\n${cls('B')}` }, { 'a.ts': `y();\n\n${cls('B')}\n${cls('A')}` });
  const M = (await swap({})).units.find((u) => u.move)!.name;
  assert.deepEqual(list(await swap({ safe: [`a.ts#${M}`, `!a.ts#${M}.two`] })).map((l) => l.split(' ').slice(0, 3).join(' ')), ['skim a.ts -', `safe a.ts ${M}`, `skim a.ts ${M}.two`]);
  assert.deepEqual(list(await swap({ areas: [area('a.ts', `!a.ts#${M}`, `a.ts#${M}.two`)] })).map((l) => l.split(' ').slice(0, 3).join(' ')), ['critical a.ts -', `skim a.ts ${M}`, `critical a.ts ${M}.two`]);
});

test('test files can be spelled out with a leading slash or any extension', async () => {
  const level = async (path: string, code: string) => (await review({ '.focus.json': map({ areas: [area(code)] }), [path]: 'a\n' }, { [path]: 'b\n' })).views[0].ratings[0]!.level;
  assert.equal(await level('tests/a.ts', '/tests/'), 'critical');
  assert.equal(await level('a_test.go', './a_test.go'), 'critical');
  assert.equal(await level('src/a.test.ts', 'src/*.test.*'), 'critical');
  assert.equal(await level('src/a.test.ts', 'src/*.*'), 'skim');
});

test('names bound by destructuring can be marked', async () => {
  const r = await review({ '.focus.json': map({ areas: [area('a.ts#GET')] }), 'a.ts': 'export const { GET, POST: post, x = y, ...rest } = h(1), [q] = z;\n' }, { 'a.ts': 'export const { GET, POST: post, x = y, ...rest } = h(2), [q] = z;\n' });
  assert.deepEqual(list(r), ['critical a.ts GET, post, x, 2 more changed +1 -1']);
});

test('entries of patterns can be dead too', async () => {
  const r = await review({ '.focus.json': map({ patterns: [{ name: 'p', check: 'c', match: 'x', code: ['gone.ts'] }, { name: 'q', check: 'c', match: 'x' }] }), 'a.ts': 'a();\n' }, { 'a.ts': 'b();\n' });
  assert.deepEqual(r.views[0].dead, [{ area: 'p', entry: 'gone.ts' }]);
});

test('removed tests are found in every kind of suite', async () => {
  const removed = async (open: string) => {
    const text = (b: string) => `${open}, () => {\n  test('a', () => {\n    a();\n  });\n${b}});\n`;
    return (await review({ 'a.test.ts': text("\n  test('b', () => {\n    b();\n  });\n") }, { 'a.test.ts': text('') })).views[0].removedTests;
  };
  assert.deepEqual(await removed("test.describe('s'"), ['a.test.ts: s.b']);
  assert.deepEqual(await removed("test.describe.serial('s'"), ['a.test.ts: s.b']);
  assert.deepEqual(await removed('describe(Foo.name'), ['a.test.ts: Foo.name.b']);
});

test('a move to a less serious area is mentioned', async () => {
  const text = fn('x', ...BODY);
  const m = (low: object) => map({ areas: [area('a.go'), { ...area('b.go'), name: 'other', ...low }] });
  const run = (low: object) => review({ '.focus.json': m(low), 'a.go': `package a\n\n${text}\n${fn('y', 'z()')}`, 'b.go': 'package a\n' }, { 'a.go': `package a\n\n${fn('y', 'z()')}`, 'b.go': `package a\n\n${text}` });
  assert.deepEqual(mapNotes(await run({ level: 'medium' })), ['Marked code moved from a.go to b.go, where the map rates it lower: x']);
  assert.deepEqual(mapNotes(await run({})), []);
});

test('entries with wildcards around the test part spell out tests', async () => {
  const level = async (path: string, code: string) => (await review({ '.focus.json': map({ areas: [area(code)] }), [path]: 'a\n' }, { [path]: 'b\n' })).views[0].ratings[0]!.level;
  assert.equal(await level('src/ATest.java', 'src/*Test*.java'), 'critical');
  assert.equal(await level('src/a.test.tsx', 'src/*.test.ts*'), 'critical');
  assert.equal(await level('src/ATest.java', 'src/*.java'), 'skim');
  assert.equal(await level('src/ATest.java', 'src/**'), 'skim');
});
