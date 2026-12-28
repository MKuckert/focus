/** How closely to read a change. Areas set the first three. Everything unmarked is skimmed. Only the map can say "safe". */
export type Level = 'critical' | 'high' | 'medium' | 'skim' | 'safe';
export const LEVELS: Level[] = ['critical', 'high', 'medium', 'skim', 'safe'];
export const isClose = (l: Level) => l === 'critical' || l === 'high' || l === 'medium';

/** Line numbers are 1-based, and 0 on the side the line is absent from. */
export type DiffLine = [op: ' ' | '+' | '-', oldNo: number, newNo: number, text: string];

export type SymbolKind = 'function' | 'method' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'module' | 'impl' | 'property' | 'macro' | 'test';

export interface Move {
  /** reordered: same file and name, other position. */
  how: 'moved' | 'renamed' | 'reordered';
  path: string;
  name: string;
}

/** One thing to review: a symbol, or what is left of a file outside its symbols. */
export interface Unit {
  /** Hash of the content on both sides. Stays the same across pushes and rebases until this change itself changes. */
  id: string;
  /** New path, or the old one if the file was deleted. */
  path: string;
  /** Set if the file has another path on the old side. */
  oldPath?: string;
  kind: SymbolKind | 'file';
  /** Qualified name like "Invoice.charge". Empty for the rest of a file. */
  name: string;
  status: 'added' | 'deleted' | 'changed';
  move?: Move;
  /** Facts without lines, like a mode change. */
  notes: string[];
  added: number;
  removed: number;
  lines: DiffLine[];
  /** Diff lines left out because the unit is huge. */
  omitted: number;
  /** Already part of the change when it was last reviewed. */
  seen?: boolean;
}

export interface PatternHit {
  level: Level;
  name: string;
  check: string;
  line: number;
}

/** What one map says about one unit. */
export interface Rating {
  level: Level;
  /** Indices into the map's areas. */
  areas: number[];
  hits: PatternHit[];
  /** The code owes its level to where it was. The map doesn't cover its new place, or rates it lower. */
  behind?: 'uncovered' | 'lower';
  /** Part of it couldn't be parsed, so it counts as every symbol the map names in this file. */
  unparsed?: boolean;
}

export interface View {
  id: 'base' | 'head';
  areas: { name: string; check: string; level: Level }[];
  /** Parallel to Report.units. */
  ratings: Rating[];
  /** Map entries that match nothing after this change. */
  dead: { area: string; entry: string }[];
  /** New source files next to code of an area, which the map doesn't mention. */
  newFiles: string[];
  /** Tests that are gone. */
  removedTests: string[];
  errors: string[];
  /** There is no map on this side, or the change deletes it. */
  missing: boolean;
  /** The map can't be read at all, so it marks nothing. */
  broken: boolean;
}

export interface Report {
  label: string;
  base: string;
  head: string;
  /** Whether the target branch has a map. */
  hasMap: boolean;
  /** The target branch's current map couldn't be read. This is the one from where the change started. */
  oldMap?: boolean;
  units: Unit[];
  /** The target branch's map, then the change's own if it differs. */
  views: [View] | [View, View];
  since?: { who?: string; sha: string };
  url?: string;
  /** Prefixes for links to a file at each side, ending in a slash. */
  blob?: { base: string; head: string; style: 'github' | 'gitlab' };
}
