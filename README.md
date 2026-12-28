# focus

Shows which changes in a merge request to read closely, and which to skim.

Your team keeps a short map of the code that must not break. focus compares the change with it symbol by symbol, and
lists the marked functions, methods and types first, with what to check in each.

- **By symbol, not by file.** TypeScript and JavaScript, C#, Java, Go and Rust. Other files count as a whole.
- **Moves are shown as moves.** `foo` moved from `a.go`, plus a diff of its body, which is empty if nothing changed.
- **A chart of all changes,** sized by changed lines and coloured by level.
- **No AI and no server.** The report is one HTML file that loads nothing.

It says where to look, not what is wrong. It never blocks a merge.

## The map

`.focus.json` in the repository root:

```json
{
  "areas": [
    {
      "name": "billing",
      "check": "No path charges twice",
      "level": "critical",
      "code": ["src/billing/", "!src/billing/labels.ts", "src/api/orders.ts#OrderController.pay"]
    }
  ],
  "safe": ["package-lock.json", "src/generated/"],
  "patterns": [
    { "name": "Raw SQL", "check": "No user input in the text", "match": "\\bquery\\(`", "code": ["src/**"] }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `areas` | Code to read closely. `level` is `critical`, `high` (default) or `medium`. |
| `code` | `path` or `path#Symbol`. `*` stays in a directory, `**` and a trailing `/` go deeper, `!` excludes. A class includes its members. |
| `safe` | The only code that may be skipped. Everything else that isn't marked is skimmed. |
| `patterns` | Regular expressions for added lines, or removed ones with `"on": "removed"`. A match is read closely (default `medium`). |
| `tests` | Globs that replace the built-in ones for test files. Tests are part of an area only if an entry names them, like `src/**/*_test.go`. |

Keep it small. Once most changes are marked, nobody looks closely any more. `focus check` finds entries that match nothing.

### When the change edits the map, or outgrows it

- **The target branch's map applies,** so a change can't loosen its own review. If the change has a new map, the report
  has a switch to rate everything with that one.
- **Marked code stays marked when it moves.** The old and the new place both count.
- **The report says what the map is missing:** marked code that moved out of it, entries that match nothing any more,
  and new files next to marked code.
- **Code that can't be parsed** counts as every symbol the map names in that file.

## Use it

Needs Node 22.18 or newer.

### On your machine

```bash
git clone https://github.com/MKuckert/focus && cd focus
npm ci && npm run build && npm link

focus                        # this branch, with uncommitted and new files
focus --html report.html     # the interactive report
focus --since HEAD~2         # mark what was already there two commits ago
focus check                  # is the map still right?
```

### GitLab

1. Create a project access token with the `api` scope and at least the Reporter role. Save it as the masked CI/CD variable
   `FOCUS_TOKEN`. Don't make it protected, or merge request pipelines won't see it.
2. Copy [`gitlab/template.yml`](gitlab/template.yml) into your project and include it:

   ```yaml
   include:
     - local: .gitlab/focus.yml
   ```

The job clones `FOCUS_REPO` at `FOCUS_REF`. While this repository is private, point `FOCUS_REPO` to a copy your runners
can read. Pin `FOCUS_REF` to a tag or branch you control.

Each merge request gets one comment, updated on every push, with a link to the report in the job's artifacts. Without a
token, the report still exists.

Pipelines that run in a fork get no comment. They read the map from the target project if the runner has access to it.
Otherwise they use the one from where the change started, and the report says so.

### GitHub

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  focus:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: MKuckert/focus@main
```

GitHub offers the report as a zip download. Pull requests from forks get no comment, only the job summary.

## The report

- **Read** ticks are kept in your browser. They survive new pushes until that change itself changes.
- **Only what is new** hides everything that was already there at the last review.
- `j` and `k` step through the changes, `x` marks one as read.

## Limits

- The map is a judgement. Races, performance and risks spread over many small edits have no place on it.
- Blank lines between symbols are not shown, and new line endings only as a note.
- A function that was split or merged shows up as changed plus new, not as moved.
- A move that also changes most of the body shows up as deleted plus new.

## Development

`npm test` builds and tests, `npm run typecheck` checks types.

```text
src/git.ts       reads both sides from git objects
src/lang.ts      finds declarations with tree-sitter, one table per language
src/units.ts     pairs old and new symbols, finds moves, makes the diffs
src/map.ts       reads the map and rates each unit
src/analyze.ts   puts it together, once per map
src/ui/          the report page
```

A new language needs its grammar in `scripts/build.ts` and a table in `src/lang.ts`.

## License

[MIT](LICENSE). Adapted code is listed in [THIRD-PARTY.md](THIRD-PARTY.md).
