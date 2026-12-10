// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// expiry claims from `<!-- lomet: expires|verified ... -->` annotations
// (docs/architecture.md section 8). The claim sits on the fact line the annotation
// targets. Malformed directives become claims too, so they surface as
// unchecked instead of vanishing.

import { readAnnotations } from "../annotations.js";
import type { ExpiryClaim } from "../types.js";
import { claimBase, type Extractor } from "./shared.js";

export const extractExpiry: Extractor<ExpiryClaim> = (lines, file) => {
  const claims: ExpiryClaim[] = [];
  for (const annotation of readAnnotations(lines).annotations) {
    const { directive } = annotation;
    if (directive.verb === "ignore" || directive.verb === "ignore-file") continue;
    const line = annotation.targetLine ?? annotation.commentLine;
    const base = { kind: "expiry" as const, ...claimBase(file, line, annotation.text) };
    if (directive.verb === "malformed") {
      claims.push({ ...base, form: "malformed", malformed: directive.reason });
    } else if (annotation.targetLine === undefined) {
      claims.push({ ...base, form: "malformed", malformed: "no-target" });
    } else if (directive.verb === "expires") {
      claims.push({ ...base, form: "expires", date: directive.date });
    } else {
      claims.push({
        ...base,
        form: "verified",
        verified: directive.verified,
        ttlDays: directive.ttlDays,
      });
    }
  }
  return claims;
};
