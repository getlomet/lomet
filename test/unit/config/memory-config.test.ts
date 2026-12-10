// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import {
  DEFAULT_MEMORY_CONFIG,
  parseMemoryConfig,
  withMarkdownViewDisabled,
} from "../../../src/config/memory-config.js";
import { MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE } from "../../../src/messages.js";

function editedText(current: string | undefined): string {
  const outcome = withMarkdownViewDisabled(current);
  if (outcome.kind !== "ok" || outcome.value.kind !== "changed")
    throw new Error(`expected a change, got ${JSON.stringify(outcome)}`);
  return outcome.value.text;
}

describe("parseMemoryConfig", () => {
  it("uses the defaults for an empty file", () => {
    expect(parseMemoryConfig("")).toEqual({ kind: "ok", value: DEFAULT_MEMORY_CONFIG });
  });

  it("reads every view key", () => {
    const text =
      '[view]\nenabled = false\npath = "notes/wiki"\nexclude_kinds = ["rule", "event", "rule"]\n';
    expect(parseMemoryConfig(text)).toEqual({
      kind: "ok",
      value: { view: { enabled: false, path: "notes/wiki", excludeKinds: ["rule", "event"] } },
    });
  });

  it("reads dotted view keys in the root table", () => {
    expect(parseMemoryConfig("view.enabled = false")).toMatchObject({
      kind: "ok",
      value: { view: { enabled: false } },
    });
  });

  it("reports unknown tables and keys with their lines", () => {
    expect(parseMemoryConfig("color = 1\n[view]\nshade = true\n[sync]\n")).toEqual({
      kind: "error",
      error: [
        { code: "unknown-key", key: "sync", line: 4 },
        { code: "unknown-key", key: "color", line: 1 },
        { code: "unknown-key", key: "view.shade", line: 3 },
      ],
    });
  });

  it("reports wrong value types", () => {
    const text = '[view]\nenabled = "yes"\npath = true\nexclude_kinds = ["secret"]\n';
    expect(parseMemoryConfig(text)).toEqual({
      kind: "error",
      error: [
        { code: "wrong-type", key: "view.enabled", line: 2, expected: "boolean" },
        { code: "wrong-type", key: "view.path", line: 3, expected: "string" },
        { code: "wrong-type", key: "view.exclude_kinds", line: 4, expected: "kind-list" },
      ],
    });
    expect(parseMemoryConfig('view.exclude_kinds = "rule"')).toMatchObject({ kind: "error" });
  });

  it.each([
    "/abs",
    "../out",
    "",
    "brain.db",
    "backups/wiki",
    "config.toml",
    "a\\b",
    "view-hmac.key",
    "Backups/wiki",
  ])("refuses view.path %j", (value) => {
    expect(parseMemoryConfig(`view.path = ${JSON.stringify(value)}`)).toEqual({
      kind: "error",
      error: [{ code: "invalid-path", key: "view.path", line: 1 }],
    });
  });

  it("passes a TOML error through with its line", () => {
    expect(parseMemoryConfig("[view]\nenabled = 1.0")).toEqual({
      kind: "error",
      error: [
        {
          code: "toml",
          error: { line: 2, column: 11, problem: { code: "unsupported", feature: "float" } },
        },
      ],
    });
  });
});

describe("withMarkdownViewDisabled", () => {
  it("writes the template when there is no config yet", () => {
    expect(editedText(undefined)).toBe(MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE);
    expect(editedText("  \n")).toBe(MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE);
    expect(parseMemoryConfig(MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE)).toMatchObject({
      kind: "ok",
      value: { view: { enabled: false } },
    });
  });

  it("changes only the value of an existing view.enabled, keeping its comment", () => {
    expect(editedText('# mine\n[view]\nenabled = true # keep\npath = "w"\n')).toBe(
      '# mine\n[view]\nenabled = false # keep\npath = "w"\n',
    );
  });

  it("adds enabled under an existing [view] header", () => {
    expect(editedText('[view]\npath = "w"\n')).toBe('[view]\nenabled = false\npath = "w"\n');
  });

  it("adds a dotted key first when view keys are dotted in the root table", () => {
    expect(editedText('view.path = "w"\n')).toBe('view.enabled = false\nview.path = "w"\n');
  });

  it("appends a [view] table to a config without one", () => {
    expect(editedText("# only a comment")).toBe("# only a comment\n\n[view]\nenabled = false\n");
    expect(editedText("# only a comment\n")).toBe("# only a comment\n\n[view]\nenabled = false\n");
  });

  it("keeps CRLF line endings and a byte order mark", () => {
    expect(editedText("﻿[view]\r\nenabled = true\r\n")).toBe("﻿[view]\r\nenabled = false\r\n");
  });

  it("changes nothing when the view is already off", () => {
    expect(withMarkdownViewDisabled("[view]\nenabled = false\n")).toEqual({
      kind: "ok",
      value: { kind: "unchanged" },
    });
  });

  it("refuses to edit an invalid config", () => {
    expect(withMarkdownViewDisabled("[view]\nenabled = 'no'\n")).toMatchObject({
      kind: "error",
    });
    expect(withMarkdownViewDisabled("[other]\n")).toEqual({
      kind: "error",
      error: [{ code: "unknown-key", key: "other", line: 1 }],
    });
  });
});
