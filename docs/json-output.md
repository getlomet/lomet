# JSON output

`lomet check --format json` prints one JSON document to stdout. It conforms to
[`schema/lomet-check.v1.schema.json`](../schema/lomet-check.v1.schema.json)
(JSON Schema draft 2020-12, `$id` `https://lomet.dev/schema/check/v1.json`),
which ships in the npm package. The `$id` names the schema; use the file in
the package, not that address. Every object in the schema sets
`additionalProperties: false`.

JSON output is never colored and never contains Tenu, Lomet's mascot, whatever `--color`,
`NO_COLOR`, `CI` or the terminal say. Tool errors (exit 2) print no JSON; they
go to stderr as text. On GitHub Actions, `#` is written as `\u0023` inside
strings, which parses to the same value.

## Versioning

`schemaVersion` is an integer, `1` for this release ([architecture.md](./architecture.md) D7).

- Adding a new optional field is not a breaking change and keeps the version.
  Consumers should ignore fields they do not know.
- Removing or renaming a field, changing a field's type, or changing what an
  enum value means bumps `schemaVersion`, and the schema gets a new file and
  `$id`.
- New enum values (a new `check` id or `reason`) are additions. A consumer that
  meets an unknown value should treat the result by its `status`.

## Fields

### Top level

| Field           | Type                  | Meaning                                                                                                                                       |
| --------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                   | Version of this document format.                                                                                                              |
| `tool.name`     | `"lomet"`             | Always `lomet`.                                                                                                                               |
| `tool.version`  | string                | The Lomet version that wrote the document, for example `0.1.0`.                                                                               |
| `today`         | string (`YYYY-MM-DD`) | The date used for expiry checks: `--today`, or the current UTC date.                                                                          |
| `root`          | `"."`                 | Every `file` and `path` below is relative to the repository root, so the root itself is always `.`.                                           |
| `truncated`     | boolean               | `true` when discovery stopped at a limit (8 levels deep, 200 instruction files, or 50 000 directory entries) and some files were not checked. |
| `summary`       | object                | Counts for the run, see below.                                                                                                                |
| `files`         | array                 | The instruction files of the run, sorted by `path`.                                                                                           |
| `results`       | array                 | One entry per check per line, sorted by file, line, then check id.                                                                            |

### `summary`

| Field       | Type       | Meaning                                                                                                                   |
| ----------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `facts`     | integer    | Number of results; one line can hold several facts.                                                                       |
| `wrong`     | integer    | Results with status `wrong`.                                                                                              |
| `warn`      | integer    | Results with status `warn`.                                                                                               |
| `pass`      | integer    | Results with status `pass`.                                                                                               |
| `unchecked` | integer    | Results with status `unchecked`.                                                                                          |
| `exitCode`  | `0` or `1` | The process exit code: `1` when anything is `wrong`, or with `--strict` when anything is `warn` or `unchecked`; else `0`. |

### `files[]`

| Field     | Type             | Meaning                                                                                                                                            |
| --------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`    | string           | POSIX path relative to the root.                                                                                                                   |
| `aliasOf` | string, optional | Present when `path` is a symlink to another instruction file. The target is checked once, under its own path; the alias has no results of its own. |

### `results[]`

| Field      | Type             | Meaning                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`    | string           | `node-version`, `go-version`, `package-manager`, `script`, `make-target`, `path`, `conflict`, `expiry`, or `instruction-file` (a file that could not be read).                                                                                                                                |
| `status`   | string           | `wrong` (out of date), `warn` (expires soon), `pass` (current), or `unchecked` (nothing to compare against, or outside what Lomet can verify safely).                                                                                                                                         |
| `file`     | string           | POSIX path of the instruction file, relative to the root.                                                                                                                                                                                                                                     |
| `line`     | integer          | 1-based line of the fact.                                                                                                                                                                                                                                                                     |
| `message`  | string           | The same plain text as the text output line, without the marker, for example `line 12 is out of date: says Node 18, .nvmrc says 20`. Meant for people; match on `check`, `status` and `reason` in code.                                                                                       |
| `reason`   | string, optional | Present on `unchecked` results: a stable code such as `no-node-source`, `workspace-scoped-command`, `path-outside-root` or `annotation-malformed`. The schema lists every code.                                                                                                               |
| `evidence` | object, optional | Where the answer came from. `source` is the file that holds the truth (`.nvmrc`, `package.json`, `go.mod`, or the other instruction file in a conflict); `expected` is what the source says; `actual` is what the instruction file says. `expected` and `actual` appear only when they apply. |
| `related`  | array, optional  | For `conflict`: up to 20 `{ file, line }` locations that state a different value: the first 20 in file and line order.                                                                                                                                                                        |

All repo-derived strings have control characters and terminal escape sequences
removed before they are written.

## Example

The conflict test fixture: `AGENTS.md` says Node 18, `CLAUDE.md` says Node 20,
and the repository has no `.nvmrc`, `.node-version` or `engines.node` to
decide. Output of `lomet check --today 2026-11-20 --format json` (exit 1):

```json
{
  "schemaVersion": 1,
  "tool": {
    "name": "lomet",
    "version": "0.1.0"
  },
  "today": "2026-11-20",
  "root": ".",
  "truncated": false,
  "summary": {
    "facts": 4,
    "wrong": 2,
    "warn": 0,
    "pass": 0,
    "unchecked": 2,
    "exitCode": 1
  },
  "files": [
    {
      "path": "AGENTS.md"
    },
    {
      "path": "CLAUDE.md"
    }
  ],
  "results": [
    {
      "check": "conflict",
      "status": "wrong",
      "file": "AGENTS.md",
      "line": 3,
      "message": "line 3 conflicts with CLAUDE.md line 5: Node 18 vs Node 20",
      "evidence": {
        "source": "CLAUDE.md",
        "expected": "20",
        "actual": "18"
      },
      "related": [
        {
          "file": "CLAUDE.md",
          "line": 5
        }
      ]
    },
    {
      "check": "node-version",
      "status": "unchecked",
      "file": "AGENTS.md",
      "line": 3,
      "message": "line 3 not checked: no Node version set in repo",
      "reason": "no-node-source"
    },
    {
      "check": "conflict",
      "status": "wrong",
      "file": "CLAUDE.md",
      "line": 5,
      "message": "line 5 conflicts with AGENTS.md line 3: Node 20 vs Node 18",
      "evidence": {
        "source": "AGENTS.md",
        "expected": "18",
        "actual": "20"
      },
      "related": [
        {
          "file": "AGENTS.md",
          "line": 3
        }
      ]
    },
    {
      "check": "node-version",
      "status": "unchecked",
      "file": "CLAUDE.md",
      "line": 5,
      "message": "line 5 not checked: no Node version set in repo",
      "reason": "no-node-source"
    }
  ]
}
```
