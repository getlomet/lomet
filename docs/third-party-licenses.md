<!-- SPDX-License-Identifier: Apache-2.0 -->

# Third-party licenses

Every package in `package-lock.json` (runtime, development and transitive),
and every non-code file in the repository. The package sections are generated
by `npm run licenses:report` (`scripts/license-report.mjs`) from
`package-lock.json`, the installed `package.json` files and the esbuild
metafile; `npm run licenses` fails when they are out of date. The Assets
section is written by hand.

The npm package bundles only the packages marked yes under Bundled; their
notices are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Every
other package is a development tool used to build or test Lomet and is not
in the npm package. Platform packages (installed only on one OS or CPU) link
to their npm page.

## Summary

222 packages: 0 runtime, 222 dev, 1 bundled into `dist/cli.js` (yaml).

| License | Packages |
| --- | --- |
| MIT | 172 |
| Apache-2.0 | 15 |
| MPL-2.0 | 12 |
| ISC | 8 |
| BSD-2-Clause | 6 |
| BSD-3-Clause | 6 |
| BlueOak-1.0.0 | 2 |
| 0BSD | 1 |

## Not plain permissive

Plain permissive here means MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause,
0BSD, BlueOak-1.0.0, CC0-1.0 or Python-2.0 (for an OR expression, one choice
made only of those). Anything else is listed here with the reason it is
acceptable, or a FLAG.

| Package | Version | License | Scope | Pulled in by | Verdict |
| --- | --- | --- | --- | --- | --- |
| lightningcss | 1.33.0 | MPL-2.0 | dev | vite | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 | dev | lightningcss | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |

## Packages

