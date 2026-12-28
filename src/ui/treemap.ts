/**
 * Squarified treemap (Bruls, Huizing & van Wijk, 2000).
 * From Review Map, https://github.com/yuvraj-ships/reviewmap. Copyright (c) 2026 Review Map contributors, MIT License.
 */
export interface Rect<T> {
  x: number;
  y: number;
  w: number;
  h: number;
  data: T;
}

function worst(row: number[], side: number): number {
  const sum = row.reduce((a, b) => a + b, 0);
  return Math.max((side * side * Math.max(...row)) / (sum * sum), (sum * sum) / (side * side * Math.min(...row)));
}

export function squarify<T>(items: { value: number; data: T }[], x: number, y: number, w: number, h: number): Rect<T>[] {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total <= 0 || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const queue = [...items].sort((a, b) => b.value - a.value).map((i) => ({ area: i.value * scale, data: i.data }));
  const out: Rect<T>[] = [];
  while (queue.length) {
    const side = Math.min(w, h);
    const row = [queue.shift()!];
    while (queue.length && worst([...row, queue[0]!].map((r) => r.area), side) <= worst(row.map((r) => r.area), side)) row.push(queue.shift()!);
    const sum = row.reduce((s, r) => s + r.area, 0);
    const across = sum / side;
    let at = w >= h ? y : x;
    const column = w >= h;
    for (const r of row) {
      const along = r.area / across;
      out.push(column ? { x, y: at, w: across, h: along, data: r.data } : { x: at, y, w: along, h: across, data: r.data });
      at += along;
    }
    if (column) {
      x += across;
      w -= across;
    } else {
      y += across;
      h -= across;
    }
  }
  return out;
}
