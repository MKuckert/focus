#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { analyze, deadEntries } from './analyze.ts';
import { Git } from './git.ts';
import { MAP_FILE, parseMap } from './map.ts';
import { runGitHub } from './github.ts';
import { runGitLab } from './gitlab.ts';
import { toHtml } from './html.ts';
import { toMarkdown } from './markdown.ts';
import { clean, toText } from './text.ts';

const HELP = `focus: which changes to read closely, which to skim

  focus [options]     review this branch, with uncommitted and new files
  focus check         find map entries that match nothing, and errors in ${MAP_FILE}
  focus gitlab        run in a GitLab merge request pipeline
  focus github        run in a GitHub pull request workflow

      --base <rev>    compare with this (default: the default branch)
      --head <rev>    review this commit instead of the working tree
      --since <rev>   mark what was already part of the change at this commit
      --own-map       use ${MAP_FILE} as this branch has it
      --html <file>   write the interactive report
      --markdown      print Markdown
      --json          print everything as JSON
  -h, --help
`;

async function main(argv: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      since: { type: 'string' },
      'own-map': { type: 'boolean' },
      html: { type: 'string' },
      markdown: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (o.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const command = positionals[0];
  if (positionals.length > 1 || (command && !['check', 'gitlab', 'github'].includes(command))) throw new Error(`Unknown command "${positionals.join(' ')}". See focus --help.`);
  const git = new Git(process.cwd());
  const log = (s: string) => console.log(s);
  if (command === 'gitlab') return runGitLab({ git, env: process.env, log, ...(o.html ? { html: o.html } : {}) });
  if (command === 'github') return runGitHub({ git, env: process.env, log, ...(o.html ? { html: o.html } : {}) });

  const head = o.head ? git.commit(o.head) : git.snapshot(o.html);
  if (command === 'check') {
    const text = git.file(head, MAP_FILE);
    if (text === undefined) throw new Error(`There is no ${MAP_FILE}`);
    const map = parseMap(text);
    const dead = await deadEntries(git, head, map);
    for (const e of map.errors) log(clean(e));
    for (const d of dead) log(clean(`"${d.entry}" (${d.area}) matches nothing`));
    if (map.errors.length || dead.length) return 1;
    log(`${MAP_FILE} is fine.`);
    return 0;
  }

  const target = o.base ?? defaultBranch(git);
  const tip = git.commit(target);
  const fork = (rev: string) => {
    const base = git.try(['merge-base', tip, rev]);
    if (!base && git.try(['rev-parse', '--is-shallow-repository']) === 'true') throw new Error(`This clone is too shallow to see where the change left ${target}. Run: git fetch --unshallow`);
    return base ?? tip;
  };
  const report = await analyze({
    git, head, mapFrom: tip,
    base: fork(o.head ? head : 'HEAD'),
    label: o.head ?? git.try(['symbolic-ref', '--short', '-q', 'HEAD']) ?? 'HEAD',
    ...(o.since ? { since: { base: fork(git.commit(o.since)), head: git.commit(o.since) } } : {}),
  });
  const view = (o['own-map'] && report.views[1]) || report.views[0];
  if (o.html) {
    writeFileSync(o.html, toHtml(report));
    if (!o.json && !o.markdown) log(`Report: ${o.html}\n`);
  }
  process.stdout.write(o.json ? JSON.stringify(report) + '\n' : o.markdown ? toMarkdown(report, view) : toText(report, view, !!process.stdout.isTTY && !process.env.NO_COLOR));
  return 0;
}

function defaultBranch(git: Git): string {
  const found = [git.try(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']), 'origin/main', 'origin/master', 'main', 'master'].find((b) => b && git.try(['rev-parse', '--verify', '--quiet', `${b}^{commit}`]));
  if (!found) throw new Error('No default branch found. Use --base.');
  return found;
}

main(process.argv.slice(2)).then(
  // Not process.exit: that can cut off output that is still being written to a pipe.
  (code) => void (process.exitCode = code),
  (err: unknown) => {
    console.error(`focus: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
