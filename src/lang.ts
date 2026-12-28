import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Language, Parser, type Node } from 'web-tree-sitter';
import type { SymbolKind } from './types.ts';

/** A named declaration. Lines are 1-based and inclusive, and include doc comments and attributes. */
export interface Sym {
  kind: SymbolKind;
  /** Qualified names. Several when one declaration has several, like a Go const block. */
  names: string[];
  from: number;
  to: number;
  children: Sym[];
}

export interface Parsed {
  symbols: Sym[];
  /** Line ranges the grammar didn't understand. */
  broken: [number, number][];
  /** Lines that begin inside a string. Blank ones are content there. `exact`: so is their indentation. */
  strings: { from: number; to: number; exact: boolean }[];
}

interface Lang {
  grammar: string;
  /** Node type to symbol kind. */
  kinds: Record<string, SymbolKind>;
  /** Nodes to look through for declarations. Function bodies are never searched. */
  through: string[];
  /** Symbols of these node types can contain others. */
  containers: string[];
  /** Siblings before a declaration that belong to it. */
  leading: string[];
  names?: (n: Node) => string[] | undefined;
}

const text = (n: Node | null | undefined) => n?.text.replace(/\s+/g, ' ').trim() ?? '';
const named = (n: Node, type: string) => n.namedChildren.filter((c) => c.type === type);
/** `*Map[K]`, `Map<K>` and `&'a mut Map<K>` are all `Map`. */
const bareType = (s: string) => s.replace(/[<[].*$/s, '').replace(/^(?:[*&\s]|'\w+\s|(?:mut|const|dyn)\s)+/, '').trim();

/** The names a variable declaration binds, also by destructuring. */
function bound(n: Node | null): string[] {
  if (!n) return [];
  if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') return [text(n)];
  if (n.type === 'assignment_pattern' || n.type === 'object_assignment_pattern') return bound(n.childForFieldName('left'));
  if (n.type === 'pair_pattern') return bound(n.childForFieldName('value'));
  return n.namedChildren.flatMap(bound);
}

/** `describe`, `describe.only`, `describe.each([...])`, and Playwright's `test.describe`. Not `context.fillText`. */
const SUITE = /^((test|it)\.)?(describe|context|suite)(\.(only|skip|todo|fixme|serial|parallel|concurrent|sequential|shuffle))*(\.(each|for|runIf|skipIf)\b.*)?$/s;
const TS_FUNCTIONS = ['arrow_function', 'function_expression', 'generator_function'];
const testCall = (n: Node): string | undefined => {
  const call = n.type === 'expression_statement' ? n.namedChild(0) : undefined;
  if (call?.type !== 'call_expression') return undefined;
  const callee = call.childForFieldName('function')?.text ?? '';
  if (!SUITE.test(callee) && (!/^(it|test)\b/.test(callee) || /^\w+\.describe\b/.test(callee))) return undefined;
  const title = call.childForFieldName('arguments')?.namedChild(0);
  if (title && /string/.test(title.type)) return text(title).slice(1, -1);
  // A suite can also be named by an expression, like `Foo.name`.
  return title && SUITE.test(callee) && !TS_FUNCTIONS.includes(title.type) ? text(title) : undefined;
};

const typescript: Lang = {
  grammar: 'typescript',
  kinds: {
    function_declaration: 'function',
    generator_function_declaration: 'function',
    function_signature: 'function',
    class_declaration: 'class',
    abstract_class_declaration: 'class',
    interface_declaration: 'interface',
    type_alias_declaration: 'type',
    enum_declaration: 'enum',
    internal_module: 'module',
    module: 'module',
    method_definition: 'method',
    method_signature: 'method',
    abstract_method_signature: 'method',
    public_field_definition: 'method',
    lexical_declaration: 'const',
    variable_declaration: 'const',
    expression_statement: 'test',
    class: 'class',
    function_expression: 'function',
    generator_function: 'function',
    arrow_function: 'function',
  },
  through: ['export_statement', 'ambient_declaration', 'expression_statement', 'class_body', 'statement_block', 'call_expression', 'arguments', 'arrow_function', 'function_expression'],
  containers: ['class_declaration', 'abstract_class_declaration', 'class', 'lexical_declaration', 'variable_declaration', 'internal_module', 'module', 'expression_statement'],
  leading: ['comment', 'decorator'],
  names: (n) => {
    if (n.type === 'class' || TS_FUNCTIONS.includes(n.type)) return n.parent?.type === 'export_statement' ? [text(n.childForFieldName('name')) || 'default'] : undefined;
    if (n.type === 'expression_statement') {
      const title = testCall(n);
      return title === undefined ? undefined : [title];
    }
    // Plain fields belong to their class. Only fields that hold a function stand alone.
    if (n.type === 'public_field_definition' && !TS_FUNCTIONS.includes(n.childForFieldName('value')?.type ?? '')) return undefined;
    // An interface's methods stay part of it.
    if (n.type === 'method_signature' && n.parent?.type !== 'class_body') return undefined;
    if (n.type === 'lexical_declaration' || n.type === 'variable_declaration') return named(n, 'variable_declarator').flatMap((d) => bound(d.childForFieldName('name')));
    return [text(n.childForFieldName('name'))];
  },
};

const LANGS: Record<string, Lang> = {
  ts: typescript,
  tsx: { ...typescript, grammar: 'tsx' },
  go: {
    grammar: 'go',
    kinds: { function_declaration: 'function', method_declaration: 'method', type_declaration: 'type', const_declaration: 'const', var_declaration: 'const' },
    through: [],
    containers: [],
    leading: ['comment'],
    names: (n) => {
      const name = text(n.childForFieldName('name'));
      if (n.type === 'method_declaration') {
        const type = n.childForFieldName('receiver')?.namedChild(0)?.childForFieldName('type');
        return [`${bareType(text(type)) || '?'}.${name}`];
      }
      if (n.type === 'function_declaration') return [name];
      // A block is one unit: a line added to an iota block changes its neighbours.
      return n.namedChildren.flatMap((c) => (c.type === 'var_spec_list' ? c.namedChildren : [c])).flatMap((s) => s.childrenForFieldName('name').map((c) => text(c))).filter((s) => s && s !== ',');
    },
  },
  java: {
    grammar: 'java',
    kinds: {
      class_declaration: 'class',
      record_declaration: 'class',
      interface_declaration: 'interface',
      annotation_type_declaration: 'interface',
      enum_declaration: 'enum',
      method_declaration: 'method',
      constructor_declaration: 'method',
      compact_constructor_declaration: 'method',
      static_initializer: 'method',
    },
    through: ['class_body', 'interface_body', 'enum_body', 'enum_body_declarations', 'annotation_type_body'],
    containers: ['class_declaration', 'record_declaration', 'interface_declaration', 'annotation_type_declaration', 'enum_declaration'],
    leading: ['line_comment', 'block_comment'],
    names: (n) => [n.type === 'static_initializer' ? 'static' : text(n.childForFieldName('name'))],
  },
  cs: {
    grammar: 'c_sharp',
    kinds: {
      class_declaration: 'class',
      struct_declaration: 'class',
      record_declaration: 'class',
      interface_declaration: 'interface',
      enum_declaration: 'enum',
      delegate_declaration: 'type',
      method_declaration: 'method',
      constructor_declaration: 'method',
      destructor_declaration: 'method',
      operator_declaration: 'method',
      conversion_operator_declaration: 'method',
      indexer_declaration: 'property',
      property_declaration: 'property',
      event_declaration: 'property',
    },
    through: ['namespace_declaration', 'file_scoped_namespace_declaration', 'declaration_list', 'preproc_if', 'preproc_else', 'preproc_elif'],
    containers: ['class_declaration', 'struct_declaration', 'record_declaration', 'interface_declaration'],
    leading: ['comment', 'documentation_comment'],
    names: (n) => {
      const name = text(n.childForFieldName('name'));
      switch (n.type) {
        case 'destructor_declaration':
          return [`~${name}`];
        case 'operator_declaration':
          return [`operator ${text(n.childForFieldName('operator'))}`];
        case 'conversion_operator_declaration':
          return [`operator ${text(n.childForFieldName('type'))}`];
        case 'indexer_declaration':
          return ['this[]'];
        case 'property_declaration': {
          // `{ get; set; }` is data and stays part of the class. Only properties with code stand alone.
          const accessors = n.childForFieldName('accessors');
          const code = n.childForFieldName('value')?.type === 'arrow_expression_clause' || accessors?.namedChildren.some((a) => a.childForFieldName('body'));
          return code ? [name] : undefined;
        }
        default:
          return [name];
      }
    },
  },
  rs: {
    grammar: 'rust',
    kinds: {
      function_item: 'function',
      function_signature_item: 'function',
      struct_item: 'type',
      union_item: 'type',
      type_item: 'type',
      enum_item: 'enum',
      trait_item: 'interface',
      impl_item: 'impl',
      mod_item: 'module',
      const_item: 'const',
      static_item: 'const',
      macro_definition: 'macro',
    },
    through: ['declaration_list'],
    containers: ['trait_item', 'impl_item', 'mod_item'],
    leading: ['line_comment', 'block_comment', 'attribute_item'],
    names: (n) => [n.type === 'impl_item' ? bareType(text(n.childForFieldName('type'))) : text(n.childForFieldName('name'))],
  },
};
for (const ext of ['mts', 'cts']) LANGS[ext] = LANGS.ts!;
for (const ext of ['js', 'jsx', 'mjs', 'cjs']) LANGS[ext] = LANGS.tsx!;

const extension = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase();
const langOf = (path: string): Lang | undefined => (Object.hasOwn(LANGS, extension(path)) ? LANGS[extension(path)] : undefined);
export const isSource = (path: string) => langOf(path) !== undefined;

const MAX_SIZE = 1_500_000;
let ready: Promise<void> | undefined;
const grammars = new Map<string, Promise<Language>>();

function load(name: string): Promise<Language> {
  let g = grammars.get(name);
  if (!g) {
    const file = fileURLToPath(new URL(`../grammars/${name}.wasm`, import.meta.url));
    if (!existsSync(file)) throw new Error(`Grammar ${name} is missing. Run: npm run build`);
    g = Language.load(file);
    grammars.set(name, g);
  }
  return g;
}

/** Line of a node's last character. Some comments include their line break. */
const lastLine = (n: Node) => (n.endPosition.column === 0 && n.endPosition.row > n.startPosition.row ? n.endPosition.row : n.endPosition.row + 1);
const firstLine = (n: Node) => n.startPosition.row + 1;

/** Finds the declarations of a source file. undefined: no grammar for it or too large, so the file is one unit. */
export async function parseSource(path: string, source: string): Promise<Parsed | undefined> {
  const lang = langOf(path);
  if (!lang || source.length > MAX_SIZE) return undefined;
  await (ready ??= Parser.init());
  const parser = new Parser();
  parser.setLanguage(await load(lang.grammar));
  const tree = parser.parse(source);
  if (!tree) return undefined;
  try {
    const symbols: Sym[] = [];
    collect(lang, tree.rootNode, '', symbols);
    return { symbols: untangle(symbols), broken: broken(tree.rootNode), strings: strings(tree.rootNode) };
  } finally {
    tree.delete();
    parser.delete();
  }
}

function collect(lang: Lang, parent: Node, prefix: string, out: Sym[]) {
  const children = parent.namedChildren;
  children.forEach((n, i) => {
    // `export` wraps the declaration, so its range is the wrapper's.
    const inner = n.type === 'export_statement' ? (n.childForFieldName('declaration') ?? n.childForFieldName('value') ?? n) : n.type === 'expression_statement' && n.namedChild(0)?.type === 'internal_module' ? n.namedChild(0)! : n;
    const kind = lang.kinds[inner.type];
    const names = kind && lang.names!(inner)?.filter(Boolean);
    if (!kind || !names?.length) {
      if (lang.through.includes(n.type) || n.type === 'ERROR') {
        // A call that isn't a test, like `app.get("/", () => {...})`, stays with the file.
        if (n.type !== 'expression_statement') collect(lang, n, prefix, out);
      }
      return;
    }
    let from = firstLine(n);
    for (let j = i - 1; j >= 0; j--) {
      const c = children[j]!;
      const before = j > 0 ? lastLine(children[j - 1]!) : parent.type === 'class_body' || prefix ? firstLine(parent) : 0;
      if (!lang.leading.includes(c.type) || lastLine(c) < from - 1 || firstLine(c) <= before) break;
      from = firstLine(c);
    }
    const sym: Sym = { kind: kind === 'const' && classConst(inner) ? 'class' : kind === 'const' && isFunctionConst(inner) ? 'function' : kind === 'function' && parent.type === 'declaration_list' && lang.grammar === 'rust' && parent.parent?.type !== 'mod_item' ? 'method' : kind, names: names.map((s) => prefix + s), from, to: lastLine(n), children: [] };
    if (lang.containers.includes(inner.type)) {
      const search = inner.type === 'expression_statement' ? testBody(inner) : kind === 'const' ? classConst(inner) : inner;
      if (search) collect(lang, search, `${sym.names[0]}.`, sym.children);
    }
    out.push(sym);
  });
}

const isFunctionConst = (n: Node) => named(n, 'variable_declarator').some((d) => TS_FUNCTIONS.includes(d.childForFieldName('value')?.type ?? ''));

/** The class in `const A = class {...}`. */
function classConst(n: Node): Node | undefined {
  const all = named(n, 'variable_declarator');
  const value = all[0]?.childForFieldName('value');
  return all.length === 1 && value?.type === 'class' ? value : undefined;
}

/** The body of `describe("...", () => {...})`. An `it` body has no declarations worth naming. */
function testBody(n: Node): Node | undefined {
  const call = n.namedChild(0)!;
  if (!SUITE.test(call.childForFieldName('function')?.text ?? '')) return undefined;
  return call.childForFieldName('arguments')?.namedChildren.at(-1)?.childForFieldName('body') ?? undefined;
}

/** Declarations that share a line become one unit with all names, so every line has exactly one owner. */
function untangle(symbols: Sym[]): Sym[] {
  const out: Sym[] = [];
  const flat = (s: Sym): string[] => [...s.names, ...s.children.flatMap(flat)];
  for (const s of symbols.sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) {
      last.names = [...new Set([...flat(last), ...flat(s)])];
      last.children = [];
      last.to = Math.max(last.to, s.to);
      continue;
    }
    s.children = untangle(s.children);
    // A member on its container's first or last line would leave the container without lines of its own.
    if (s.children.some((c) => c.from === s.from || c.to === s.to)) {
      s.names = [...new Set(flat(s))];
      s.children = [];
    }
    out.push(s);
  }
  return out;
}

const STRINGS = ['template_string', 'string_literal', 'raw_string_literal', 'verbatim_string_literal', 'interpolated_string_expression'];

function strings(root: Node): Parsed['strings'] {
  return root.descendantsOfType(STRINGS).flatMap((n) => {
    if (!n || n.endPosition.row === n.startPosition.row) return [];
    // Java text blocks and C# raw strings drop the indentation all their lines share.
    return [{ from: firstLine(n) + 1, to: n.endPosition.row + 1, exact: !/^\$*"""/.test(n.text) }];
  });
}

function broken(root: Node): [number, number][] {
  const out: [number, number][] = [];
  const visit = (n: Node) => {
    if (n.isError || n.isMissing) out.push([firstLine(n), lastLine(n)]);
    else if (n.hasError) for (const c of n.children) if (c) visit(c);
  };
  visit(root);
  return out;
}
