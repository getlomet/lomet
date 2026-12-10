# AGENTS.md

Lomet is a local memory for AI coding tools. It keeps cards in two layers, Me
and Project, on the user's machine, and shares them with AI tools through MCP
and hooks. Cards in a secret project stay in that project. The same binary
ships `lomet check`, which finds stale facts in AI instruction files.
TypeScript, strict, ESM, Node.js 22.16 or newer.

## Commands

```sh
npm ci              # install exactly from the lockfile
npm run build       # bundle to dist/cli.js
npm test            # unit and end-to-end tests
npm run test:timing # the wall-time tests (*.timing.test.ts), one file at a time
npm run check       # everything CI runs; a change is done only when this passes
```

## Rules

The full rules are in [CLAUDE.md](CLAUDE.md); they apply to every coding agent
and to people. The design contract is
[docs/architecture.md](docs/architecture.md), and memory work also follows
[docs/memory-design.md](docs/memory-design.md). Coding agents: do not run
`git commit` or `git push`; the person you work for commits, with
`git commit -s`.
