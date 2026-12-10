// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Run by desktop-node-host.test.ts. A stand-in for the host script Claude
// Desktop runs a Node MCP server in when "Use built-in Node.js for MCP" is
// on (an Electron utility process), written from what that host was seen to
// do, not from its code:
// - every write to process.stdout goes to the parent as a message;
// - the stream methods of process.stdin are replaced with methods bound to
//   a separate Readable, and each line the parent sends is pushed there
//   with a newline;
// - process.argv becomes ["node", entry, ...args] and the entry is imported.
// Node's IPC channel stands in for Electron's MessagePort.
//
// Usage: node desktop-node-host.mjs [--drop-write-callback] <entry> [args...]
// With --drop-write-callback, stdout writes never call their callback, in
// case the real host's replacement does not.
// Parent to host: { type: "stdin", data: "<one JSON-RPC message>" }
// Host to parent: { type: "stdout", content: "<text>" }

import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";

const hostArgs = process.argv.slice(2);
const dropWriteCallback = hostArgs[0] === "--drop-write-callback";
const [entry, ...args] = dropWriteCallback ? hostArgs.slice(1) : hostArgs;

const decoder = new StringDecoder("utf8");
process.stdout.write = (chunk, encodingOrCallback, callback) => {
  const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
  if (text !== "") process.send({ type: "stdout", content: text });
  const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
  if (typeof done === "function" && !dropWriteCallback) process.nextTick(done);
  return true;
};

// The parent pushes lines; there is nothing to fetch on read.
const bridge = new Readable({ read: () => undefined });
for (const method of [
  "read",
  "push",
  "unshift",
  "pause",
  "resume",
  "pipe",
  "unpipe",
  "on",
  "once",
  "removeListener",
  "removeAllListeners",
  "setEncoding",
  "destroy",
  "isPaused",
]) {
  process.stdin[method] = bridge[method].bind(bridge);
}
for (const property of ["readableHighWaterMark", "readableLength", "destroyed"]) {
  Object.defineProperty(process.stdin, property, {
    get: () => bridge[property],
    configurable: true,
  });
}

process.on("message", (message) => {
  if (message.type === "stdin") bridge.push(`${message.data}\n`);
});

process.argv = ["node", entry, ...args];
await import(pathToFileURL(entry).href);
