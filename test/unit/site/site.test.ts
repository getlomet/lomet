// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The static site in site/: it loads nothing from outside itself, every
// link inside it resolves, every font ships with its license, and the text
// colours pass WCAG AA in the light and the dark scheme.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SITE = path.resolve("site");
const pages = fs
  .readdirSync(SITE)
  .filter((name) => name.endsWith(".html"))
  .sort();
const read = (relative: string): string => fs.readFileSync(path.join(SITE, relative), "utf8");
const css = read("style.css");

// Links a reader clicks may leave the site, but only to these.
const ALLOWED_LINK_PREFIXES = [
  "https://lomet.dev/",
  "https://github.com/getlomet/",
  "https://github.com/iwincws",
  "https://x.com/iwincws",
];
const HAS_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

interface Tag {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
}

function tagsOf(html: string): Tag[] {
  const tags: Tag[] = [];
  for (const match of html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    const attributes = new Map<string, string>();
    for (const attribute of (match[2] ?? "").matchAll(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g)) {
      attributes.set((attribute[1] ?? "").toLowerCase(), attribute[2] ?? "");
    }
    tags.push({ name: (match[1] ?? "").toLowerCase(), attributes });
  }
  return tags;
}

/** Every URL a page names, with the tag and attribute it is in. */
function urlsOf(html: string): { tag: string; attribute: string; url: string }[] {
  return tagsOf(html).flatMap((tag) =>
    ["href", "src", "srcset", "action", "formaction", "poster", "data", "background"].flatMap(
      (attribute) => {
        const url = tag.attributes.get(attribute);
        return url === undefined ? [] : [{ tag: tag.name, attribute, url }];
      },
    ),
  );
}

function idsOf(html: string): string[] {
  return tagsOf(html).flatMap((tag) => {
    const id = tag.attributes.get("id");
    return id === undefined ? [] : [id];
  });
}

function scriptsOf(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*>([^<]*(?:<(?!\/script>)[^<]*)*)<\/script>/g)].map(
    (match) => match[1] ?? "",
  );
}

/** What a reader sees: tags and code samples removed. */
function visibleText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[^<]*(?:<(?!\/script>)[^<]*)*<\/script>/g, " ")
    .replace(/<code>[^<]*<\/code>/g, " ")
    .replace(/<[^>]*>/g, " ");
}

function cssUrls(stylesheet: string): string[] {
  return [...stylesheet.matchAll(/url\(\s*["']?([^"')]*)["']?\s*\)/g)].map(
    (match) => match[1] ?? "",
  );
}

