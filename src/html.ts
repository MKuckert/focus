import { readFileSync } from 'node:fs';
import type { Report } from './types.ts';

/** The interactive report as one file that loads nothing. Branch content only ever enters it as JSON data. */
export function toHtml(r: Report, template = readFileSync(new URL('../dist/report.html', import.meta.url), 'utf8')): string {
  const json = JSON.stringify(r).replace(/</g, '\\u003c');
  return template.replace('/*DATA*/', () => json);
}
