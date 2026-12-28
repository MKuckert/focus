import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glob, symbolGlob } from '../src/glob.ts';
import { parseMap } from '../src/map.ts';

test('path globs', () => {
  const yes: [string, string][] = [
    ['src/*.go', 'src/a.go'], ['src/**', 'src/a/b.go'], ['src/', 'src/a/b.go'], ['**/a.go', 'a.go'], ['**/a.go', 'x/y/a.go'],
    ['src/**/a.go', 'src/a.go'], ['*.{ts,tsx}', 'a.tsx'], ['/go.mod', 'go.mod'], ['a+b(c).ts', 'a+b(c).ts'], ['a?.go', 'ab.go'], ['**', '.x/y'],
  ];
  const no: [string, string][] = [['src/*.go', 'src/x/a.go'], ['*.go', 'src/a.go'], ['src/', 'src2/a.go'], ['a.go', 'aXgo'], ['a.go', 'x/a.go']];
  for (const [p, f] of yes) assert.ok(glob(p)(f), `${p} should match ${f}`);
  for (const [p, f] of no) assert.ok(!glob(p)(f), `${p} should not match ${f}`);
  assert.throws(() => glob('a.{ts'));
});

test('a symbol pattern includes its members', () => {
  assert.ok(symbolGlob('Invoice')('Invoice'));
  assert.ok(symbolGlob('Invoice')('Invoice.charge'));
  assert.ok(!symbolGlob('Invoice')('InvoiceList'));
  assert.ok(symbolGlob('Invoice.*')('Invoice.charge'));
  assert.ok(!symbolGlob('Invoice.*')('Invoice'));
  assert.ok(symbolGlob('*.charge')('Invoice.charge'));
});

test('map problems are reported, and the valid rest still applies', () => {
  const m = parseMap(JSON.stringify({ areas: [{ name: 'a', check: 'c', level: 'urgent', code: ['x.go', 5, '#y'] }, { nmae: 'b' }], safe: 'x', patterns: [{ name: 'p', match: '(' }], extra: 1 }));
  assert.equal(m.areas[0]!.name, 'a');
  assert.equal(m.areas[0]!.level, 'high');
  assert.equal(m.areas[0]!.code.length, 1);
  for (const part of ['"extra"', '"level"', 'every entry must be a path', 'path#Symbol', '"nmae"', 'safe must be a list', 'patterns[0]']) assert.ok(m.errors.some((e) => e.includes(part)), part);
  assert.match(parseMap('{').errors[0]!, /Not valid JSON/);
  assert.deepEqual(parseMap(undefined).errors, []);
});

test('a byte order mark does not unmark everything', () => {
  const m = parseMap('\uFEFF{"areas":[{"name":"a","check":"c","code":["a.go"]}]}');
  assert.deepEqual([m.errors, m.areas.length], [[], 2]);
});

test('alternatives work like separate globs', () => {
  assert.ok(glob('{**/a.ts,b.ts}')('a.ts'));
  assert.ok(glob('{src/a/,src/b/}')('src/a/x/y.ts'));
  assert.ok(glob('a.{b,{c,d}}')('a.d'));
  assert.ok(!glob('a.{b,c}')('a.d'));
  assert.throws(() => glob('{a,{b,c}'), /"\{a,\{b,c\}" has an open brace/);
  assert.ok(glob('{a,b}'.repeat(20))('ab'.repeat(10)));
});
