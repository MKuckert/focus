import { alternatives, glob, symbolGlob } from './glob.ts';
import { isClose, LEVELS, type DiffLine, type Level, type PatternHit, type Rating } from './types.ts';

export const MAP_FILE = '.focus.json';

/** One entry of a "code" list: a path glob, optionally with `#Symbol`, optionally excluded with `!`. */
export interface Entry {
  text: string;
  exclude: boolean;
  path: (p: string) => boolean;
  symbol?: (name: string) => boolean;
  /** Also selects tests inside source files, like Rust's `mod tests`. */
  inlineTests: boolean;
}

interface Area {
  name: string;
  check: string;
  level: Level;
  code: Entry[];
}

interface Pattern {
  name: string;
  check: string;
  level: Level;
  match: RegExp;
  on: '+' | '-';
  code: Entry[];
}

export interface FocusMap {
  areas: Area[];
  safe: Entry[];
  patterns: Pattern[];
  isTest: (path: string) => boolean;
  errors: string[];
  /** Can't be read at all. */
  broken: boolean;
}

const DEFAULT_TESTS = [
  '**/*_test.go',
  '**/*.{test,spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}',
  '**/__tests__/**',
  '**/{test,tests}/**',
  '**/*{Test,Tests,IT}.java',
  '**/*{Test,Tests}.cs',
  '**/*.Tests/**',
];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parses a map. Problems are collected, and the valid rest still applies, so one typo can't unmark everything. */
export function parseMap(text: string | undefined): FocusMap {
  const errors: string[] = [];
  let raw: unknown = {};
  let broken = false;
  if (text !== undefined) {
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      errors.push(`Not valid JSON: ${(err as Error).message}`);
      broken = true;
    }
  }
  if (!isObject(raw)) {
    errors.push('The map must be an object');
    broken = true;
    raw = {};
  }
  const o = raw as Json;

  const keys = (v: Json, allowed: string[], where: string) => {
    for (const k of Object.keys(v)) if (!allowed.includes(k)) errors.push(`${where}: unknown key "${k}"`);
  };
  const str = (v: Json, key: string, where: string): string | undefined => {
    const s = v[key];
    if (typeof s === 'string' && s.trim()) return s.replace(/\s+/g, ' ').trim();
    errors.push(`${where}: "${key}" must be a text`);
    return undefined;
  };
  const list = (v: unknown, where: string): unknown[] => {
    if (v === undefined) return [];
    if (Array.isArray(v)) return v;
    errors.push(`${where} must be a list`);
    return [];
  };
  const level = (v: Json, where: string, fallback: Level): Level => {
    if (v.level === undefined) return fallback;
    if (LEVELS.some((l) => l === v.level && isClose(l))) return v.level as Level;
    errors.push(`${where}: "level" must be critical, high or medium`);
    return fallback;
  };
  const tests = o.tests === undefined ? DEFAULT_TESTS : list(o.tests, 'tests').filter((t) => typeof t === 'string');
  const testGlobs = tests.flatMap((t) => {
    try {
      return [glob(t)];
    } catch (err) {
      errors.push(`tests: ${(err as Error).message}`);
      return [];
    }
  });
  const isTest = (p: string) => testGlobs.some((g) => g(p));
  /** Whether a glob is about tests: `src/*_test.go`, `tests/`, `*.spec.*`. */
  const namesTests = (g: string) => {
    const p = g.replace(/^\.?\//, '');
    const bare = p.replaceAll('*', '');
    return isTest(p) || isTest(bare) || (p.endsWith('.*') && ['ts', 'tsx', 'js', 'jsx', 'cs', 'java', 'go', 'rs'].some((ext) => isTest(bare + ext)));
  };
  const entries = (v: unknown, where: string, skipTests: boolean): Entry[] =>
    list(v, where).flatMap((e) => {
      if (typeof e !== 'string' || !e.replace(/^!/, '').trim()) {
        errors.push(`${where}: every entry must be a path`);
        return [];
      }
      try {
        const exclude = e.startsWith('!');
        const body = exclude ? e.slice(1) : e;
        const hash = body.indexOf('#');
        const path = hash < 0 ? body : body.slice(0, hash);
        const symbol = hash < 0 ? '' : body.slice(hash + 1);
        if (!path || (hash >= 0 && !symbol)) throw new Error(`"${e}" must look like path or path#Symbol`);
        const match = glob(path);
        // Tests aren't part of an area unless an entry spells them out.
        const all = !skipTests || exclude;
        const tests = all ? [] : alternatives(path).filter(namesTests).map(glob);
        return [{ text: e, exclude, path: (p: string) => match(p) && (all || !isTest(p) || tests.some((t) => t(p))), inlineTests: !skipTests || exclude || !!symbol, ...(symbol ? { symbol: symbolGlob(symbol) } : {}) }];
      } catch (err) {
        errors.push(`${where}: ${(err as Error).message}`);
        return [];
      }
    });

  keys(o, ['$schema', 'areas', 'safe', 'patterns', 'tests'], 'Map');
  const areas: Area[] = [];
  list(o.areas, 'areas').forEach((a, i) => {
    const where = `areas[${i}]`;
    if (!isObject(a)) return void errors.push(`${where} must be an object`);
    keys(a, ['name', 'check', 'level', 'code'], where);
    const code = entries(a.code, `${where}.code`, true);
    if (!code.some((e) => !e.exclude)) errors.push(`${where}: "code" selects nothing`);
    areas.push({ name: str(a, 'name', where) ?? `area ${i + 1}`, check: str(a, 'check', where) ?? '', level: level(a, where, 'high'), code });
  });
  // The map decides what gets read, so a change to it is always read closely.
  areas.push({ name: 'focus map', check: 'No area lost coverage, and nothing is wrongly marked safe', level: 'high', code: entries([MAP_FILE], 'map', false) });

  const patterns: Pattern[] = [];
  list(o.patterns, 'patterns').forEach((p, i) => {
    const where = `patterns[${i}]`;
    if (!isObject(p)) return void errors.push(`${where} must be an object`);
    keys(p, ['name', 'check', 'level', 'match', 'on', 'code'], where);
    if (p.on !== undefined && p.on !== 'added' && p.on !== 'removed') errors.push(`${where}: "on" must be added or removed`);
    const match = str({ match: p.match }, 'match', where);
    if (!match) return;
    try {
      patterns.push({
        name: str(p, 'name', where) ?? `pattern ${i + 1}`,
        check: str(p, 'check', where) ?? '',
        level: level(p, where, 'medium'),
        match: new RegExp(p.match as string),
        on: p.on === 'removed' ? '-' : '+',
        code: p.code === undefined ? entries(['**'], where, false) : entries(p.code, `${where}.code`, false),
      });
    } catch (err) {
      errors.push(`${where}: ${(err as Error).message}`);
    }
  });

  return { areas, safe: entries(o.safe, 'safe', false), patterns, isTest, errors, broken };
}

