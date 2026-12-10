// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// OSC 11 background query (docs/architecture.md D13). Used only when the theme is not
// already set by a flag, LOMET_THEME or COLORFGBG. The query is opt-in IO:
// this module is otherwise pure (parse, luminance, eligibility).

import type { Theme } from "./tokens.js";

export const OSC11_QUERY = "\u001b]11;?\u001b\\";
export const OSC11_TIMEOUT_MS = 100;

const REPLY = new RegExp(
  // eslint-disable-next-line no-control-regex -- OSC 11 replies are delimited by ESC or BEL
  "\u001b\\]11;rgb:([0-9a-fA-F]+)/([0-9a-fA-F]+)/([0-9a-fA-F]+)(?:\u001b\\\\|\u0007)",
);

export interface Osc11Conditions {
  readonly isTTY: boolean;
  readonly isStdinTTY: boolean;
  readonly platform: string;
  readonly term: string | undefined;
  readonly ci: boolean;
}

/** When it is safe to ask the terminal for its background colour. */
export function shouldQueryBackground(conditions: Osc11Conditions): boolean {
  if (conditions.ci) return false;
  if (!conditions.isTTY || !conditions.isStdinTTY) return false;
  if (conditions.platform === "win32") return false;
  const term = conditions.term ?? "";
  return term !== "dumb";
}

function channel(hex: string): number {
  const value = Number.parseInt(hex, 16);
  const max = 16 ** hex.length - 1;
  return max <= 0 ? 0 : value / max;
}

function linearize(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance in 0..1 from sRGB channels in 0..1. */
export function relativeLuminance(red: number, green: number, blue: number): number {
  return 0.2126 * linearize(red) + 0.7152 * linearize(green) + 0.0722 * linearize(blue);
}

export interface Rgb {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

/** The first OSC 11 rgb reply in `text`, or undefined. Channels are 0..1. */
export function parseOsc11Reply(text: string): Rgb | undefined {
  const match = REPLY.exec(text);
  if (match === null) return undefined;
  return {
    red: channel(match[1] ?? "0"),
    green: channel(match[2] ?? "0"),
    blue: channel(match[3] ?? "0"),
  };
}

/** Light when relative luminance is greater than 0.5; otherwise dark. */
export function themeFromRgb(rgb: Rgb): Theme {
  return relativeLuminance(rgb.red, rgb.green, rgb.blue) > 0.5 ? "light" : "dark";
}

/** A readable TTY used only to collect the OSC 11 reply. */
export interface Osc11Stdin {
  setRawMode(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  unref(): unknown;
  on(event: "data", listener: (chunk: string | Buffer) => void): unknown;
  removeListener(event: "data", listener: (chunk: string | Buffer) => void): unknown;
}

/**
 * Writes OSC 11, waits up to `timeoutMs` for a reply, and always releases
 * stdin: raw mode off, listeners removed, paused, unref'd, timer cleared.
 * Returns undefined when no usable reply arrives.
 */
export async function queryBackgroundAsync(
  stdin: Osc11Stdin,
  write: (text: string) => void,
  timeoutMs: number = OSC11_TIMEOUT_MS,
): Promise<Theme | undefined> {
  let restored = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let buffer = "";
  let finish: (theme: Theme | undefined) => void = () => undefined;

  const onData = (chunk: string | Buffer): void => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const rgb = parseOsc11Reply(buffer);
    if (rgb !== undefined) finish(themeFromRgb(rgb));
  };

  const restore = (): void => {
    if (restored) return;
    restored = true;
    if (timer !== undefined) clearTimeout(timer);
    stdin.removeListener("data", onData);
    try {
      stdin.setRawMode(false);
    } catch {
      // The stream may already have closed.
    }
    stdin.pause();
    try {
      stdin.unref();
    } catch {
      // Some streams do not implement unref.
    }
  };

  try {
    stdin.setRawMode(true);
    stdin.resume();
    write(OSC11_QUERY);
    return await new Promise((resolve) => {
      finish = (theme: Theme | undefined): void => {
        restore();
        resolve(theme);
      };
      stdin.on("data", onData);
      timer = setTimeout(() => {
        finish(undefined);
      }, timeoutMs);
    });
  } catch {
    return undefined;
  } finally {
    restore();
  }
}
