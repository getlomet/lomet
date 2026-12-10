# Lomet license notes

These notes are for applying Apache License 2.0 to the Lomet CLI and npm package. They are not legal advice. Lomet is not an Apache Software Foundation (ASF) project, so ASF-only header and CLA rules do not apply as-is.

First written 20 November 2026; updated 9 December 2026 (Asia/Bangkok).

## Repo files

- `LICENSE` at the repo root is the official Apache License 2.0 text, copied from <https://www.apache.org/licenses/LICENSE-2.0.txt>. SHA-256 of the file written on this date: `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` (11,358 bytes, Unix newlines, leading blank line).
- `NOTICE` at the repo root identifies the work and the copyright holder. Keep it minimal. ASF guidance is that NOTICE should contain only legally required attribution, not documentation or credits, and should describe only what is actually bundled in that distribution. See <https://infra.apache.org/licensing-howto.html>.
- `dist/cli.js` bundles `yaml` (ISC); its notice is in `THIRD_PARTY_NOTICES.md`, which ships in the npm package, so NOTICE has no third-party section. NOTICE also says the Lomet name, logo, Tenu and the brand colors are not under the Apache License, and points to `LICENSE-BRAND`. If a later release vendors or otherwise bundles third-party code, add only the notices that those licenses require. Do not list separately downloaded npm or pip dependencies.

## Source file headers

Use a short header on each original Lomet source file (and on documentation that might be copied apart from `LICENSE`). The Apache License FAQ for people applying the license to their own software gives two options. See <https://www.apache.org/foundation/license-faq.html#Apply>.

**Used in Lomet:** the official short variant, an SPDX identifier and a copyright line. Lomet puts the SPDX line first:

```
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra
```

Adjust the comment syntax to the file type. This is machine-readable, shorter than the full boilerplate, and still names the copyright holder. Code files use it.

Workflow files and some docs carry the SPDX line alone (for example `# SPDX-License-Identifier: Apache-2.0` in `.github/workflows/`). A bare SPDX line states the license but not the copyright holder; `LICENSE` and `NOTICE` name the holder for the whole repository. Give a file the copyright line too if it is likely to be copied apart from the repository.

The full appendix header is also correct, if a file needs a more explicit grant. From the FAQ (https is acceptable in the URL; the ASF now encourages it):

