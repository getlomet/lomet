// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// package-manager (docs/architecture.md section 7). Lockfiles and `packageManager`
// fields in every directory from the instruction file up to the root: in a
// monorepo the lockfile sits at the workspace root, above the package. When
// they name more than one manager the repo has no single answer, so the
// claim is unchecked rather than judged against one of them.

import type {
  PackageManager,
  PackageManagerClaim,
  PlainUncheckedReason,
  RepoReality,
  Result,
} from "../core/types.js";
import {
  claimsOfKind,
  clean,
  directoryChain,
  passResult,
  uncheckedResult,
  type Check,
} from "./check.js";

interface ManagerSource {
  readonly source: string;
  readonly manager: PackageManager;
}

type RepoManager =
  | { readonly kind: "known"; readonly source: string; readonly manager: PackageManager }
  | { readonly kind: "unknown"; readonly reason: PlainUncheckedReason; readonly source?: string };

/** The package manager the repo uses as seen from `scopeDir`. */
export function repoPackageManager(reality: RepoReality, scopeDir: string): RepoManager {
  const chain = directoryChain(reality, scopeDir);
  const manifests = chain.map((dir) => dir.packageJson).filter((file) => file.kind !== "absent");
  if (manifests.length === 0) return { kind: "unknown", reason: "no-package-json" };

  const sources: ManagerSource[] = chain.flatMap((dir) =>
    dir.lockfiles.map((lockfile) => ({ source: lockfile.path, manager: lockfile.manager })),
  );
  for (const manifest of manifests) {
    if (manifest.kind !== "ok") continue;
    const field = manifest.value.packageManager;
    if (field?.kind === "ok")
      sources.push({ source: `${manifest.path} packageManager`, manager: field.manager });
    else if (field?.kind === "unsupported")
      // Corepack names a manager Lomet does not know: any claim would be a guess.
      return {
        kind: "unknown",
        reason: "package-manager-unsupported",
        source: `${manifest.path} packageManager`,
      };
  }

  const [first] = sources;
  if (first === undefined) {
    const broken = manifests.find((file) => file.kind === "invalid");
    return broken === undefined
      ? { kind: "unknown", reason: "no-package-manager-source" }
      : { kind: "unknown", reason: "package-json-invalid", source: broken.path };
  }
  if (sources.some((entry) => entry.manager !== first.manager))
    return { kind: "unknown", reason: "lockfiles-disagree", source: first.source };
  return { kind: "known", source: first.source, manager: first.manager };
}

/** The package-manager verdict for one claim; the conflict check reuses it. */
export function judgePackageManager(claim: PackageManagerClaim, reality: RepoReality): Result {
  const check = "package-manager";
  const repo = repoPackageManager(reality, claim.scopeDir);
  if (repo.kind === "unknown") {
    return repo.source === undefined
      ? uncheckedResult(check, claim, { reason: repo.reason })
      : uncheckedResult(check, claim, { reason: repo.reason }, { source: repo.source });
  }
  if (repo.manager === claim.manager)
    return passResult(check, claim, { source: repo.source, expected: repo.manager });
  return {
    check,
    status: "wrong",
    location: claim.location,
    messageId: "package-manager.mismatch",
    params: { claimed: claim.manager, source: clean(repo.source), actual: repo.manager },
    evidence: { source: clean(repo.source), expected: repo.manager, actual: claim.manager },
  };
}

export const packageManagerCheck: Check = {
  id: "package-manager",
  claimKinds: ["package-manager"],
  run(claims, reality) {
    return claimsOfKind(claims, "package-manager").map((claim) =>
      judgePackageManager(claim, reality),
    );
  },
};
