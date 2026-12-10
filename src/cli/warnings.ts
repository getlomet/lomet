// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Node 22 prints "ExperimentalWarning: SQLite is an experimental feature"
// the first time node:sqlite loads (docs/memory-design.md A1). cli/main
// installs this filter before anything can load the module (store/db loads
// it only through a literal import() at run time), so the filter does not
// depend on when Node emits the warning. Every other warning passes on.

export interface ProcessWarning {
  readonly name: string;
  readonly message: string;
}

export type WarningListener = (warning: Error) => void;

/** The part of `process` the filter needs; cli/main passes `process`. */
export interface WarningSource {
  listeners(event: "warning"): readonly WarningListener[];
  removeAllListeners(event: "warning"): unknown;
  on(event: "warning", listener: WarningListener): unknown;
}

export function isSqliteExperimentalWarning(warning: ProcessWarning): boolean {
  return (
    warning.name === "ExperimentalWarning" &&
    warning.message.startsWith("SQLite is an experimental feature")
  );
}

/**
 * Replaces the warning listeners (Node's printer among them) with one that
 * drops the node:sqlite ExperimentalWarning and hands every other warning
 * to the replaced listeners, in their order.
 */
export function installSqliteWarningFilter(source: WarningSource): void {
  const replaced = [...source.listeners("warning")];
  source.removeAllListeners("warning");
  source.on("warning", (warning) => {
    if (isSqliteExperimentalWarning(warning)) return;
    for (const listener of replaced) listener(warning);
  });
}
