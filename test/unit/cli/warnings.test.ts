// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  installSqliteWarningFilter,
  isSqliteExperimentalWarning,
  type WarningListener,
  type WarningSource,
} from "../../../src/cli/warnings.js";

describe("isSqliteExperimentalWarning", () => {
  it("matches the warning Node 22 prints when node:sqlite loads", () => {
    expect(
      isSqliteExperimentalWarning({
        name: "ExperimentalWarning",
        message: "SQLite is an experimental feature and might change at any time",
      }),
    ).toBe(true);
  });

  it("lets other experimental warnings through", () => {
    expect(
      isSqliteExperimentalWarning({
        name: "ExperimentalWarning",
        message: "Type Stripping is an experimental feature and might change at any time",
      }),
    ).toBe(false);
  });

  it("lets a non-experimental warning about SQLite through", () => {
    expect(
      isSqliteExperimentalWarning({
        name: "DeprecationWarning",
        message: "SQLite option x is deprecated",
      }),
    ).toBe(false);
  });
});

function warning(name: string, message: string): Error {
  const created = new Error(message);
  created.name = name;
  return created;
}

/** A process stand-in over a plain emitter, as Node's process is one. */
function emitterSource(emitter: EventEmitter): WarningSource {
  return {
    listeners: () =>
      emitter.listeners("warning").map((listener): WarningListener => (received) => {
        Reflect.apply(listener, emitter, [received]);
      }),
    removeAllListeners: () => emitter.removeAllListeners("warning"),
    on: (_event, listener) => emitter.on("warning", listener),
  };
}

describe("installSqliteWarningFilter", () => {
  it("drops the node:sqlite ExperimentalWarning", () => {
    const emitter = new EventEmitter();
    const printed: string[] = [];
    emitter.on("warning", (received: Error) => printed.push(received.message));
    installSqliteWarningFilter(emitterSource(emitter));
    emitter.emit("warning", warning("ExperimentalWarning", "SQLite is an experimental feature"));
    expect(printed).toEqual([]);
  });

  it("passes every other warning to the replaced listeners in their order", () => {
    const emitter = new EventEmitter();
    const printed: string[] = [];
    emitter.on("warning", (received: Error) => printed.push(`first ${received.message}`));
    emitter.on("warning", (received: Error) => printed.push(`second ${received.message}`));
    installSqliteWarningFilter(emitterSource(emitter));
    emitter.emit("warning", warning("DeprecationWarning", "old api"));
    expect(printed).toEqual(["first old api", "second old api"]);
  });

  it("leaves exactly one warning listener", () => {
    const emitter = new EventEmitter();
    emitter.on("warning", () => undefined);
    emitter.on("warning", () => undefined);
    installSqliteWarningFilter(emitterSource(emitter));
    expect(emitter.listenerCount("warning")).toBe(1);
  });
});