describe("site/ loads nothing from outside", () => {
  it("has the four pages", () => {
    expect(pages).toEqual(["docs.html", "index.html", "install.html", "privacy.html"]);
  });

  it.each(pages)("%s loads every resource from the site itself", (page) => {
    const external = urlsOf(read(page)).filter(
      (entry) => !(entry.tag === "a" && entry.attribute === "href") && HAS_SCHEME.test(entry.url),
    );

    expect(external).toEqual([]);
  });

  it.each(pages)("%s links out only to Lomet's own addresses", (page) => {
    const outside = urlsOf(read(page))
      .filter((entry) => entry.tag === "a" && HAS_SCHEME.test(entry.url))
      .map((entry) => entry.url)
      .filter((url) => !ALLOWED_LINK_PREFIXES.some((prefix) => url.startsWith(prefix)));

    expect(outside).toEqual([]);
  });

  it.each(pages)("%s quotes every attribute, so the checks above see every URL", (page) => {
    expect(read(page)).not.toMatch(/\s(?:href|src|srcset|action|data)\s*=\s*[^"\s]/i);
  });

  it.each(pages)("%s has no frames, embeds, forms that post, or meta refresh", (page) => {
    const html = read(page);

    expect(html).not.toMatch(/<(?:iframe|frame|object|embed|base|portal)\b/i);
    expect(html).not.toMatch(/http-equiv\s*=\s*"refresh"/i);
    expect(html).not.toMatch(/\saction\s*=/i);
  });

  it.each(pages)(
    "%s runs only inline script that opens no connection and stores nothing",
    (page) => {
      const html = read(page);

      expect(html).not.toMatch(/<script\b[^>]*\ssrc\s*=/i);
      for (const script of scriptsOf(html)) {
        expect(script).not.toMatch(
          /fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|import\(|cookie|Storage|\.src\s*=|https?:/,
        );
      }
    },
  );

  it("style.css imports nothing and names no address outside the site", () => {
    expect(css).not.toMatch(/@import/);
    expect(cssUrls(css).filter((url) => HAS_SCHEME.test(url))).toEqual([]);
  });
});

describe("site/ links resolve", () => {
  it.each(pages)("%s has unique ids", (page) => {
    const ids = idsOf(read(page));

    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it.each(pages)("%s points only at files and anchors that exist", (page) => {
    const broken = urlsOf(read(page))
      .map((entry) => entry.url)
      .filter((url) => !HAS_SCHEME.test(url))
      .filter((url) => {
        const [file = "", anchor] = url.split("#", 2);
        const target = file === "" ? page : file;
        if (!fs.existsSync(path.join(SITE, target))) return true;
        return anchor !== undefined && !idsOf(read(target)).includes(anchor);
      });

    expect(broken).toEqual([]);
  });

  it("style.css points only at files that exist", () => {
    const missing = cssUrls(css).filter((url) => !fs.existsSync(path.join(SITE, url)));

    expect(missing).toEqual([]);
  });

  it("the install page has an anchor for every app", () => {
    expect(idsOf(read("install.html"))).toEqual(
      expect.arrayContaining(["claude-desktop", "claude-code", "codex", "antigravity"]),
    );
  });

  it("the download button points at the latest release's lomet.mcpb", () => {
    const download = tagsOf(read("install.html")).find(
      (tag) => tag.name === "a" && tag.attributes.get("class") === "btn primary",
    );

    expect(download?.attributes.get("href")).toBe(
      "https://github.com/getlomet/lomet/releases/latest/download/lomet.mcpb",
    );
  });
});

describe("site/ fonts and brand files", () => {
  // Each family's OFL text, which must ship beside its font files.
  const licenceFor = (font: string): string =>
    font.startsWith("Fredoka")
      ? "fredoka-OFL.txt"
      : font.startsWith("IBMPlexSansThai")
        ? "IBMPlexSansThai-OFL.txt"
        : font.startsWith("IBMPlexMono")
          ? "ibmplexmono-OFL.txt"
          : "ibmplexsans-OFL.txt";

  it.each(cssUrls(css).filter((url) => url.endsWith(".ttf")))(
    "%s ships with its SIL Open Font License",
    (font) => {
      const licence = path.join(SITE, "fonts", licenceFor(path.basename(font)));

      expect(fs.readFileSync(licence, "utf8")).toContain("SIL OPEN FONT LICENSE");
    },
  );

  it.each(fs.readdirSync(path.join(SITE, "fonts")).sort())(
    "fonts/%s is recorded in THIRD_PARTY_NOTICES.md and the license report",
    (file) => {
      const notices = fs.readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
      const report = fs.readFileSync("docs/third-party-licenses.md", "utf8");

      expect([notices.includes(`\`${file}\``), report.includes(`site/fonts/${file}`)]).toEqual([
        true,
        true,
      ]);
    },
  );

  it("ships the logo unchanged from the repository copy", () => {
    expect(read("assets/lomet-lockup-horizontal-ink.svg")).toBe(
      fs.readFileSync("docs/assets/lomet-lockup.svg", "utf8"),
    );
  });
});

describe("site/ text", () => {
  const RULE =
    "Project info stays in the project. Lessons carry over to your other work only when you approve them.";

  it.each(["index.html", "install.html", "privacy.html"])(
    "%s states the rule word for word",
    (page) => {
      expect(read(page)).toContain(RULE);
    },
  );

  it.each(pages)("%s shows the footer and no pre-release strip", (page) => {
    const html = read(page);

    expect(html).not.toContain('class="status"');
    expect(html).toContain('Made by Win (<a href="https://x.com/iwincws">@iwincws</a>).');
    expect(html).toContain("The Lomet name, logo and Tenu are not covered by that license.");
    expect(html).toContain("This site has no cookies, no analytics and no trackers.");
  });

  it.each(pages)("%s declares English and gives every image alt text", (page) => {
    const html = read(page);
    const images = tagsOf(html).filter((tag) => tag.name === "img");

    expect(html).toMatch(/<html lang="en">/);
    expect(images.filter((image) => (image.attributes.get("alt") ?? "") === "")).toEqual([]);
  });

  it.each(pages)("%s uses no em or en dash", (page) => {
    expect(read(page)).not.toMatch(/[–—]|&[mn]dash;/);
  });

  it.each(pages)("%s keeps internal words off the page", (page) => {
    expect(visibleText(read(page))).not.toMatch(/\b(?:scope|facts?|tier|project_id)\b/i);
  });
});

describe("site/ terminal samples", () => {
  // A .term rule may not hide or scroll its text: at 390px wide a sample
  // that clips loses the path, the counts and the review keys.
  const termRules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .map((match) => ({ selector: (match[1] ?? "").trim(), body: match[2] ?? "" }))
    .filter((rule) => rule.selector.includes(".term"));

  it("finds the .term rules in style.css", () => {
    expect(termRules.map((rule) => rule.selector)).toEqual(
      expect.arrayContaining([".term", ".term .l"]),
    );
  });

  it.each(termRules.map((rule) => [rule.selector, rule.body] as const))(
    "%s neither hides nor scrolls overflow",
    (_selector, body) => {
      expect(body).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:hidden|clip|scroll|auto)/);
    },
  );

  it.each(termRules.map((rule) => [rule.selector, rule.body] as const))(
    "%s never sets white-space to a value that does not wrap",
    (_selector, body) => {
      expect(body).not.toMatch(
        /white-space\s*:\s*(?:pre|nowrap)\s*[;}]|white-space\s*:\s*(?:pre|nowrap)\s*$/,
      );
    },
  );

  it("wraps every sample line, indenting wrapped lines 3 cells", () => {
    const lineRule = termRules.find((rule) => rule.selector === ".term .l")?.body ?? "";

    expect(lineRule).toMatch(/white-space\s*:\s*pre-wrap/);
    expect(lineRule).toMatch(/overflow-wrap\s*:\s*(?:anywhere|break-word)/);
    expect(lineRule).toMatch(/padding-left\s*:\s*3ch/);
    expect(lineRule).toMatch(/text-indent\s*:\s*-3ch/);
  });

  it.each(pages)("%s puts every terminal line in a wrapping .l block", (page) => {
    const samples = [...read(page).matchAll(/<pre class="term">([\s\S]*?)<\/pre>/g)].map(
      (match) => match[1] ?? "",
    );
    // What is left once the .l lines are removed must be only whitespace.
    const outside = samples.map((sample) =>
      sample.replace(
        /<span class="l">(?:[^<]|<(?!\/?span class="l"))*?<\/span>(?=\s*(?:<span class="l">|$))/g,
        "",
      ),
    );

    expect(samples.every((sample) => sample.includes('<span class="l">'))).toBe(true);
    expect(outside.map((rest) => rest.trim())).toEqual(samples.map(() => ""));
  });

  it("keeps all five review keys in the home page sample", () => {
    const home = read("index.html");

    for (const key of ["a", "e", "k", "d", "s"]) {
      expect(home).toContain(`<span class="k">[${key}]</span>`);
    }
  });
});

describe("site/ privacy and install wording", () => {
  it("says memory is in one folder, not one file", () => {
    const home = read("index.html");

    expect(home).toContain(
      "Lomet keeps everything on this computer, in one folder (~/.lomet). It has no server and no account.",
    );
    expect(home).not.toContain("in one file");
  });

  it("describes the secret project the same way in the diagram and its text", () => {
    const home = read("index.html");

    expect(home).toContain("No lessons go to Me, and AI elsewhere can't see it.");
    expect(home).not.toMatch(/sends nothing/i);
  });

  it("says on the Docs page where a secret project's cards go and do not go", () => {
    const docs = read("docs.html");

    expect(docs).toContain(
      "A secret project keeps its cards in the project. They never go to Me, and AI in other projects can't see them. An AI that can run commands",
    );
    expect(docs).not.toContain("nothing leaves");
  });

  it("tells a reader whose Node cannot parse Lomet what a SyntaxError means", () => {
    expect(read("docs.html")).toContain(
      "<b>You see a SyntaxError, or Lomet says Node.js is too old.</b> Both mean your Node.js is too old. Install Node.js 22.16 or newer",
    );
  });

  it("names the computers a guide runs on, and does not say not made for", () => {
    const install = read("install.html");
    const script = scriptsOf(install).join("\n");

    expect(script).toContain('" runs on "');
    expect(script).toContain('" and "');
    expect(script).not.toContain("not made for");
    expect(install).toContain("For Claude Desktop on Mac and Windows.");
  });
});

describe("site/ colour contrast", () => {
  function variables(block: string): Map<string, string> {
    return new Map(
      [...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((match) => [
        match[1] ?? "",
        (match[2] ?? "").toLowerCase(),
      ]),
    );
  }
  const lightBlock = /:root \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const darkBlock = /prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const light = variables(lightBlock);
  const dark = new Map([...light, ...variables(darkBlock)]);

  function luminance(hex: string): number {
    const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
    const [red = 0, green = 0, blue = 0] = channels.map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }
  function contrast(foreground: string, background: string): number {
    const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
  }

  // Text colour on the background it is used on, from style.css.
  const pairs: readonly [string, string][] = [
    ["fg", "bg"],
    ["fg", "surface"],
    ["fg", "surface-2"],
    ["dim", "bg"],
    ["dim", "surface"],
    ["dim", "surface-2"],
    ["dim", "warn-bg"],
    ["brand-text", "bg"],
    ["brand-text", "surface"],
    ["on-brand", "brand"],
    ["ok", "surface"],
    ["ok", "ok-bg"],
    ["warn", "surface"],
    ["warn", "warn-bg"],
    ["err", "err-bg"],
    ["strip-fg", "strip-bg"],
    ["term-fg", "term-bg"],
    ["t-ok", "term-bg"],
    ["t-warn", "term-bg"],
    ["t-dim", "term-bg"],
  ];

  it("finds both colour schemes in style.css", () => {
    expect([light.size > 20, variables(darkBlock).size > 10]).toEqual([true, true]);
  });

  it.each(pairs)("--%s on --%s passes AA in light and dark", (foreground, background) => {
    const ratios = [light, dark].map((scheme) =>
      contrast(scheme.get(foreground) ?? "", scheme.get(background) ?? ""),
    );

    expect(ratios.every((ratio) => ratio >= 4.5)).toBe(true);
  });
});
