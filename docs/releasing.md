<!-- SPDX-License-Identifier: Apache-2.0 -->

# Releasing

How a Lomet release is made, what the release workflow checks, and the
settings it needs on GitHub and npm. The workflow has not run yet; v0.1.0
will be its first run (see [First release](#first-release)). Provenance and
build attestations need a public repository.

## What the workflow does

`.github/workflows/release.yml` runs when a tag like `v1.2.3` is pushed. A
tag of any other form starts nothing. It has three jobs, and each one gets
only the permissions it needs:

1. **verify** (read only). It stops the release unless the tag is
   `v<major>.<minor>.<patch>`, points at a commit that is on `main`, and
   equals `v` plus the `version` in `package.json`. Then it runs
   `npm ci --ignore-scripts`, `npm audit signatures`, `npm run check` and
   `npm run package:check`.
2. **publish** (read, and an OIDC token). It runs in the `npm` environment,
   checks registry signatures again, builds, and runs
   `npm publish --provenance --access public`. With a trusted publisher
   registered on npmjs.com, npm signs in with the job's OIDC token, so no
   npm token is stored. The provenance statement on npm links the package
   to this workflow run and commit.
3. **github-release** (write to the repository's contents, an OIDC token,
   and attestations). After the publish, it builds `lomet.mcpb` on Linux
   from the tagged commit with `npm run mcpb`, writes `lomet.mcpb.sha256`,
   makes a build provenance attestation for `lomet.mcpb`, and creates the
   GitHub release with both files. Do not create the release by hand first:
   the job then fails. If this job fails after the npm publish, do not
   re-run the publish job; npm does not take the same version twice. A
   re-run of the failed job helps only when the cause is outside the
   repository, such as a GitHub outage. For a cause in the tagged code,
   release a new patch version.

GitHub runs the `release.yml` of the tagged commit. Someone who can push a
`v*` tag can tag a commit whose `release.yml` changes or drops the verify
job. These checks guard against mistakes, not against someone who is
allowed to push tags. The settings below are the defense against that: the
tag ruleset, the `npm` environment's reviewers and tag limit, and the
trusted publisher bound to that environment.

CI (`ci.yml`) also runs `npm audit signatures` on every push to `main` and
every pull request. Every action in the workflows is pinned by a full
commit SHA, and `test/unit/workflows.test.ts` checks the pins and the
release jobs.

## What is not done

- **`lomet.mcpb` is not code-signed.** Claude Desktop may say so when you
  install it. The SHA-256 file and the attestation show that the file came
  from this repository's release workflow and has not changed since. They
  do not show who wrote the code, and the attestation is only as safe as
  the GitHub account and the workflow file. Code signing with an Apple or
  Windows certificate costs money and is not set up.
- **The SHA-256 file sits next to the bundle.** Someone who can replace one
  can replace the other. The attestation is kept by GitHub apart from the
  release files, so check it too.
- The `v[0-9]+.[0-9]+.[0-9]+` filter does not match pre-release tags such as
  `v1.0.0-rc.1`; they do not publish.

## Settings to make on GitHub and npm

These settings live on GitHub and npm, not in the repository. A maintainer
sets them before the first release:

- **npm environment.** In the repository settings, add required reviewers
  to the `npm` environment, and limit its deployment to tags matching
  `v*.*.*`. The publish job waits for a reviewer.
- **Tag rules.** Add a tag ruleset for `v*` that lets only maintainers
  create, update or delete those tags.
- **Branch rules for `main`.** Require pull requests and the `ci` checks, so
  a commit on `main` has passed review. The release only takes tags on
  `main`, so this rule is what makes that check worth having.
- **First publish.** npm adds a trusted publisher only to a package that
  exists. For the first version, make a granular npm token that can publish
  only `@getlomet/lomet`, give it the shortest expiry, and store it as the `NPM_TOKEN`
  secret of the `npm` environment.
- **npm trusted publisher, after the first publish.** On npmjs.com, in the
  `@getlomet/lomet` package settings, add a trusted publisher: GitHub Actions, this
  repository, workflow file `release.yml`, environment `npm`. Then delete
  the `NPM_TOKEN` secret, revoke the token, and set publishing access to
  require two-factor authentication and disallow tokens.
- **Private vulnerability reporting.** Once the repository is public, turn
  it on in the repository's security settings. `SECURITY.md` asks people
  to report through it.
- **Public repository.** npm provenance and free build attestations need a
  public repository.

## First release

Do these once, in order, for v0.1.0. `package.json` already says `0.1.0`.

While the repository is private, CI runs on Linux only. The macOS and
Windows checks are done by hand on real machines, before the tag, in steps
3 to 5. CI runs on macOS and Windows only once the repository is public
(step 6).

1. Make the settings above, except the trusted publisher, which needs a
   published package, and the public repository and private vulnerability
   reporting, which come in step 6.
2. On a clean clone of `main`, run `npm ci`, `npm run check`,
   `npm run package:check` and `npm run mcpb`. Then make the candidate
   files for the hand trials: `npm pack` for the package tarball, and
   `git archive` of the same commit for the source.
3. Install the candidate `dist/lomet.mcpb` in Claude Desktop on macOS and
   Windows, follow `docs/install-claude-desktop.md` step by step, and
   confirm:
   - the install dialog accepts the unsigned file, and what it shows. The
     bundle was not checked with Anthropic's `mcpb validate`; it follows
     manifest spec 0.3.
   - which Node.js Claude Desktop ships, and whether `node:sqlite` and FTS5
     work in it. A third-party report (dev.classmethod.jp, 2026-11-09) saw
     Node 24.22.0 and Electron 44.9.3 on macOS.
   - the name and place of the "Use built-in Node.js for MCP" toggle.
     `src/messages.ts` names it in the start-failure message.
   - that the tools answer with that toggle on (the default) and off. With
     it on, Claude Desktop runs the server inside its own host script,
     which rebinds `process.stdin`; `test/e2e/desktop-node-host.test.ts`
     only imitates that host.
   - that a server that cannot start stops quickly with the toggle on. Do
     this only on your own trial machine, in the data folder Claude Desktop
     gives Lomet there (`~/.lomet` unless it sets another `HOME` or
     `LOMET_HOME`). The server reads `config.toml` only when it starts. Add
     a line `[nope]` to its `config.toml`, quit and reopen Claude Desktop,
     ask Claude to use a Lomet tool, and check that Claude Desktop shows the
     server as failed within a few seconds and that its log names
     `config.toml`. Remove the line afterwards, then quit and reopen Claude
     Desktop again.
   - the labels of the tool permission prompt and of the Uninstall button.
   - where Claude Desktop keeps extension logs.
   - which `HOME`, `USERPROFILE` and working folder Claude Desktop gives
     the server.
   - Windows and macOS paths in general.
4. On a macOS and a Windows machine, unpack the source archive and run
   `npm ci --ignore-scripts` and `npm run check` in it. Then install the
   packed tarball with `npm install -g` and run `lomet --version` and
   `lomet doctor`. On Windows, also install Lomet in Claude Code, once with
   Git Bash installed and once without it. Claude Code runs shell-form
   hooks in Git Bash, or in PowerShell when Git Bash is not installed. On
   Windows, `lomet install claude-code` writes the hooks in exec form
   (`command` and `args`, no shell), so both should work. Check that both
   hooks run in a session (`lomet doctor` shows how each hook ran), and fix
   the install if they do not. In Git Bash, also pipe a long `lomet check`
   into `head -n 1`. It must print no stack trace, and `${PIPESTATUS[0]}`
   must be the exit code the check gives without the pipe.
5. Fix `docs/install-claude-desktop.md` and `docs/claude-code-hooks.md`
   with what steps 3 and 4 found. If a fix changes code, make new
   candidate files and repeat the trials it touches.
6. Once the hand trials pass, make the repository public and turn on
   private vulnerability reporting. Restore the macOS and Windows CI runs
   on `push` and `pull_request`, as the comment in
   `.github/workflows/ci.yml` says, and add those jobs to the required
   checks for `main`. Wait until CI is green on Linux, macOS and Windows
   for the commit you will tag.
7. Release as in [Making a release](#making-a-release). The version is
   already set, so its step 1 only turns the `[Unreleased]` heading of
   `CHANGELOG.md` into `[0.1.0]` with the date.
8. Confirm that the manifest's `support` and `documentation` addresses
   resolve, and that
   <https://github.com/getlomet/lomet/releases/latest/download/lomet.mcpb>
   downloads the file.
9. Register the npm trusted publisher and remove the token, as the
   settings above say.
10. Remove "(not published yet)" from the Project section of `CLAUDE.md`,
    the "has not run yet" sentence at the top of this page, and the
    private-repository comments at the top of `release.yml`, `ci.yml` and
    `codeql.yml`. When you remove the `ci.yml` comment, also run macOS and
    Windows on push and pull_request again, as that comment says.

## Making a release

1. On a branch, set `version` in `package.json` and `package-lock.json`
   (`npm version <version> --no-git-tag-version` sets both), move the
   `Unreleased` entries in `CHANGELOG.md` under the new version, and merge
   that through a pull request. The version tests read `package.json`, so
   they need no change.
2. Tag the merge commit on `main` with `v` and the version, and push the
   tag.
3. Approve the `npm` environment when the publish job asks.
4. Check the release: the npm page shows provenance, and the GitHub release
   has `lomet.mcpb` and `lomet.mcpb.sha256`. Check the file as
   [install-claude-desktop.md](install-claude-desktop.md#check-the-file)
   describes.
