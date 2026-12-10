// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Serves site/ (the lomet.dev pages) on this computer only, for review.
// Nothing is deployed. Binds to 127.0.0.1, never to every interface; the
// port is PORT, or 4173. Serves files under site/ and nothing else: no
// directory listings, no dot files, no path that leaves site/, also through
// a symbolic link. /install serves install.html, so the site's planned
// addresses work here too.
//
// Usage: npm run site   (or PORT=8080 npm run site)

import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 4173;
export const SITE_ROOT = fileURLToPath(new URL("../site/", import.meta.url));

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

// The pages load nothing from outside the site; the browser enforces it too.
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'none'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

/** @param {string} filePath */
export function contentTypeFor(filePath) {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/**
 * The port to listen on: PORT when set, else 4173.
 * @param {string | undefined} value
 * @returns {{ ok: true, port: number } | { ok: false }}
 */
export function parsePort(value) {
  if (value === undefined || value === "") return { ok: true, port: DEFAULT_PORT };
  if (!/^\d{1,5}$/.test(value)) return { ok: false };
  const port = Number(value);
  return port <= 65535 ? { ok: true, port } : { ok: false };
}

/**
 * The path segments a request URL asks for, or undefined when it is not a
 * plain path under the site: "..", dot files, backslashes, NUL and bad
 * percent escapes are all refused. Decoding happens once, here, so "%2e%2e"
 * and "..%2f" are seen as what they are.
 * @param {string} requestUrl
 * @returns {string[] | undefined}
 */
export function requestSegments(requestUrl) {
  const rawPath = requestUrl.split(/[?#]/, 1)[0] ?? "";
  if (!rawPath.startsWith("/")) return undefined;
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\\") || decoded.includes("\0")) return undefined;
  const segments = decoded.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment.startsWith("."))) return undefined;
  return segments;
}

/** @param {string} root @param {string} candidate */
function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * The file to serve for a request, or undefined (404). A folder serves its
 * index.html; a path with no extension may serve the .html file of that name.
 * @param {string} siteRoot
 * @param {string} requestUrl
 * @returns {Promise<string | undefined>}
 */
export async function resolveSiteFile(siteRoot, requestUrl) {
  const segments = requestSegments(requestUrl);
  if (segments === undefined) return undefined;
  const root = await realpath(siteRoot);
  const asked = path.join(root, ...segments);
  const candidates = [asked, path.join(asked, "index.html")];
  // Not for "/install/": the page's relative links would then miss.
  const endsWithSlash = (requestUrl.split(/[?#]/, 1)[0] ?? "").endsWith("/");
  if (segments.length > 0 && !endsWithSlash && path.extname(asked) === "") {
    candidates.push(`${asked}.html`);
  }
  for (const candidate of candidates) {
    const found = await existingFile(candidate);
    if (found !== undefined && isInside(root, found)) return found;
  }
  return undefined;
}

/** @param {string} candidate */
async function existingFile(candidate) {
  try {
    const real = await realpath(candidate);
    return (await stat(real)).isFile() ? real : undefined;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * An http.Server for siteRoot. GET and HEAD only.
 * @param {string} siteRoot
 */
export function createSiteServer(siteRoot) {
  return createServer((request, response) => {
    void respond(siteRoot, request, response);
  });
}

async function respond(siteRoot, request, response) {
  const send = (status, type, body) => {
    response.writeHead(status, { "Content-Type": type, ...SECURITY_HEADERS });
    response.end(request.method === "HEAD" ? undefined : body);
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    send(405, "text/plain; charset=utf-8", "Method not allowed.\n");
    return;
  }
  try {
    const file = await resolveSiteFile(siteRoot, request.url ?? "/");
    if (file === undefined) {
      send(404, "text/plain; charset=utf-8", "Not found.\n");
      return;
    }
    send(200, contentTypeFor(file), await readFile(file));
  } catch (error) {
    console.error(error);
    send(500, "text/plain; charset=utf-8", "Server error.\n");
  }
}

/**
 * Starts the server on 127.0.0.1 and resolves once it listens.
 * @param {{ siteRoot?: string, port?: number }} [options]
 * @returns {Promise<import("node:http").Server>}
 */
export function startSiteServer({ siteRoot = SITE_ROOT, port = DEFAULT_PORT } = {}) {
  const server = createSiteServer(siteRoot);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

async function main() {
  const parsed = parsePort(process.env.PORT);
  if (!parsed.ok) {
    console.error(`PORT must be a number from 0 to 65535, not "${process.env.PORT}".`);
    return 2;
  }
  try {
    const server = await startSiteServer({ port: parsed.port });
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : parsed.port;
    console.log(`Serving site/ at http://${HOST}:${port}/ (this computer only). Ctrl+C stops it.`);
    return 0;
  } catch (error) {
    console.error(`Could not start the site server: ${error.message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await main();
}
