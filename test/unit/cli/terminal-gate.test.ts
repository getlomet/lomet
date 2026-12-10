// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The confirm code (cli/terminal-gate.ts, docs/memory-design.md section 10):
// a random code shown on the controlling terminal and typed back there, by a
// person at the keyboard, once. The terminal is injected; nothing here reads
// a real TTY.

import { describe, expect, it } from "vitest";
import {
  CONFIRM_CODE_LENGTH,
  confirmWithTypedCode,
  type ConfirmAction,
} from "../../../src/cli/terminal-gate.js";
import { CODE_ALPHABET } from "../../../src/core/typed-code.js";
import type { Environment } from "../../../src/output/env.js";
import { SHOWN_CODE } from "./card-cli.js";

const APPROVE: ConfirmAction = {
  kind: "approve",
  id: "01J0000000000000000000000A",
  card: {
    id: "01J0000000000000000000000A",
    moment: "now",
    kind: "rule",
    status: "pending",
    pinned: false,
    text: "Never push to main",
  },
};

// A seeded linear congruential generator: deterministic, and spread enough
// that 20 codes in a row differ.
let state = 1;
const randomBytes = (length: number): Uint8Array =>
  Uint8Array.from({ length }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor(state / 65536) % 256;
  });

interface Terminal {
  readonly environment: Environment;
  readonly prompts: string[];
}

/** A person at a terminal who types `answer` (the code shown by default) at the prompt. */
function terminal(
  overrides: Partial<Environment> = {},
  answer: (shownCode: string) => string | undefined = (shownCode) => shownCode,
): Terminal {
  const prompts: string[] = [];
  const environment: Environment = {
    env: {},
    isTTY: true,
    isStdinTTY: true,
    columns: 80,
    platform: "linux",
    ask: () => undefined,
    readControllingTerminal: (prompt) => {
      prompts.push(prompt);
      return answer(SHOWN_CODE.exec(prompt)?.[1] ?? "");
    },
    ...overrides,
  };
  return { environment, prompts };
}

describe("the confirm code", () => {
  it("passes when the code shown is typed back, and marks the change", () => {
    const { environment, prompts } = terminal();
    expect(confirmWithTypedCode(environment, randomBytes, APPROVE)).toEqual({
      kind: "ok",
      value: "typed-code",
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(
      /^Card 01J0000000000000000000000A \(rule, pending\):\n {3}"Never push to main"\nType [A-Z2-9]{5} to approve card 01J0000000000000000000000A: $/u,
    );
  });

  it("takes the code in lower case and with spaces around it", () => {
    const { environment } = terminal({}, (code) => `  ${code.toLowerCase()} `);
    expect(confirmWithTypedCode(environment, randomBytes, APPROVE).kind).toBe("ok");
  });

  it("refuses a wrong code after one prompt, with no second try", () => {
    const { environment, prompts } = terminal({}, () => "AAAAA");
    expect(confirmWithTypedCode(environment, randomBytes, APPROVE)).toEqual({
      kind: "error",
      error: "wrong-code",
    });
    expect(prompts).toHaveLength(1);
  });

  describe("an empty line left over from pasting the delete code", () => {
    const DELETE: ConfirmAction = { kind: "delete", id: "01J0000000000000000000000A" };
    /** Types these lines in order; "code" is the code the first prompt showed. */
    const typing = (...lines: readonly ("" | "code")[]): Terminal => {
      const queue = [...lines];
      let shown = "";
      return terminal({}, (shownCode) => {
        if (shownCode !== "") shown = shownCode;
        const line = queue.shift();
        return line === "code" ? shown : line;
      });
    };

    it("is skipped once at the delete prompt, with no second prompt shown", () => {
      const { environment, prompts } = typing("", "code");
      expect(confirmWithTypedCode(environment, randomBytes, DELETE)).toEqual({
        kind: "ok",
        value: "typed-code",
      });
      expect(prompts.slice(1)).toEqual([""]);
    });

    it("is skipped only once", () => {
      const { environment } = typing("", "", "code");
      expect(confirmWithTypedCode(environment, randomBytes, DELETE)).toEqual({
        kind: "error",
        error: "not-typed",
      });
    });

    it("still cancels any other confirm", () => {
      const { environment, prompts } = typing("", "code");
      expect(confirmWithTypedCode(environment, randomBytes, APPROVE)).toEqual({
        kind: "error",
        error: "not-typed",
      });
      expect(prompts).toHaveLength(1);
    });
  });

  it("refuses an empty line and the end of input as nothing typed", () => {
    for (const typed of ["   ", undefined]) {
      const { environment } = terminal({}, () => typed);
      expect(confirmWithTypedCode(environment, randomBytes, APPROVE)).toEqual({
        kind: "error",
        error: "not-typed",
      });
    }
  });

  it("draws a new code each time, from the alphabet with no look-alike symbols", () => {
    const codes = new Set<string>();
    for (let run = 0; run < 20; run++) {
      const { environment, prompts } = terminal();
      confirmWithTypedCode(environment, randomBytes, APPROVE);
      const code = SHOWN_CODE.exec(prompts[0] ?? "")?.[1] ?? "";
      expect(code).toHaveLength(CONFIRM_CODE_LENGTH);
      for (const symbol of code) expect(CODE_ALPHABET).toContain(symbol);
      codes.add(code);
    }
    expect(codes.size).toBe(20);
  });

  it.each([
    ["stdout is not a terminal", { isTTY: false }],
    ["stdin is piped", { isStdinTTY: false }],
    ["inside Claude Code (CLAUDECODE=1)", { env: { CLAUDECODE: "1" } }],
    ["in a Claude Code subprocess", { env: { CLAUDE_CODE_CHILD_SESSION: "1" } }],
  ] as const)("refuses without showing a code when %s", (_, overrides) => {
    const { environment, prompts } = terminal(overrides);
    expect(confirmWithTypedCode(environment, randomBytes, APPROVE)).toEqual({
      kind: "error",
      error: "no-keyboard",
    });
    expect(prompts).toEqual([]);
  });

  it("refuses when there is no controlling terminal to read", () => {
    const { environment } = terminal();
    const withoutReader: Environment = {
      env: environment.env,
      isTTY: true,
      isStdinTTY: true,
      columns: 80,
      platform: "linux",
      ask: () => undefined,
    };
    expect(confirmWithTypedCode(withoutReader, randomBytes, APPROVE)).toEqual({
      kind: "error",
      error: "no-keyboard",
    });
  });

  it("never takes the code from the environment", () => {
    const { environment } = terminal({ env: { LOMET_CONFIRM_CODE: "AAAAA" } }, () => undefined);
    expect(confirmWithTypedCode(environment, randomBytes, APPROVE).kind).toBe("error");
  });
});
