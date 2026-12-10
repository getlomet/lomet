// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A fake PATH and a fake realpath: a map from a path to what it resolves to.
// A path missing from the map does not resolve.

import { describe, expect, it } from "vitest";
import { err, ok } from "../../../src/core/result.js";
import {
  stableInvocation,
  stableNodePath,
  type PathProbe,
} from "../../../src/install/stable-path.js";

function probe(links: Readonly<Record<string, string>>): PathProbe {
  return {
    realpath: (osPath) => {
      const real = links[osPath];
      return real === undefined ? err("missing") : ok(real);
    },
  };
}

/** Real folders resolve to themselves. */
function folders(...paths: readonly string[]): Record<string, string> {
  return Object.fromEntries(paths.map((folder) => [folder, folder]));
}

const CELLAR_NODE = "/opt/homebrew/Cellar/node/25.2.1/bin/node";

describe("stableNodePath", () => {
  it("prints the Homebrew link on an Apple silicon Mac, not the Cellar path", () => {
    const links = {
      ...folders("/opt/homebrew/bin", "/usr/bin", "/bin"),
      [CELLAR_NODE]: CELLAR_NODE,
      "/opt/homebrew/bin/node": CELLAR_NODE,
    };
    const inputs = {
      env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin" },
      platform: "darwin",
      probe: probe(links),
    };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe("/opt/homebrew/bin/node");
  });

  it("prints /usr/local/bin/node on an Intel Mac", () => {
    const cellar = "/usr/local/Cellar/node/25.2.1/bin/node";
    const links = {
      ...folders("/usr/local/bin", "/usr/bin"),
      [cellar]: cellar,
      "/usr/local/bin/node": cellar,
    };
    const inputs = {
      env: { PATH: "/usr/local/bin:/usr/bin" },
      platform: "darwin",
      probe: probe(links),
    };
    expect(stableNodePath(cellar, inputs)).toBe("/usr/local/bin/node");
  });

  it("keeps /usr/bin/node on Linux, where it is the binary itself", () => {
    const links = { ...folders("/usr/bin"), "/usr/bin/node": "/usr/bin/node" };
    const inputs = { env: { PATH: "/usr/bin" }, platform: "linux", probe: probe(links) };
    expect(stableNodePath("/usr/bin/node", inputs)).toBe("/usr/bin/node");
  });

  it("keeps the nvm path, which is the node on PATH", () => {
    const nvmBin = "/home/me/.nvm/versions/node/v22.16.0/bin";
    const links = { ...folders(nvmBin, "/usr/bin"), [`${nvmBin}/node`]: `${nvmBin}/node` };
    const inputs = { env: { PATH: `${nvmBin}:/usr/bin` }, platform: "linux", probe: probe(links) };
    expect(stableNodePath(`${nvmBin}/node`, inputs)).toBe(`${nvmBin}/node`);
  });

  it("keeps execPath when the node on PATH is another version", () => {
    const other = "/opt/homebrew/Cellar/node/24.0.0/bin/node";
    const links = {
      ...folders("/opt/homebrew/bin"),
      [CELLAR_NODE]: CELLAR_NODE,
      [other]: other,
      "/opt/homebrew/bin/node": other,
    };
    const inputs = { env: { PATH: "/opt/homebrew/bin" }, platform: "darwin", probe: probe(links) };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
  });

  it("takes the first PATH entry that is the running node, not the first node", () => {
    const other = "/usr/bin/node";
    const links = {
      ...folders("/usr/bin", "/opt/homebrew/bin"),
      [CELLAR_NODE]: CELLAR_NODE,
      [other]: other,
      "/opt/homebrew/bin/node": CELLAR_NODE,
    };
    const inputs = {
      env: { PATH: "/usr/bin:/opt/homebrew/bin" },
      platform: "darwin",
      probe: probe(links),
    };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe("/opt/homebrew/bin/node");
  });

  it.each([
    ["no node on PATH", "/usr/bin:/bin"],
    ["an empty PATH", ""],
    ["a PATH entry that does not exist", "/missing/bin"],
  ])("keeps execPath with %s", (_, pathValue) => {
    const links = { ...folders("/usr/bin", "/bin"), [CELLAR_NODE]: CELLAR_NODE };
    const inputs = { env: { PATH: pathValue }, platform: "darwin", probe: probe(links) };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
  });

  it("keeps execPath when PATH is not set", () => {
    const links = { [CELLAR_NODE]: CELLAR_NODE };
    expect(stableNodePath(CELLAR_NODE, { env: {}, platform: "darwin", probe: probe(links) })).toBe(
      CELLAR_NODE,
    );
  });

  it("ignores relative PATH entries", () => {
    const links = { [CELLAR_NODE]: CELLAR_NODE, "bin/node": CELLAR_NODE, bin: "bin" };
    const inputs = { env: { PATH: "bin:.:" }, platform: "darwin", probe: probe(links) };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
  });

  it("skips a PATH folder that is itself a link, such as fnm's per-shell folder", () => {
    const install = "/home/me/.local/share/fnm/node-versions/v22.16.0/installation/bin";
    const shell = "/run/user/1000/fnm_multishells/4242_1765000000/bin";
    const links = {
      [install]: install,
      [shell]: install,
      [`${install}/node`]: `${install}/node`,
      [`${shell}/node`]: `${install}/node`,
    };
    const inputs = { env: { PATH: `${shell}:/usr/bin` }, platform: "linux", probe: probe(links) };
    expect(stableNodePath(`${install}/node`, inputs)).toBe(`${install}/node`);
  });

  describe("with a Homebrew formula that has no link on PATH", () => {
    // A keg-only formula such as node@22 is not linked into bin; its opt
    // folder is a link to the Cellar folder, so the PATH walk skips it.
    it.each([
      ["node@22 on an Apple silicon Mac", "/opt/homebrew", "node@22", "22.16.0"],
      ["node@22 on an Intel Mac", "/usr/local", "node@22", "22.16.0"],
      ["node on an Apple silicon Mac", "/opt/homebrew", "node", "25.2.1"],
      ["node on an Intel Mac", "/usr/local", "node", "25.2.1"],
    ])("prints the opt link for %s", (_, prefix, formula, version) => {
      const cellar = `${prefix}/Cellar/${formula}/${version}/bin/node`;
      const optBin = `${prefix}/opt/${formula}/bin`;
      const links = {
        ...folders("/usr/bin"),
        [optBin]: `${prefix}/Cellar/${formula}/${version}/bin`,
        [`${optBin}/node`]: cellar,
        [cellar]: cellar,
      };
      const inputs = {
        env: { PATH: `${optBin}:/usr/bin` },
        platform: "darwin",
        probe: probe(links),
      };
      expect(stableNodePath(cellar, inputs)).toBe(`${optBin}/node`);
    });

    it("prefers the node on PATH to the opt link", () => {
      const links = {
        ...folders("/opt/homebrew/bin"),
        [CELLAR_NODE]: CELLAR_NODE,
        "/opt/homebrew/bin/node": CELLAR_NODE,
        "/opt/homebrew/opt/node/bin/node": CELLAR_NODE,
      };
      const inputs = {
        env: { PATH: "/opt/homebrew/bin" },
        platform: "darwin",
        probe: probe(links),
      };
      expect(stableNodePath(CELLAR_NODE, inputs)).toBe("/opt/homebrew/bin/node");
    });

    it("keeps execPath when the opt link points at another version", () => {
      const links = {
        [CELLAR_NODE]: CELLAR_NODE,
        "/opt/homebrew/opt/node/bin/node": "/opt/homebrew/Cellar/node/26.0.0/bin/node",
      };
      const inputs = { env: { PATH: "/usr/bin" }, platform: "darwin", probe: probe(links) };
      expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
    });

    it("keeps execPath when the opt link does not resolve", () => {
      const links = { [CELLAR_NODE]: CELLAR_NODE };
      const inputs = { env: { PATH: "/usr/bin" }, platform: "darwin", probe: probe(links) };
      expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
    });

    it("looks for no opt link outside a Cellar", () => {
      const nvmNode = "/home/me/.nvm/versions/node/v22.16.0/bin/node";
      const asked: string[] = [];
      const inputs = {
        env: { PATH: "" },
        platform: "linux",
        probe: {
          realpath: (osPath: string) => {
            asked.push(osPath);
            return ok(osPath);
          },
        },
      };
      expect(stableNodePath(nvmNode, inputs)).toBe(nvmNode);
      expect(asked).toEqual([nvmNode]);
    });
  });

  it("keeps execPath when its own realpath fails", () => {
    const links = { ...folders("/opt/homebrew/bin"), "/opt/homebrew/bin/node": CELLAR_NODE };
    const inputs = { env: { PATH: "/opt/homebrew/bin" }, platform: "darwin", probe: probe(links) };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
  });

  it("keeps execPath when nothing resolves", () => {
    const inputs = {
      env: { PATH: "/opt/homebrew/bin" },
      platform: "darwin",
      probe: { realpath: () => err("missing") },
    };
    expect(stableNodePath(CELLAR_NODE, inputs)).toBe(CELLAR_NODE);
  });

  describe("on Windows", () => {
    const execPath = "C:\\Program Files\\nodejs\\node.exe";

    it("finds node.exe with the ; delimiter and keeps execPath when it is that file", () => {
      const links = {
        "C:\\Windows\\system32": "C:\\Windows\\system32",
        "C:\\Program Files\\nodejs": "C:\\Program Files\\nodejs",
        [execPath]: execPath,
      };
      const inputs = {
        env: { PATH: "C:\\Windows\\system32;C:\\Program Files\\nodejs\\" },
        platform: "win32",
        probe: probe(links),
      };
      expect(stableNodePath(execPath, inputs)).toBe(execPath);
    });

    it("compares paths without regard to letter case", () => {
      const real = "C:\\nodejs\\v22\\node.exe";
      const links = {
        "c:\\tools\\node": "C:\\Tools\\Node",
        "c:\\tools\\node\\node.exe": "c:\\NODEJS\\V22\\NODE.EXE",
        [real]: real,
      };
      const inputs = { env: { PATH: "c:\\tools\\node" }, platform: "win32", probe: probe(links) };
      expect(stableNodePath(real, inputs)).toBe("c:\\tools\\node\\node.exe");
    });

    it("keeps execPath as written when the PATH entry differs only in case", () => {
      const links = {
        "c:\\program files\\nodejs": "C:\\Program Files\\nodejs",
        "c:\\program files\\nodejs\\node.exe": execPath,
        [execPath]: execPath,
      };
      const inputs = {
        env: { PATH: "c:\\program files\\nodejs" },
        platform: "win32",
        probe: probe(links),
      };
      expect(stableNodePath(execPath, inputs)).toBe(execPath);
    });

    it("keeps nvm-windows' link path over the versioned folder on PATH", () => {
      const versioned = "C:\\Users\\you\\AppData\\Local\\nvm\\v22.16.0";
      const links = {
        [versioned]: versioned,
        "C:\\Program Files\\nodejs": versioned,
        [`${versioned}\\node.exe`]: `${versioned}\\node.exe`,
        [execPath]: `${versioned}\\node.exe`,
      };
      const inputs = {
        env: { PATH: `${versioned};C:\\Program Files\\nodejs` },
        platform: "win32",
        probe: probe(links),
      };
      expect(stableNodePath(execPath, inputs)).toBe(execPath);
    });

    it("does not split on : inside a drive letter", () => {
      const links = {
        "C:\\nodejs": "C:\\nodejs",
        "C:\\nodejs\\node.exe": execPath,
        [execPath]: execPath,
      };
      const inputs = { env: { PATH: "C:\\nodejs" }, platform: "win32", probe: probe(links) };
      expect(stableNodePath(execPath, inputs)).toBe("C:\\nodejs\\node.exe");
    });
  });
});

describe("stableInvocation", () => {
  it("swaps the node path and leaves cli.js as Node resolved it", () => {
    const cliPath = "/opt/homebrew/lib/node_modules/lomet/dist/cli.js";
    const links = {
      ...folders("/opt/homebrew/bin"),
      [CELLAR_NODE]: CELLAR_NODE,
      "/opt/homebrew/bin/node": CELLAR_NODE,
    };
    const inputs = { env: { PATH: "/opt/homebrew/bin" }, platform: "darwin", probe: probe(links) };
    expect(stableInvocation({ nodePath: CELLAR_NODE, cliPath }, inputs)).toEqual({
      nodePath: "/opt/homebrew/bin/node",
      cliPath,
    });
  });
});