| Name | Version | License | Source | Scope | Bundled |
| --- | --- | --- | --- | --- | --- |
| @babel/helper-string-parser | 7.29.14 | MIT | <https://github.com/babel/babel> | dev | no |
| @babel/helper-validator-identifier | 7.29.7 | MIT | <https://github.com/babel/babel> | dev | no |
| @babel/parser | 7.29.14 | MIT | <https://github.com/babel/babel> | dev | no |
| @babel/types | 7.29.14 | MIT | <https://github.com/babel/babel> | dev | no |
| @bcoe/v8-coverage | 1.0.2 | MIT | <https://github.com/bcoe/v8-coverage> | dev | no |
| @cacheable/memory | 2.2.0 | MIT | <https://github.com/jaredwray/cacheable> | dev | no |
| @cacheable/utils | 2.5.0 | MIT | <https://github.com/jaredwray/cacheable> | dev | no |
| @emnapi/core | 2.0.0-beta.2 | MIT | <https://www.npmjs.com/package/@emnapi/core/v/2.0.0-beta.2> | dev | no |
| @emnapi/runtime | 2.0.0-beta.2 | MIT | <https://www.npmjs.com/package/@emnapi/runtime/v/2.0.0-beta.2> | dev | no |
| @emnapi/wasi-threads | 2.2.0 | MIT | <https://www.npmjs.com/package/@emnapi/wasi-threads/v/2.2.0> | dev | no |
| @esbuild/aix-ppc64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/aix-ppc64/v/0.28.2> | dev | no |
| @esbuild/android-arm | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/android-arm/v/0.28.2> | dev | no |
| @esbuild/android-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/android-arm64/v/0.28.2> | dev | no |
| @esbuild/android-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/android-x64/v/0.28.2> | dev | no |
| @esbuild/darwin-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/darwin-arm64/v/0.28.2> | dev | no |
| @esbuild/darwin-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/darwin-x64/v/0.28.2> | dev | no |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/freebsd-arm64/v/0.28.2> | dev | no |
| @esbuild/freebsd-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/freebsd-x64/v/0.28.2> | dev | no |
| @esbuild/linux-arm | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-arm/v/0.28.2> | dev | no |
| @esbuild/linux-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-arm64/v/0.28.2> | dev | no |
| @esbuild/linux-ia32 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-ia32/v/0.28.2> | dev | no |
| @esbuild/linux-loong64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-loong64/v/0.28.2> | dev | no |
| @esbuild/linux-mips64el | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-mips64el/v/0.28.2> | dev | no |
| @esbuild/linux-ppc64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-ppc64/v/0.28.2> | dev | no |
| @esbuild/linux-riscv64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-riscv64/v/0.28.2> | dev | no |
| @esbuild/linux-s390x | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-s390x/v/0.28.2> | dev | no |
| @esbuild/linux-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/linux-x64/v/0.28.2> | dev | no |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/netbsd-arm64/v/0.28.2> | dev | no |
| @esbuild/netbsd-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/netbsd-x64/v/0.28.2> | dev | no |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/openbsd-arm64/v/0.28.2> | dev | no |
| @esbuild/openbsd-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/openbsd-x64/v/0.28.2> | dev | no |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/openharmony-arm64/v/0.28.2> | dev | no |
| @esbuild/sunos-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/sunos-x64/v/0.28.2> | dev | no |
| @esbuild/win32-arm64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/win32-arm64/v/0.28.2> | dev | no |
| @esbuild/win32-ia32 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/win32-ia32/v/0.28.2> | dev | no |
| @esbuild/win32-x64 | 0.28.2 | MIT | <https://www.npmjs.com/package/@esbuild/win32-x64/v/0.28.2> | dev | no |
| @eslint-community/eslint-utils | 4.10.1 | MIT | <https://github.com/eslint-community/eslint-utils> | dev | no |
| @eslint-community/regexpp | 4.12.3 | MIT | <https://github.com/eslint-community/regexpp> | dev | no |
| @eslint/config-array | 0.23.7 | Apache-2.0 | <https://github.com/eslint/rewrite> | dev | no |
| @eslint/config-helpers | 0.7.0 | Apache-2.0 | <https://github.com/eslint/rewrite> | dev | no |
| @eslint/core | 1.2.1 | Apache-2.0 | <https://github.com/eslint/rewrite> | dev | no |
| @eslint/js | 10.0.1 | MIT | <https://github.com/eslint/eslint> | dev | no |
| @eslint/object-schema | 3.0.5 | Apache-2.0 | <https://github.com/eslint/rewrite> | dev | no |
| @eslint/plugin-kit | 0.7.3 | Apache-2.0 | <https://github.com/eslint/rewrite> | dev | no |
| @humanfs/core | 0.19.2 | Apache-2.0 | <https://github.com/humanwhocodes/humanfs> | dev | no |
| @humanfs/node | 0.16.8 | Apache-2.0 | <https://github.com/humanwhocodes/humanfs> | dev | no |
| @humanfs/types | 0.15.0 | Apache-2.0 | <https://github.com/humanwhocodes/humanfs> | dev | no |
| @humanwhocodes/module-importer | 1.0.1 | Apache-2.0 | <https://github.com/humanwhocodes/module-importer> | dev | no |
| @humanwhocodes/retry | 0.4.3 | Apache-2.0 | <https://github.com/humanwhocodes/retry> | dev | no |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | <https://www.npmjs.com/package/@isaacs/nonrecursive-glob-match/v/1.1.0> | dev | no |
| @jridgewell/resolve-uri | 3.1.3 | MIT | <https://github.com/jridgewell/resolve-uri> | dev | no |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | <https://github.com/jridgewell/sourcemaps> | dev | no |
| @jridgewell/trace-mapping | 0.3.31 | MIT | <https://github.com/jridgewell/sourcemaps> | dev | no |
| @keyv/bigmap | 1.3.1 | MIT | <https://github.com/jaredwray/keyv> | dev | no |
| @keyv/serialize | 1.1.1 | MIT | <https://github.com/jaredwray/keyv> | dev | no |
| @napi-rs/wasm-runtime | 1.2.6 | MIT | <https://www.npmjs.com/package/@napi-rs/wasm-runtime/v/1.2.6> | dev | no |
| @oxc-project/types | 0.156.0 | MIT | <https://github.com/oxc-project/oxc> | dev | no |
| @rolldown/binding-android-arm-eabi | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-android-arm-eabi/v/1.2.19> | dev | no |
| @rolldown/binding-android-arm64 | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-android-arm64/v/1.2.19> | dev | no |
| @rolldown/binding-darwin-arm64 | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-darwin-arm64/v/1.2.19> | dev | no |
| @rolldown/binding-darwin-x64 | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-darwin-x64/v/1.2.19> | dev | no |
| @rolldown/binding-freebsd-x64 | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-freebsd-x64/v/1.2.19> | dev | no |
| @rolldown/binding-linux-arm-gnueabihf | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-arm-gnueabihf/v/1.2.19> | dev | no |
| @rolldown/binding-linux-arm64-gnu | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-arm64-gnu/v/1.2.19> | dev | no |
| @rolldown/binding-linux-arm64-musl | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-arm64-musl/v/1.2.19> | dev | no |
| @rolldown/binding-linux-ppc64-gnu | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-ppc64-gnu/v/1.2.19> | dev | no |
| @rolldown/binding-linux-s390x-gnu | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-s390x-gnu/v/1.2.19> | dev | no |
| @rolldown/binding-linux-x64-gnu | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-x64-gnu/v/1.2.19> | dev | no |
| @rolldown/binding-linux-x64-musl | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-linux-x64-musl/v/1.2.19> | dev | no |
| @rolldown/binding-openharmony-arm64 | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-openharmony-arm64/v/1.2.19> | dev | no |
| @rolldown/binding-wasm32-wasi | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-wasm32-wasi/v/1.2.19> | dev | no |
| @rolldown/binding-win32-arm64-msvc | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-win32-arm64-msvc/v/1.2.19> | dev | no |
| @rolldown/binding-win32-x64-msvc | 1.2.19 | MIT | <https://www.npmjs.com/package/@rolldown/binding-win32-x64-msvc/v/1.2.19> | dev | no |
| @rolldown/pluginutils | 1.1.1 | MIT | <https://github.com/rolldown/plugins> | dev | no |
| @standard-schema/spec | 1.1.0 | MIT | <https://github.com/standard-schema/standard-schema> | dev | no |
| @tybys/wasm-util | 0.10.5 | MIT | <https://www.npmjs.com/package/@tybys/wasm-util/v/0.10.5> | dev | no |
| @types/chai | 5.2.3 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @types/deep-eql | 4.0.2 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @types/esrecurse | 4.3.1 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @types/estree | 1.0.10 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @types/json-schema | 7.0.15 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @types/node | 22.20.7 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> | dev | no |
| @typescript-eslint/eslint-plugin | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/parser | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/project-service | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/scope-manager | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/tsconfig-utils | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/type-utils | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/types | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/typescript-estree | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/utils | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @typescript-eslint/visitor-keys | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| @vitest/coverage-v8 | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/expect | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/mocker | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/pretty-format | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/runner | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/snapshot | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/spy | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| @vitest/utils | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| acorn | 8.19.0 | MIT | <https://github.com/acornjs/acorn> | dev | no |
| acorn-jsx | 5.3.2 | MIT | <https://github.com/acornjs/acorn-jsx> | dev | no |
| ajv | 6.15.0 | MIT | <https://github.com/ajv-validator/ajv> | dev | no |
| ajv | 8.20.0 | MIT | <https://github.com/ajv-validator/ajv> | dev | no |
| assertion-error | 2.0.1 | MIT | <https://github.com/chaijs/assertion-error> | dev | no |
| ast-v8-to-istanbul | 1.0.8 | MIT | <https://github.com/AriPerkkio/ast-v8-to-istanbul> | dev | no |
| balanced-match | 4.0.4 | MIT | <https://github.com/juliangruber/balanced-match> | dev | no |
| brace-expansion | 5.0.13 | MIT | <https://github.com/juliangruber/brace-expansion> | dev | no |
| cacheable | 2.5.0 | MIT | <https://github.com/jaredwray/cacheable> | dev | no |
| chai | 6.3.0 | MIT | <https://github.com/chaijs/chai> | dev | no |
| convert-source-map | 2.0.0 | MIT | <https://github.com/thlorenz/convert-source-map> | dev | no |
| cross-spawn | 7.1.2 | MIT | <https://github.com/moxystudio/node-cross-spawn> | dev | no |
| debug | 4.4.3 | MIT | <https://github.com/debug-js/debug> | dev | no |
| deep-is | 0.1.4 | MIT | <https://github.com/thlorenz/deep-is> | dev | no |
| detect-libc | 2.1.2 | Apache-2.0 | <https://github.com/lovell/detect-libc> | dev | no |
| es-module-lexer | 2.3.2 | MIT | <https://github.com/guybedford/es-module-lexer> | dev | no |
| esbuild | 0.28.2 | MIT | <https://github.com/evanw/esbuild> | dev | no |
| escape-string-regexp | 4.0.0 | MIT | <https://github.com/sindresorhus/escape-string-regexp> | dev | no |
| eslint | 10.16.0 | MIT | <https://github.com/eslint/eslint> | dev | no |
| eslint-scope | 9.1.2 | BSD-2-Clause | <https://github.com/eslint/js> | dev | no |
| eslint-visitor-keys | 3.4.3 | Apache-2.0 | <https://github.com/eslint/eslint-visitor-keys> | dev | no |
| eslint-visitor-keys | 5.0.1 | Apache-2.0 | <https://github.com/eslint/js> | dev | no |
| espree | 11.2.0 | BSD-2-Clause | <https://github.com/eslint/js> | dev | no |
| esquery | 1.7.0 | BSD-3-Clause | <https://github.com/estools/esquery> | dev | no |
| esrecurse | 4.3.0 | BSD-2-Clause | <https://github.com/estools/esrecurse> | dev | no |
| estraverse | 5.3.0 | BSD-2-Clause | <https://github.com/estools/estraverse> | dev | no |
| estree-walker | 3.0.3 | MIT | <https://github.com/Rich-Harris/estree-walker> | dev | no |
| esutils | 2.0.3 | BSD-2-Clause | <https://github.com/estools/esutils> | dev | no |
| expect-type | 1.4.0 | Apache-2.0 | <https://github.com/mmkal/expect-type> | dev | no |
| fast-deep-equal | 3.1.3 | MIT | <https://github.com/epoberezkin/fast-deep-equal> | dev | no |
| fast-json-stable-stringify | 2.1.0 | MIT | <https://github.com/epoberezkin/fast-json-stable-stringify> | dev | no |
| fast-levenshtein | 2.0.6 | MIT | <https://github.com/hiddentao/fast-levenshtein> | dev | no |
| fast-uri | 3.1.9 | BSD-3-Clause | <https://github.com/fastify/fast-uri> | dev | no |
| fdir | 6.5.0 | MIT | <https://github.com/thecodrr/fdir> | dev | no |
| file-entry-cache | 11.1.5 | MIT | <https://github.com/jaredwray/cacheable> | dev | no |
| find-up | 5.0.0 | MIT | <https://github.com/sindresorhus/find-up> | dev | no |
| flat-cache | 6.1.23 | MIT | <https://github.com/jaredwray/cacheable> | dev | no |
| flatted | 3.4.4 | ISC | <https://github.com/WebReflection/flatted> | dev | no |
| fsevents | 2.3.3 | MIT | <https://www.npmjs.com/package/fsevents/v/2.3.3> | dev | no |
| glob-parent | 6.0.2 | ISC | <https://github.com/gulpjs/glob-parent> | dev | no |
| has-flag | 4.0.0 | MIT | <https://github.com/sindresorhus/has-flag> | dev | no |
| hashery | 1.5.1 | MIT | <https://github.com/jaredwray/hashery> | dev | no |
| hookified | 1.15.1 | MIT | <https://github.com/jaredwray/hookified> | dev | no |
| hookified | 2.2.0 | MIT | <https://github.com/jaredwray/hookified> | dev | no |
| html-escaper | 2.0.2 | MIT | <https://github.com/WebReflection/html-escaper> | dev | no |
| ignore | 5.3.2 | MIT | <https://github.com/kaelzhang/node-ignore> | dev | no |
| ignore | 7.0.17 | MIT | <https://github.com/kaelzhang/node-ignore> | dev | no |
| imurmurhash | 0.1.4 | MIT | <https://github.com/jensyt/imurmurhash-js> | dev | no |
| is-extglob | 2.1.1 | MIT | <https://github.com/jonschlinkert/is-extglob> | dev | no |
| is-glob | 4.0.3 | MIT | <https://github.com/micromatch/is-glob> | dev | no |
| isexe | 2.0.0 | ISC | <https://github.com/isaacs/isexe> | dev | no |
| istanbul-lib-coverage | 3.2.2 | BSD-3-Clause | <https://github.com/istanbuljs/istanbuljs> | dev | no |
| istanbul-lib-report | 3.0.1 | BSD-3-Clause | <https://github.com/istanbuljs/istanbuljs> | dev | no |
| istanbul-reports | 3.2.0 | BSD-3-Clause | <https://github.com/istanbuljs/istanbuljs> | dev | no |
| js-tokens | 10.0.0 | MIT | <https://github.com/lydell/js-tokens> | dev | no |
| json-schema-traverse | 0.4.1 | MIT | <https://github.com/epoberezkin/json-schema-traverse> | dev | no |
| json-schema-traverse | 1.0.0 | MIT | <https://github.com/epoberezkin/json-schema-traverse> | dev | no |
| json-stable-stringify-without-jsonify | 1.0.1 | MIT | <https://github.com/samn/json-stable-stringify> | dev | no |
| keyv | 5.6.0 | MIT | <https://github.com/jaredwray/keyv> | dev | no |
| levn | 0.4.1 | MIT | <https://github.com/gkz/levn> | dev | no |
| lightningcss | 1.33.0 | MPL-2.0 | <https://github.com/parcel-bundler/lightningcss> | dev | no |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-android-arm64/v/1.33.0> | dev | no |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-darwin-arm64/v/1.33.0> | dev | no |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-darwin-x64/v/1.33.0> | dev | no |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-freebsd-x64/v/1.33.0> | dev | no |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-linux-arm-gnueabihf/v/1.33.0> | dev | no |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-linux-arm64-gnu/v/1.33.0> | dev | no |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-linux-arm64-musl/v/1.33.0> | dev | no |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-linux-x64-gnu/v/1.33.0> | dev | no |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-linux-x64-musl/v/1.33.0> | dev | no |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-win32-arm64-msvc/v/1.33.0> | dev | no |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 | <https://www.npmjs.com/package/lightningcss-win32-x64-msvc/v/1.33.0> | dev | no |
| locate-path | 6.0.0 | MIT | <https://github.com/sindresorhus/locate-path> | dev | no |
| magic-string | 0.30.21 | MIT | <https://github.com/Rich-Harris/magic-string> | dev | no |
| magicast | 0.5.5 | MIT | <https://github.com/unjs/magicast> | dev | no |
| make-dir | 4.0.0 | MIT | <https://github.com/sindresorhus/make-dir> | dev | no |
| minimatch | 11.0.12 | BlueOak-1.0.0 | <https://github.com/isaacs/minimatch> | dev | no |
| ms | 2.1.3 | MIT | <https://github.com/vercel/ms> | dev | no |
| nanoid | 3.3.20 | MIT | <https://github.com/ai/nanoid> | dev | no |
| natural-compare | 1.4.0 | MIT | <https://github.com/litejs/natural-compare-lite> | dev | no |
| obug | 2.2.1 | MIT | <https://github.com/sxzz/obug> | dev | no |
| optionator | 0.9.4 | MIT | <https://github.com/gkz/optionator> | dev | no |
| p-limit | 3.1.0 | MIT | <https://github.com/sindresorhus/p-limit> | dev | no |
| p-locate | 5.0.0 | MIT | <https://github.com/sindresorhus/p-locate> | dev | no |
| path-exists | 4.0.0 | MIT | <https://github.com/sindresorhus/path-exists> | dev | no |
| path-key | 3.1.1 | MIT | <https://github.com/sindresorhus/path-key> | dev | no |
| pathe | 2.0.3 | MIT | <https://github.com/unjs/pathe> | dev | no |
| picocolors | 1.1.1 | ISC | <https://github.com/alexeyraspopov/picocolors> | dev | no |
| picomatch | 4.0.7 | MIT | <https://github.com/micromatch/picomatch> | dev | no |
| postcss | 8.5.33 | MIT | <https://github.com/postcss/postcss> | dev | no |
| prelude-ls | 1.2.1 | MIT | <https://github.com/gkz/prelude-ls> | dev | no |
| prettier | 3.10.2 | MIT | <https://github.com/prettier/prettier> | dev | no |
| punycode | 2.3.1 | MIT | <https://github.com/mathiasbynens/punycode.js> | dev | no |
| qified | 0.10.1 | MIT | <https://github.com/jaredwray/qified> | dev | no |
| require-from-string | 2.0.2 | MIT | <https://github.com/floatdrop/require-from-string> | dev | no |
| rolldown | 1.2.19 | MIT | <https://github.com/rolldown/rolldown> | dev | no |
| semver | 7.8.6 | ISC | <https://github.com/npm/node-semver> | dev | no |
| shebang-command | 2.0.0 | MIT | <https://github.com/kevva/shebang-command> | dev | no |
| shebang-regex | 3.0.0 | MIT | <https://github.com/sindresorhus/shebang-regex> | dev | no |
| siginfo | 2.0.0 | ISC | <https://github.com/emilbayes/siginfo> | dev | no |
| source-map-js | 1.2.4 | BSD-3-Clause | <https://github.com/7rulnik/source-map-js> | dev | no |
| stackback | 0.0.2 | MIT | <https://github.com/shtylman/node-stackback> | dev | no |
| std-env | 4.3.0 | MIT | <https://github.com/unjs/std-env> | dev | no |
| supports-color | 7.2.0 | MIT | <https://github.com/chalk/supports-color> | dev | no |
| tinybench | 2.9.0 | MIT | <https://github.com/tinylibs/tinybench> | dev | no |
| tinyexec | 1.3.1 | MIT | <https://github.com/tinylibs/tinyexec> | dev | no |
| tinyglobby | 0.2.17 | MIT | <https://github.com/SuperchupuDev/tinyglobby> | dev | no |
| tinyrainbow | 3.2.0 | MIT | <https://github.com/tinylibs/tinyrainbow> | dev | no |
| ts-api-utils | 2.5.0 | MIT | <https://github.com/JoshuaKGoldberg/ts-api-utils> | dev | no |
| tslib | 2.9.1 | 0BSD | <https://www.npmjs.com/package/tslib/v/2.9.1> | dev | no |
| type-check | 0.4.0 | MIT | <https://github.com/gkz/type-check> | dev | no |
| typescript | 6.0.3 | Apache-2.0 | <https://github.com/microsoft/TypeScript> | dev | no |
| typescript-eslint | 8.74.0 | MIT | <https://github.com/typescript-eslint/typescript-eslint> | dev | no |
| undici-types | 6.21.0 | MIT | <https://github.com/nodejs/undici> | dev | no |
| uri-js | 4.4.1 | BSD-2-Clause | <https://github.com/garycourt/uri-js> | dev | no |
| vite | 8.3.8 | MIT | <https://github.com/vitejs/vite> | dev | no |
| vitest | 4.1.12 | MIT | <https://github.com/vitest-dev/vitest> | dev | no |
| which | 2.0.2 | ISC | <https://github.com/isaacs/node-which> | dev | no |
| why-is-node-running | 2.3.0 | MIT | <https://github.com/mafintosh/why-is-node-running> | dev | no |
| word-wrap | 1.2.5 | MIT | <https://github.com/jonschlinkert/word-wrap> | dev | no |
| yaml | 2.9.1 | ISC | <https://github.com/eemeli/yaml> | dev | yes |
| yocto-queue | 0.1.0 | MIT | <https://github.com/sindresorhus/yocto-queue> | dev | no |