export interface Side {
  path: string;
  /** Every name the unit goes by. Several for `const (A; B)`. */
  names: string[];
  /** Has code the parser didn't understand, so it may be any symbol. */
  unparsed: boolean;
}

/** Rust keeps unit tests in a `tests` module next to the code. */
export const isInlineTest = (path: string, name: string) => path.endsWith('.rs') && /^tests?(\.|$)/.test(name);

/** Whether the entries, in order, select this one name. undefined: code outside all symbols. */
function selectsName(code: Entry[], s: Side, name: string | undefined, maybe: 'include' | 'exclude'): boolean {
  let hit = false;
  for (const e of code) {
    if (!e.path(s.path)) continue;
    if (!e.inlineTests && name !== undefined && isInlineTest(s.path, name)) continue;
    // Unparsed code may be any symbol, so what a symbol entry does to it depends on which mistake is worse.
    const match = !e.symbol || (s.unparsed ? e.exclude === (maybe === 'exclude') : name !== undefined && e.symbol(name));
    if (match) hit = !e.exclude;
  }
  return hit;
}

const namesOf = (s: Side): (string | undefined)[] => (s.names.length ? s.names : [undefined]);
/** For close reading, one selected name is enough. When in doubt, it is selected. */
const selectsAny = (code: Entry[], s: Side) => namesOf(s).some((n) => selectsName(code, s, n, 'include'));
/** For skipping, every name must be selected. When in doubt, it isn't. */
const selectsAll = (code: Entry[], s: Side) => namesOf(s).every((n) => selectsName(code, s, n, 'exclude'));

/** Rates a unit by its complete diff. Both sides count for areas, so marked code stays marked when it moves. Safe code must be safe on both. */
export function rate(map: FocusMap, diff: DiffLine[], before: Side | undefined, after: Side | undefined): Rating {
  const sides = [before, after].filter((s) => s !== undefined);
  const areas = map.areas.flatMap((a, i) => (sides.some((s) => selectsAny(a.code, s)) ? [i] : []));
  if (!areas.length && sides.every((s) => selectsAll(map.safe, s))) return { level: 'safe', areas, hits: [] };

  const hits: PatternHit[] = [];
  const levels: Level[] = areas.map((i) => map.areas[i]!.level);
  for (const p of map.patterns) {
    if (!sides.some((s) => selectsAny(p.code, s))) continue;
    const line = diff.find((l) => l[0] === p.on && p.match.test(l[3]));
    if (!line) continue;
    hits.push({ level: p.level, name: p.name, check: p.check, line: line[2] || line[1] });
    levels.push(p.level);
  }
  const rating: Rating = { level: LEVELS.find((l) => levels.includes(l)) ?? 'skim', areas, hits };
  if (areas.length && before && after) {
    const best = (list: number[]) => Math.min(...list.map((i) => LEVELS.indexOf(map.areas[i]!.level)));
    const now = areas.filter((i) => selectsAny(map.areas[i]!.code, after));
    if (!now.length) rating.behind = 'uncovered';
    else if (best(now) > best(areas)) rating.behind = 'lower';
  }
  if (areas.length && sides.some((s) => s.unparsed)) rating.unparsed = true;
  return rating;
}
