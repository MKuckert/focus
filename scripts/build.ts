import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

mkdirSync('grammars', { recursive: true });
mkdirSync('dist', { recursive: true });
for (const [pkg, name] of [
  ['tree-sitter-typescript', 'typescript'],
  ['tree-sitter-typescript', 'tsx'],
  ['tree-sitter-go', 'go'],
  ['tree-sitter-java', 'java'],
  ['tree-sitter-c-sharp', 'c_sharp'],
  ['tree-sitter-rust', 'rust'],
])
  copyFileSync(`node_modules/${pkg}/tree-sitter-${name}.wasm`, `grammars/${name}.wasm`);

await build({ entryPoints: ['src/cli.ts'], outfile: 'dist/cli.js', bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['web-tree-sitter'], logLevel: 'warning' });

// The report page is one file. It may run exactly this script and load nothing.
const page = await build({ entryPoints: ['src/ui/report.ts'], bundle: true, write: false, format: 'iife', target: 'es2022', minify: true, logLevel: 'warning' });
const script = page.outputFiles[0]!.text.trim();
if (script.includes('</script')) throw new Error('The page script would end its own tag');
const hash = createHash('sha256').update(script).digest('base64');
const html = readFileSync('src/ui/report.html', 'utf8')
  .replace('/*CSS*/', () => readFileSync('src/ui/report.css', 'utf8'))
  .replace('SCRIPT_HASH', () => `'sha256-${hash}'`)
  .replace('/*SCRIPT*/', () => script);
writeFileSync('dist/report.html', html);
