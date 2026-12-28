import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines, increasing } from '../src/linediff.ts';

const lines = (s: string) => [...s].map((text, i) => ({ no: i + 1, text }));

/** Applying the diff must give back both sides exactly, in order. */
function check(a: string, b: string) {
  const d = diffLines(lines(a), lines(b));
  assert.equal(d.filter((l) => l[0] !== '+').map((l) => l[3]).join(''), a);
  assert.equal(d.filter((l) => l[0] !== '-').map((l) => l[3]).join(''), b);
  assert.deepEqual(d.filter((l) => l[0] !== '+').map((l) => l[1]), [...a].map((_, i) => i + 1));
  assert.deepEqual(d.filter((l) => l[0] !== '-').map((l) => l[2]), [...b].map((_, i) => i + 1));
  return d.filter((l) => l[0] !== ' ').length;
}

test('random texts survive the round trip', () => {
  let seed = 1;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 3000; i++) {
    const alphabet = 'abcdefghijklmnop'.slice(0, 2 + random(14));
    const text = () => Array.from({ length: random(25) }, () => alphabet[random(alphabet.length)]).join('');
    check(text(), text());
  }
});

test('small edits give small diffs', () => {
  assert.equal(check('abcdef', 'abXdef'), 2);
  assert.equal(check('aabbaabb', 'aabaabb'), 1);
  assert.equal(check('', 'abc'), 3);
  assert.equal(check('abc', 'abc'), 0);
});

test('very different long texts fall back to a full replacement', () => {
  const a = Array.from({ length: 4000 }, (_, i) => ({ no: i + 1, text: i % 2 ? 'x' : 'y' }));
  const b = Array.from({ length: 4000 }, (_, i) => ({ no: i + 1, text: i % 3 ? 'z' : 'w' }));
  assert.equal(diffLines(a, b).length, 8000);
});

test('increasing', () => assert.deepEqual(increasing([3, 1, 2, 5, 4]), [1, 2, 4]));