## Assets

Written by hand. Every asset, data and configuration file in the
repository, with who made it, its license and where it came from. Anything
of unknown origin is marked FLAG, never guessed. "Own work" means written
for this repository by the Lomet maintainers; it is under the repository
license, Apache-2.0, unless the row says otherwise.

### Brand: all rights reserved

The code is Apache-2.0. The Lomet name, logo, wordmark, favicon, the mascot
Tenu (art and character) and the brand colors are the maintainer's own
brand. They are **all rights reserved and not under the repository license**
(see [LICENSE-BRAND](../LICENSE-BRAND)). Apache-2.0 section 6 grants no
trademark rights either.

| File | What it is | Made by | License | Verdict |
| --- | --- | --- | --- | --- |
| `docs/assets/lomet-lockup.svg` | Lomet logo lockup: Tenu and the wordmark, horizontal, ink | Lomet maintainers (own brand) | Own brand, all rights reserved (not under the repo license); the file carries `SPDX-License-Identifier: LicenseRef-Lomet-Brand` | Brand: all rights reserved, see `LICENSE-BRAND`. The wordmark text is converted to outlines; it was drawn with Fredoka (SIL OFL 1.1), and no font file is embedded |
| `site/assets/lomet-lockup-horizontal-ink.svg` | The same logo lockup in the site header; byte for byte the same file as `docs/assets/lomet-lockup.svg` (a test checks it) | Lomet maintainers (own brand) | Own brand, all rights reserved (not under the repo license); the site footer says so | Brand: all rights reserved, see `LICENSE-BRAND`. Unmodified |
| `site/assets/lomet-32-favicon.svg` | Lomet favicon: pixel Tenu, 32 by 32 | Lomet maintainers (own brand) | Own brand, all rights reserved (not under the repo license); the site footer says so | Brand: all rights reserved, see `LICENSE-BRAND` |
| `src/brand/tenu.ts` | Tenu drawn in terminal characters (half-block and ASCII) for `lomet check` and `lomet init`, and the Tenu colors; shipped inside `dist/cli.js` | Lomet maintainers (own brand) | Own brand, all rights reserved (not under the repo license). The file carries `SPDX-License-Identifier: LicenseRef-Lomet-Brand` and no Apache-2.0 header; esbuild keeps that notice right before the Tenu code in `dist/cli.js`, and `test/e2e/brand.test.ts` fails if Tenu art appears anywhere else in the bundle, or if Tenu art or a brand color appears in any repository file `LICENSE-BRAND` does not name | Brand: all rights reserved, see `LICENSE-BRAND` |
| `docs/samples/check-*-interactive.txt` | The Tenu drawings in the recorded interactive `lomet check` output | Lomet maintainers (own brand) | Own brand, all rights reserved (not under the repo license); the rest of each sample is Apache-2.0 | Brand: all rights reserved, see `LICENSE-BRAND` |
| `site/style.css`, `test/unit/output/text.test.ts`, `test/unit/output/tokens.test.ts`, `test/unit/cli/a11y.test.ts`, `test/e2e/brand.test.ts` | The brand color values in the site style, and the Tenu art and colors the tests compare against | Lomet maintainers (own brand) | Those values are own brand, all rights reserved; the rest of each file is Apache-2.0. Each file's header says `SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand` | Brand: all rights reserved, see `LICENSE-BRAND` |
| `LICENSE-BRAND` | The brand terms: what is all rights reserved, and that forks must remove or replace it | Lomet maintainers | The terms themselves | Ships in the npm package and in `lomet.mcpb` |

