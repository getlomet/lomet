// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// script (docs/architecture.md section 7 and D18). A script passes when any package.json
// from the instruction file's directory up to the root defines it: in a
// monorepo a package's doc often runs a script that lives in the root
// package.json. It is wrong only when none does, and the evidence then names
// the nearest package.json. Which manager runs it is the package-manager
// check's business, not this one's.

import type { RepoReality, Result, ScriptClaim } from "../core/types.js";
import {
  claimsOfKind,
  clean,
  directoryChain,
  isTemplateClaim,
  passResult,
  templateFiles,
  uncheckedResult,
  type Check,
} from "./check.js";

function judgeScript(claim: ScriptClaim, reality: RepoReality): Result {
  const check = "script";
  if (claim.workspaceScoped)
    return uncheckedResult(check, claim, { reason: "workspace-scoped-command" });
  const manifests = directoryChain(reality, claim.scopeDir).flatMap((dir) =>
    dir.packageJson.kind === "absent" ? [] : [dir.packageJson],
  );
  const [nearest] = manifests;
  if (nearest === undefined) return uncheckedResult(check, claim, { reason: "no-package-json" });

  for (const manifest of manifests) {
    if (manifest.kind !== "ok" || manifest.value.scripts.kind !== "ok") continue;
    if (manifest.value.scripts.names.includes(claim.scriptName))
      return passResult(check, claim, { source: manifest.path, expected: claim.scriptName });
  }
  // An unreadable package.json on the way up might define the script.
  const invalid = manifests.find(
    (manifest) => manifest.kind === "invalid" || manifest.value.scripts.kind === "invalid",
  );
  if (invalid !== undefined)
    return uncheckedResult(
      check,
      claim,
      { reason: "package-json-invalid" },
      { source: invalid.path },
    );

  // `yarn nx`, `pnpm nx`: the name is a dependency, so it is probably a bin
  // that the manager runs, not a script.
  const fromDependency = manifests.some(
    (manifest) =>
      manifest.kind === "ok" && manifest.value.dependencyNames.includes(claim.scriptName),
  );
  if (fromDependency) return uncheckedResult(check, claim, { reason: "bin-command" });

  const source = nearest.path;
  return {
    check,
    status: "wrong",
    location: claim.location,
    messageId: "script.missing",
    params: {
      manager: claim.manager,
      scriptName: clean(claim.scriptName),
      source: clean(source),
    },
    evidence: { source: clean(source), actual: clean(claim.scriptName) },
  };
}

export const scriptCheck: Check = {
  id: "script",
  claimKinds: ["script"],
  run(claims, reality, ctx) {
    const templates = templateFiles(ctx);
    return claimsOfKind(claims, "script").map((claim) =>
      isTemplateClaim(claim, templates)
        ? uncheckedResult("script", claim, { reason: "template-file" })
        : judgeScript(claim, reality),
    );
  },
};
