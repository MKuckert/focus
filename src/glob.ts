/** Globs relative to the repository root: `*` and `?` within a directory, `**` across, `{a,b}`, a trailing `/` for everything below. */
export function glob(pattern: string): (path: string) => boolean {
  let p = pattern.replace(/^\.?\//, '');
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
  const full = new RegExp(`^${re}$`, 's');
  return (path) => full.test(path);
}

/** A symbol pattern also selects everything inside: `Invoice` matches `Invoice.charge`. */
export function symbolGlob(pattern: string): (name: string) => boolean {
  const parts = pattern.split('*').map((s) => s.replace(/[\\^$+.()|[\]{}*?]/g, '\\$&'));
  const re = new RegExp(`^${parts.join('[^]*')}(?:\\.[^]*)?$`);
  return (name) => re.test(name);
}