```
Copyright 2026 Chawin Sumitra

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

Do not use the ASF project header ("Licensed to the Apache Software Foundation (ASF) under one or more contributor license agreements") or the three-line ASF SPDX form that refers to that CLA. Those are for ASF projects. The FAQ says the Foundation uses a different source header because of its CLA.

`LICENSE`, `LICENSE-BRAND` and `NOTICE` themselves do not take a source header. Files in `src/brand/` take the brand header instead (see Brand below), never the Apache-2.0 one.

## package.json

`package.json` sets:

```json
"license": "Apache-2.0 AND LicenseRef-Lomet-Brand"
```

npm expects an SPDX expression in the `license` field. `Apache-2.0` covers the code. `LicenseRef-Lomet-Brand` covers the brand assets the package ships (the terminal Tenu inside `dist/cli.js`), which are all rights reserved under `LICENSE-BRAND` (see Brand below). See <https://docs.npmjs.com/cli/v11/configuring-npm/package-json#license> and <https://spdx.github.io/spdx-spec/v2.3/SPDX-license-expressions/>.

## Outside contributors: DCO or CLA

Apache-2.0 section 5 already says that a contribution intentionally submitted for inclusion is under this license unless the contributor states otherwise, or unless a separate license agreement already applies. A Contributor License Agreement (CLA) is therefore not required only to ship an Apache-2.0 project.

Lomet uses the Developer Certificate of Origin (DCO 1.1), not a CLA; see `CONTRIBUTING.md`. Every commit must carry a `Signed-off-by` line. No workflow checks the sign-off yet.

Why the DCO and not a CLA:

- The DCO is a short, per-commit attestation that the contributor has the right to submit the work under the license indicated in the file. Text: <https://developercertificate.org/>.
- The Linux Foundation describes the DCO as lightweight and recommends considering it for open source projects. See <https://www.linuxfoundation.org/licensebestpractices> and <https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-dco.html>.
- A CLA is a signed agreement, often in individual and corporate forms. It can grant broader rights (for example, to relicense later) and may help with corporate or patent due diligence, but it adds process and friction. See <https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-cla.html>. The ASF CLAs may be reused if the ASF name is removed; that is optional and Lomet does not need it. See the same Apache License FAQ.

Revisit a CLA if Lomet later needs relicensing, a commercial dual license, or a formal corporate contributor process.

## Trademarks

Apache-2.0 section 6 does not grant permission to use the licensor's trade names, trademarks, service marks, or product names, except as required for reasonable and customary use in describing the origin of the work and reproducing the content of the NOTICE file.

The Apache-2.0 grant therefore does not give anyone trademark rights in the Lomet name, or in Tenu, or in related logos or product names. Downstream users may use the software under Apache-2.0; they may not treat that license as a brand license. Keep trademark policy (what the name may be used for, and what it may not be used for) in separate brand docs, not in `LICENSE`.

## Dependency and asset audit

The full audit is [third-party-licenses.md](third-party-licenses.md): every
package in `package-lock.json` (runtime, dev and transitive) with its
license, source and whether it is bundled, generated by
`scripts/license-report.mjs`, plus a hand-written list of every non-code
file in the repository. `npm run licenses` fails when the generated part is
out of date, and `scripts/check-licenses.mjs` fails on any license outside
the allowlist. As of 6 December 2026, the only package bundled into
`dist/cli.js` is `yaml` (ISC), whose notice is in `THIRD_PARTY_NOTICES.md`.
The only licenses that are not plain permissive are MPL-2.0 `lightningcss`
packages, dev-only and never shipped.

## Code of conduct text

`CODE_OF_CONDUCT.md` is the Contributor Covenant, version 2.1
(<https://www.contributor-covenant.org/version/2/1/code_of_conduct.html>),
licensed CC BY 4.0. The file keeps the Contributor Covenant attribution
section and states the license. The only change is the contact method under
Enforcement.

## Brand

The code is Apache-2.0. The Lomet name, logo, wordmark, favicon, the mascot
Tenu (art and character) and the brand colors are all rights reserved and
not under Apache-2.0. `LICENSE-BRAND` at the repo root states the terms
(forks remove or replace them; plain-text use of the name to refer to the
project is fine) and ships in the npm package and in `lomet.mcpb`. `NOTICE`
points to it, and the brand files in the repository are listed and flagged
in the Assets section of [third-party-licenses.md](third-party-licenses.md).

The terminal Tenu (art and colors) is in `src/brand/`. Files there carry
`SPDX-License-Identifier: LicenseRef-Lomet-Brand` and an all-rights-reserved
notice instead of the Apache-2.0 header, in a `/*!` comment that esbuild
keeps (`legalComments: "inline"`), so `dist/cli.js` carries the notice right
before the Tenu code. `test/e2e/brand.test.ts` fails if Tenu art appears in
the bundle outside that region, or in any `src/` file outside `src/brand/`.

## Node built-ins used by the memory

Recorded on 26 November 2026, when `src/store/db.ts` first imported `node:sqlite`.

| Component | License | Notes |
|---|---|---|
| SQLite, through `node:sqlite` | Public domain | Compiled into Node.js. Lomet bundles none of it: esbuild leaves `node:sqlite` external, so `dist/cli.js` holds no SQLite code. No NOTICE or `THIRD_PARTY_NOTICES.md` entry. See <https://www.sqlite.org/copyright.html>. |
| ICU data behind `Intl.Segmenter` | Unicode License v3 | Ships with Node.js; nothing bundled by Lomet. Note only. |

## Recheck

Run `npm run licenses:report` after any dependency change, and re-run the
audit before any npm publish.