### Fonts: SIL Open Font License 1.1

Used only by the site in `site/` (the source of lomet.dev). `site/` is
not in the npm package (`npm pack --dry-run` lists 8 files, none under
`site/`) and not in `lomet.mcpb`. Their notices are also in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Each font file is the original TTF,
unmodified: no subsetting and no conversion to woff2, because the Plex
families have the Reserved Font Name "Plex" and a modified version could not
keep that name. Each family's OFL text ships beside its files, as the OFL
requires. The OFL allows bundling the fonts with a site; it forbids selling
them by themselves.

| File | Font | Copyright | License | Source |
| --- | --- | --- | --- | --- |
| `site/fonts/Fredoka-Variable.ttf`, `site/fonts/fredoka-OFL.txt` | Fredoka (variable), headings | Copyright 2016 The Fredoka Project Authors. No Reserved Font Name | OFL-1.1 | <https://github.com/google/fonts/tree/main/ofl/fredoka> |
| `site/fonts/IBMPlexSans-Variable.ttf`, `site/fonts/ibmplexsans-OFL.txt` | IBM Plex Sans (variable), body text | Copyright 2017 IBM Corp., Reserved Font Name "Plex" | OFL-1.1 | <https://github.com/google/fonts/tree/main/ofl/ibmplexsans>; upstream <https://github.com/IBM/plex> |
| `site/fonts/IBMPlexSansThai-Regular.ttf`, `site/fonts/IBMPlexSansThai-Medium.ttf`, `site/fonts/IBMPlexSansThai-OFL.txt` | IBM Plex Sans Thai, Thai fallback | Copyright 2017 IBM Corp., Reserved Font Name "Plex" | OFL-1.1 | <https://github.com/google/fonts/tree/main/ofl/ibmplexsansthai>; upstream <https://github.com/IBM/plex> |
| `site/fonts/IBMPlexMono-Regular.ttf`, `site/fonts/IBMPlexMono-Medium.ttf`, `site/fonts/ibmplexmono-OFL.txt` | IBM Plex Mono, commands and terminal samples | Copyright 2017 IBM Corp., Reserved Font Name "Plex" | OFL-1.1 | <https://github.com/google/fonts/tree/main/ofl/ibmplexmono>; upstream <https://github.com/IBM/plex> |

