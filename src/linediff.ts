import type { DiffLine } from './types.ts';

export interface Line {
  no: number;
  text: string;
  /** Begins inside a string, so it says something even if it is blank. */
  inString?: boolean;
  /** Its indentation is content. */
  exact?: boolean;
}

/** Give up on a minimal diff after this many edits, and show a full replacement instead. */
const MAX_EDITS = 1500;

/** Line diff: anchors on lines that are unique on both sides (patience), and Myers in between. */
export function diffLines(a: Line[], b: Line[]): DiffLine[] {
  const out: DiffLine[] = [];
  const same = (x: Line, y: Line) => out.push([' ', x.no, y.no, y.text]);
  const work = (a0: number, a1: number, b0: number, b1: number) => {
    while (a0 < a1 && b0 < b1 && a[a0]!.text === b[b0]!.text) same(a[a0++]!, b[b0++]!);
    let tail = 0;
    while (a1 > a0 && b1 > b0 && a[a1 - 1]!.text === b[b1 - 1]!.text) {
      a1--;
      b1--;
      tail++;
    }
    if (a0 === a1 || b0 === b1) replace(a0, a1, b0, b1);
    else {
      const anchors = unique(a0, a1, b0, b1);
      if (anchors.length) {
        for (const [i, j] of anchors) {
          work(a0, i, b0, j);
          same(a[i]!, b[j]!);
          a0 = i + 1;
          b0 = j + 1;
        }
        work(a0, a1, b0, b1);
      } else myers(a0, a1, b0, b1);
    }
    for (let k = 0; k < tail; k++) same(a[a1 + k]!, b[b1 + k]!);
  };
  const replace = (a0: number, a1: number, b0: number, b1: number) => {
    for (let i = a0; i < a1; i++) out.push(['-', a[i]!.no, 0, a[i]!.text]);
    for (let j = b0; j < b1; j++) out.push(['+', 0, b[j]!.no, b[j]!.text]);
  };

  /** Longest increasing run of lines that occur exactly once on each side. */
  const unique = (a0: number, a1: number, b0: number, b1: number): [number, number][] => {
    const seen = new Map<string, { i: number; j: number; n: number; m: number }>();
    for (let i = a0; i < a1; i++) {
      const e = seen.get(a[i]!.text);
      if (e) e.n++;
      else seen.set(a[i]!.text, { i, j: -1, n: 1, m: 0 });
    }
    for (let j = b0; j < b1; j++) {
      const e = seen.get(b[j]!.text);
      if (e) {
        e.m++;
        e.j = j;
      }
    }
    const pairs = [...seen.values()].filter((e) => e.n === 1 && e.m === 1);
    return increasing(pairs.map((e) => e.j)).map((k) => [pairs[k]!.i, pairs[k]!.j]);
  };

  const myers = (a0: number, a1: number, b0: number, b1: number) => {
    const n = a1 - a0;
    const m = b1 - b0;
    const max = Math.min(n + m, MAX_EDITS);
    const v = new Int32Array(2 * max + 3);
    const at = max + 1;
    const trace: Int32Array[] = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice(at - d - 1, at + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[at + k - 1]! < v[at + k + 1]!) ? v[at + k + 1]! : v[at + k - 1]! + 1;
        while (x < n && x - k < m && a[a0 + x]!.text === b[b0 + x - k]!.text) x++;
        v[at + k] = x;
        if (x < n || x - k < m) continue;
        // Walk back through the recorded steps.
        const ops: DiffLine[] = [];
        let y = x - k;
        for (let e = d; e >= 0; e--) {
          const t = trace[e]!;
          const c = e + 1;
          const kk = x - y;
          const down = kk === -e || (kk !== e && t[c + kk - 1]! < t[c + kk + 1]!);
          const pk = down ? kk + 1 : kk - 1;
          const px = e === 0 ? 0 : t[c + pk]!;
          const py = e === 0 ? 0 : px - pk;
          while (x > px && y > py) {
            x--;
            y--;
            ops.push([' ', a[a0 + x]!.no, b[b0 + y]!.no, b[b0 + y]!.text]);
          }
          if (e === 0) break;
          if (down) ops.push(['+', 0, b[b0 + py]!.no, b[b0 + py]!.text]);
          else ops.push(['-', a[a0 + px]!.no, 0, a[a0 + px]!.text]);
          x = px;
          y = py;
        }
        for (let i = ops.length - 1; i >= 0; i--) out.push(ops[i]!);
        return;
      }
    }
    replace(a0, a1, b0, b1);
  };
  work(0, a.length, 0, b.length);
  return out;
}

/** Indices of a longest increasing subsequence. */
export function increasing(values: number[]): number[] {
  const tails: number[] = [];
  const prev: number[] = [];
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo ? tails[lo - 1]! : -1;
    tails[lo] = i;
  });
  const out: number[] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]!) out.push(i);
  return out.reverse();
}
