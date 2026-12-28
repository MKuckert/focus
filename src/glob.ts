/** Globs relative to the repository root: `*` and `?` within a directory, `**` across, `{a,b}`, a trailing `/` for everything below. */
export function glob(pattern: string): (path: string) => boolean {
  const all = alternatives(pattern).map((p) => compile(p, pattern));
  return (path) => all.some((g) => g.test(path));
}

function compile(one: string, pattern: string): RegExp {
  let p = one.replace(/^\.?\//, '');
  if (p.endsWith('/')) p += '**';
  let re = '';
  let braces = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (p.startsWith('**/', i) && (i === 0 || p[i - 1] === '/')) {
      re += '(?:[^/]+/)*';
      i += 2;
    } else if (p.startsWith('**', i)) {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      re += '(?:';
      braces++;
    } else if (c === '}' && braces) {
      re += ')';
      braces--;
    } else if (c === ',' && braces) re += '|';
    else re += c.replace(/[\\^$+.()|[\]{}*?]/g, '\\$&');
  }
  if (braces) throw new Error(`"${pattern}" has an open brace`);
  return new RegExp(`^${re}$`, 's');
}

/** `a.{b,c}` as `a.b` and `a.c`. Past a thousand it stays as it is, so a few braces can't explode. */
export function alternatives(pattern: string): string[] {
  let out = [pattern];
  for (;;) {
    const next = out.flatMap((p) => {
      const m = /\{([^{}]*)\}/.exec(p);
      return m ? m[1]!.split(',').map((x) => p.slice(0, m.index) + x + p.slice(m.index + m[0].length)) : [p];
    });
    if (next.length > 1000) return [pattern];
    if (next.every((p, i) => p === out[i])) return out;
    out = next;
  }
}

/** A symbol pattern also selects everything inside: `Invoice` matches `Invoice.charge`. */
export function symbolGlob(pattern: string): (name: string) => boolean {
  const parts = pattern.split('*').map((s) => s.replace(/[\\^$+.()|[\]{}*?]/g, '\\$&'));
  const re = new RegExp(`^${parts.join('[^]*')}(?:\\.[^]*)?$`);
  return (name) => re.test(name);
}
