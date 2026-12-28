import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSource, type Sym } from '../src/lang.ts';

/** "kind name from-to" for every symbol, members indented. */
async function outline(path: string, source: string): Promise<string[]> {
  const p = await parseSource(path, source);
  const show = (list: Sym[], pad = ''): string[] => list.flatMap((s) => [`${pad}${s.kind} ${s.names.join('|')} ${s.from}-${s.to}`, ...show(s.children, `${pad}  `)]);
  return show(p!.symbols);
}

test('go', async () => {
  assert.deepEqual(
    await outline('a.go', `package a

// Limits.
const (
	A = iota
	B
)

var x, y = 1, 2

// Map is a map.
// Really.
type Map[K any] struct {
	a int
}

func (m *Map[K]) Get() {
	f := func() {}
	f()
}

func run() {} // trailing
func next() {}
`),
    ['const A|B 3-7', 'const x|y 9-9', 'type Map 11-15', 'method Map.Get 17-20', 'function run 22-22', 'function next 23-23'],
  );
});

test('typescript', async () => {
  assert.deepEqual(
    await outline('a.ts', `import x from 'x';

/** Doc. */
export class Invoice<T> {
  rate = 1;

  constructor() {}

  /** Charges. */
  @log()
  async charge(a: number): Promise<void> {
    const inner = () => 1;
  }
  onClick = () => {
    this.charge(1);
  };
}
export const pay = async () => {
  return 1;
}, LIMIT = 3;
export interface I {
  a(): void;
}
namespace N {
  export function q() {}
}
app.get('/', () => {
  function hidden() {}
});
describe('billing', () => {
  it('charges', () => {
    pay();
  });
});
`),
    [
      'class Invoice 3-17', '  method Invoice.constructor 7-7', '  method Invoice.charge 9-13', '  method Invoice.onClick 14-16',
      'function pay|LIMIT 18-20', 'interface I 21-23', 'module N 24-26', '  function N.q 25-25', 'test billing 30-34', '  test billing.charges 31-33',
    ],
  );
  assert.deepEqual(await outline('a.tsx', 'export function App() {\n  return <div>hi</div>;\n}\n'), ['function App 1-3']);
});

test('java', async () => {
  assert.deepEqual(
    await outline('A.java', `package a;

/** Pays. */
@Service
public class Pay {
  private int rate = 1;

  Pay() {}

  // Total.
  @Override
  public int total() {
    return 1;
  }

  enum State {
    OPEN;
    void close() {}
  }

  record Money(int cents) {
    Money {
      check(cents);
    }
  }
}
`),
    ['class Pay 3-26', '  method Pay.Pay 8-8', '  method Pay.total 10-14', '  enum Pay.State 16-19', '    method Pay.State.close 18-18', '  class Pay.Money 21-25', '    method Pay.Money.Money 22-24'],
  );
});

test('c#', async () => {
  assert.deepEqual(
    await outline('A.cs', `using System;
namespace Shop;

/// <summary>Pays.</summary>
[Serializable]
public class Pay
{
    public int Total { get; set; }
    public int Double => Total * 2;

    public Pay() {}

    public static Pay operator +(Pay a, Pay b) => a;

    // Charges.
    void Charge(int x)
    {
        void Inner() {}
    }
}
public record Money(int Cents);
`),
    ['class Pay 4-20', '  property Pay.Double 9-9', '  method Pay.Pay 11-11', '  method Pay.operator + 13-13', '  method Pay.Charge 15-19', 'class Money 21-21'],
  );
  assert.deepEqual(await outline('B.cs', 'namespace A.B\n{\n    interface I\n    {\n        void Run();\n    }\n}\n'), ['interface I 3-6', '  method I.Run 5-5']);
});

test('rust', async () => {
  assert.deepEqual(
    await outline('a.rs', `use x::y;

/// Pays.
#[derive(Debug)]
pub struct Pay<T> {
    a: T,
}

impl<T> Pay<T> {
    /// Charges.
    pub fn charge(&self) {
        fn inner() {}
    }
}

impl fmt::Display for Pay<i32> {
    fn fmt(&self) {}
}

macro_rules! m {
    () => {};
}

#[cfg(test)]
mod tests {
    #[test]
    fn works() {}
}
`),
    ['type Pay 3-7', 'impl Pay 9-14', '  method Pay.charge 10-13', 'impl Pay 16-18', '  method Pay.fmt 17-17', 'macro m 20-22', 'module tests 24-28', '  function tests.works 26-27'],
  );
});

test('declarations on one line become one unit with all names', async () => {
  assert.deepEqual(await outline('a.go', 'package a\nfunc a() {}; func b() {}\n'), ['function a|b 2-2']);
  assert.deepEqual(await outline('a.ts', 'class A { b() {} }\n'), ['class A|A.b 1-1']);
});

test('broken code and unknown languages', async () => {
  assert.ok((await parseSource('a.go', 'package a\nfunc a() {\n  if {\n}\n'))!.broken.length);
  assert.equal(await parseSource('a.md', '# hi'), undefined);
});

test('names come from the declaration itself, not from code inside or lifetimes', async () => {
  const names = async (path: string, text: string) => (await parseSource(path, text))!.symbols.flatMap(function all(s): string[] { return [...s.names, ...s.children.flatMap(all)]; });
  assert.deepEqual(await names('a.go', 'package a\n\nvar cmd = &C{Run: func() {\n\tvar opts int\n\ttype T int\n\tuse(opts)\n}}\n\nvar (\n\ta, b = 1, 2\n\tc = 3\n)\n'), ['cmd', 'a', 'b', 'c']);
  assert.deepEqual(await names('a.rs', "impl<'a> T for &'a mut Foo<'a> {\n    fn x() {}\n}\n"), ['Foo', 'Foo.x']);
});

test('only real suites are named by an expression', async () => {
  const names = async (text: string) => (await parseSource('a.ts', text))!.symbols.flatMap(function all(s): string[] { return [...s.names, ...s.children.flatMap(all)]; });
  assert.deepEqual(await names("context.drawImage(img, 0, 0);\ncontext.fillText('x', 1, 2);\ntest.describe.configure({ mode: 'serial' });\ncontext.run(store, () => {\n  a();\n});\n"), []);
  assert.deepEqual(await names("describe.each([1, 2])('n %i', () => {\n  it('x', () => {});\n});\n\ndescribe.only(Foo.name, () => {\n  it('y', () => {});\n});\n"), ['n %i', 'n %i.x', 'Foo.name', 'Foo.name.y']);
});

test('anonymous default exports and class expressions have names', async () => {
  const names = async (text: string) => (await parseSource('a.ts', text))!.symbols.flatMap(function all(s): string[] { return [`${s.kind} ${s.names.join()}`, ...s.children.flatMap(all)]; });
  assert.deepEqual(await names('export default class {\n  pay() {}\n}\n'), ['class default', 'method default.pay']);
  assert.deepEqual(await names('export default () => {\n  a();\n};\n'), ['function default']);
  assert.deepEqual(await names('export default class Foo {\n  pay() {}\n}\n'), ['class Foo', 'method Foo.pay']);
  assert.deepEqual(await names('const A = class {\n  pay() {}\n};\n'), ['class A', 'method A.pay']);
  assert.deepEqual(await names('export default { a: 1 };\n'), []);
});