### Other non-code files

| File or folder | What it is | Made by | License | Source |
| --- | --- | --- | --- | --- |
| `LICENSE` | Apache License 2.0 text | Apache Software Foundation | The license text may be copied verbatim | <https://www.apache.org/licenses/LICENSE-2.0.txt> |
| `CODE_OF_CONDUCT.md` | Contributor Covenant 2.1, with the contact filled in | Contributor Covenant (Coraline Ada Ehmke and contributors); enforcement ladder inspired by Mozilla | CC BY 4.0; attribution is in the file | <https://www.contributor-covenant.org/version/2/1/code_of_conduct/> |
| `NOTICE`, `THIRD_PARTY_NOTICES.md` | Notices | Own work | Apache-2.0 (the reproduced `yaml` notice is ISC) | This repository |
| `src/output/tokens.json` | Terminal status color and symbol tokens; the Tenu colors are not in it (they are in `src/brand/tenu.ts`) | Own work | Apache-2.0 | This repository |
| `schema/lomet-check.v1.schema.json` | JSON Schema of `lomet check --format json` | Own work | Apache-2.0 | This repository |
| `docs/samples/*.txt` | Recorded `lomet check` output | Own work | Apache-2.0, except the Tenu drawings in `check-*-interactive.txt` (see Brand above) | This repository |
| `test/fixtures/**` | Fixture repositories and synthetic Claude Code transcripts | Own work, written for the tests; nothing copied from real repositories | Apache-2.0 | This repository |
| `eval/claude-code/tasks.json`, `tasks.example.json`, `tasks.schema.json`, `tasks.lock.json` | Eval tasks for the Claude Code recipe and their hash lock | Own work (Lomet maintainers) | Apache-2.0 | This repository |
| `eval/locks/*.json` | Hash locks of eval datasets and harness builds | Own work. They hold file names and sha256 hashes only, no dataset content | Apache-2.0 | This repository |
| LongMemEval (not in the repository) | Dataset read by the eval harness from a local path | Di Wu, Hongwei Wang, Wenhao Yu, Yuwei Zhang, Kai-Wei Chang, Dong Yu | MIT | <https://github.com/xiaowu0162/LongMemEval>; never committed or shipped |
| Thai eval set (not in the repository) | Questions and corpus for the Thai eval, kept outside the repository | Lomet maintainers | Not distributed | Never committed or shipped |
| `site/*.html`, `site/style.css`, and the picker script inside `site/install.html` | The lomet.dev pages: layout, copy and colors are own work, dark colors from `src/output/tokens.json`. The "How it fits together" picture is HTML and CSS with the U+2191 arrow character. No third-party icons, images, scripts or embeds | Own work (Lomet maintainers) | Apache-2.0, except the brand color values in `site/style.css` (see Brand above) | This repository |
| `mcpb/manifest.base.json` | Base of the Claude Desktop extension manifest; `npm run mcpb` adds the fields taken from `package.json` and the tool list, and ships the result in `lomet.mcpb` | Own work | Apache-2.0 | This repository |
| Config files (`.github/**/*.yml`, `.gitattributes`, `.gitignore`, `.prettierignore`, `.prettierrc.json`, `.claude/**`, `lomet.yaml`, `tsconfig.json`, `package.json`, `package-lock.json`) | Project configuration | Own work | Apache-2.0 | This repository |

The only third-party files in the repository are the fonts in `site/fonts`
(above). No images from other sources, icons or third-party data sets are in
the repository. Product names on the site (Claude, Codex, ChatGPT,
Antigravity, Node.js) are plain text, with no logos.
