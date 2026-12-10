# Third-party notices

`dist/cli.js` in the published `lomet` package bundles the following third-party
software. Its license notice is reproduced below as that license requires. The
later sections cover data and fonts that are not shipped, and Lomet's own brand
assets.

## yaml 2.9.1

- Package: [yaml](https://www.npmjs.com/package/yaml)
- Source: <https://github.com/eemeli/yaml>
- License: ISC

```
Copyright Eemeli Aro <eemeli@gmail.com>

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## LongMemEval (data used by the eval harness, not shipped)

The eval harness in `eval/` (never shipped in the npm package) reads the
LongMemEval-cleaned dataset from a local path the user supplies. The dataset is
never committed, copied or redistributed, and no LongMemEval code or text is
included in this repository or the npm package. The harness only reads the
published JSON shape.

- Work: Di Wu, Hongwei Wang, Wenhao Yu, Yuwei Zhang, Kai-Wei Chang and Dong Yu,
  "LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory"
  (ICLR 2025)
- Source: <https://github.com/xiaowu0162/LongMemEval>
- License: MIT

## Brand assets

The code is Apache-2.0. The logo (`docs/assets/lomet-lockup.svg`, and the same
file in `site/assets/`), favicon (`site/assets/lomet-32-favicon.svg`), Tenu
artwork and the brand colors are Lomet's own brand, all rights reserved and
not under the Apache License (see `LICENSE-BRAND`, which lists where they
are). The package license field says so: `Apache-2.0 AND
LicenseRef-Lomet-Brand`. The npm package ships one of them: the terminal Tenu from
`src/brand/`, inside `dist/cli.js`, right after its all-rights-reserved notice.
In the SVG files, text is converted to outlines, so no font is embedded in
them. The font used to draw them is:

| Font    | Used for       | License     | Copyright                        |
| ------- | -------------- | ----------- | -------------------------------- |
| Fredoka | lomet wordmark | SIL OFL 1.1 | 2016 The Fredoka Project Authors |

## Fonts in `site/fonts` (the lomet.dev site, not shipped in the npm package)

The local site in `site/` uses these fonts. `site/` is not in the npm package
(`npm pack --dry-run` lists only `LICENSE`, `LICENSE-BRAND`, `NOTICE`, `README.md`,
`THIRD_PARTY_NOTICES.md`, `dist/cli.js`, `package.json` and the schema) and not
in `lomet.mcpb`. Each font is the original TTF file, unmodified: not subset,
not converted and not renamed. Each family's SIL Open Font License 1.1 text
ships beside its files in `site/fonts`, as the license requires.

| Files                                                                                  | Font                     | Copyright                                               | Source                                                                                                  |
| -------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Fredoka-Variable.ttf`, `fredoka-OFL.txt`                                              | Fredoka (variable)       | 2016 The Fredoka Project Authors, no Reserved Font Name | <https://github.com/google/fonts/tree/main/ofl/fredoka>                                                 |
| `IBMPlexSans-Variable.ttf`, `ibmplexsans-OFL.txt`                                      | IBM Plex Sans (variable) | 2017 IBM Corp., Reserved Font Name "Plex"               | <https://github.com/google/fonts/tree/main/ofl/ibmplexsans>, upstream <https://github.com/IBM/plex>     |
| `IBMPlexMono-Regular.ttf`, `IBMPlexMono-Medium.ttf`, `ibmplexmono-OFL.txt`             | IBM Plex Mono            | 2017 IBM Corp., Reserved Font Name "Plex"               | <https://github.com/google/fonts/tree/main/ofl/ibmplexmono>, upstream <https://github.com/IBM/plex>     |
| `IBMPlexSansThai-Regular.ttf`, `IBMPlexSansThai-Medium.ttf`, `IBMPlexSansThai-OFL.txt` | IBM Plex Sans Thai       | 2017 IBM Corp., Reserved Font Name "Plex"               | <https://github.com/google/fonts/tree/main/ofl/ibmplexsansthai>, upstream <https://github.com/IBM/plex> |

License of all four: SIL Open Font License 1.1 (OFL-1.1). The OFL allows
bundling these fonts with a site; it forbids selling them by themselves.
