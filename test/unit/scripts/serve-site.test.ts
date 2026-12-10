// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// scripts/serve-site.mjs, the local server for site/: it binds to 127.0.0.1
// only and never serves a file outside the folder it was given. Importing
// the script does not start a server.

import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_PORT,
  HOST,
  SITE_ROOT,
  contentTypeFor,
  parsePort,
  requestSegments,
  startSiteServer,
} from "../../../scripts/serve-site.mjs";

const SECRET = "outside-the-site-secret";

interface Reply {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

// http.request sends the path as given, without normalizing "..", so the
// server sees exactly what an attacker could send.
function request(port: number, requestPath: string, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = http.request({ host: HOST, port, path: requestPath, method }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        resolve({
          status: incoming.statusCode ?? 0,
          contentType: incoming.headers["content-type"] ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

function portOf(server: http.Server): AddressInfo {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server is not listening");
  return address;
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

describe("serve-site on a temporary site", () => {
  let tempDir = "";
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lomet-site-"));
    const siteRoot = path.join(tempDir, "site");
    fs.mkdirSync(path.join(siteRoot, "assets"), { recursive: true });
    fs.writeFileSync(path.join(siteRoot, "index.html"), "<p>home</p>");
    fs.writeFileSync(path.join(siteRoot, "install.html"), "<p>install</p>");
    fs.writeFileSync(path.join(siteRoot, "style.css"), "p{}");
    fs.writeFileSync(path.join(siteRoot, "assets", "logo.svg"), "<svg/>");
    fs.writeFileSync(path.join(siteRoot, ".env"), SECRET);
    fs.writeFileSync(path.join(tempDir, "secret.txt"), SECRET);
    fs.writeFileSync(path.join(tempDir, "site-other.txt"), SECRET);
    try {
      fs.symlinkSync(path.join(tempDir, "secret.txt"), path.join(siteRoot, "link.txt"));
    } catch {
      // Windows without symlink rights: the symlink case below is skipped.
    }
    server = await startSiteServer({ siteRoot, port: 0 });
    port = portOf(server).port;
  });

  afterAll(async () => {
    await close(server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("listens on 127.0.0.1 only", () => {
    expect(portOf(server).address).toBe("127.0.0.1");
  });

  it("serves index.html for the root with an HTML content type", async () => {
    const reply = await request(port, "/");

    expect(reply).toEqual({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<p>home</p>",
    });
  });

  it("serves install.html for /install, the address the guides link to", async () => {
    expect((await request(port, "/install")).body).toBe("<p>install</p>");
  });

  it("does not serve install.html for /install/, where its relative links would break", async () => {
    expect((await request(port, "/install/")).status).toBe(404);
  });

  it("sends the content type of each file kind", async () => {
    expect((await request(port, "/style.css")).contentType).toBe("text/css; charset=utf-8");
    expect((await request(port, "/assets/logo.svg")).contentType).toBe("image/svg+xml");
  });

  it.each([
    "/../secret.txt",
    "/assets/../../secret.txt",
    "/%2e%2e/secret.txt",
    "/%2E%2E/secret.txt",
    "/..%2fsecret.txt",
    "/%2e%2e%2fsecret.txt",
    "/..%5csecret.txt",
    "/..\\secret.txt",
    "/../site-other.txt",
    "/.env",
    "/%2eenv",
    "/index.html%00.txt",
    "/%E0%A4%A",
  ])("refuses %s without reading outside the site", async (requestPath) => {
    const reply = await request(port, requestPath);

    expect(reply.status).toBe(404);
    expect(reply.body).not.toContain(SECRET);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a symbolic link that points outside the site",
    async () => {
      const reply = await request(port, "/link.txt");

      expect(reply.status).toBe(404);
      expect(reply.body).not.toContain(SECRET);
    },
  );

  it("lists no folder", async () => {
    expect((await request(port, "/assets/")).status).toBe(404);
  });

  it("answers 405 to anything but GET and HEAD", async () => {
    expect((await request(port, "/", "POST")).status).toBe(405);
  });

  it("answers HEAD without a body", async () => {
    const reply = await request(port, "/", "HEAD");

    expect([reply.status, reply.body]).toEqual([200, ""]);
  });
});

describe("serve-site on the real site/", () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    server = await startSiteServer({ siteRoot: SITE_ROOT, port: 0 });
    port = portOf(server).port;
  });

  afterAll(async () => {
    await close(server);
  });

  it.each(["/", "/install", "/privacy", "/docs", "/install.html"])(
    "serves %s as HTML",
    async (page) => {
      const reply = await request(port, page);

      expect([reply.status, reply.contentType]).toEqual([200, "text/html; charset=utf-8"]);
    },
  );

  it("does not serve the repository around site/", async () => {
    expect((await request(port, "/../package.json")).status).toBe(404);
  });
});

describe("parsePort", () => {
  it("uses 4173 when PORT is not set", () => {
    expect(parsePort(undefined)).toEqual({ ok: true, port: DEFAULT_PORT });
  });

  it("takes PORT when it is a port number", () => {
    expect(parsePort("8080")).toEqual({ ok: true, port: 8080 });
  });

  it.each(["abc", "-1", "65536", "80 ", "1e3"])("refuses PORT=%s", (value) => {
    expect(parsePort(value)).toEqual({ ok: false });
  });
});

describe("requestSegments", () => {
  it("splits a plain path and drops the query", () => {
    expect(requestSegments("/assets/logo.svg?v=1")).toEqual(["assets", "logo.svg"]);
  });

  it("refuses a long run of dot segments quickly", () => {
    expect(requestSegments(`/${"../".repeat(50_000)}secret.txt`)).toBeUndefined();
  });
});

describe("contentTypeFor", () => {
  it("serves fonts as font/ttf and unknown files as bytes", () => {
    expect([contentTypeFor("a/Plex.TTF"), contentTypeFor("a/file.bin")]).toEqual([
      "font/ttf",
      "application/octet-stream",
    ]);
  });
});
