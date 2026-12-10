// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The fact model (docs/architecture.md section 4) and the types every pipeline stage
// shares. Kind-specific data is always a discriminated union, never a bag of
// optional fields.

export type Status = "wrong" | "warn" | "pass" | "unchecked";

export interface Location {
  /** POSIX path relative to the root. */
  readonly file: string;
  /** 1-based line number. */
  readonly line: number;
}

// ---------------------------------------------------------------- claims

export type ClaimKind =
  | "node-version"
  | "go-version"
  | "tool-version"
  | "package-manager"
  | "script"
  | "make-target"
  | "path"
  | "expiry";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** `exact` for `Node 20`; `min` for `Node >= 18`, `Node 20+`, `Node 20 or later`. */
export type VersionComparator = "exact" | "min";

/** Why an annotation could not be understood. */
export type MalformedAnnotationReason =
  | "missing-verb"
  | "unknown-verb"
  | "missing-date"
  | "bad-date"
  | "bad-ttl"
  | "unexpected-argument"
  | "no-target";

interface ClaimBase {
  readonly location: Location;
  /** The matched source text: trimmed, control characters removed, at most 200 chars. */
  readonly text: string;
  /** Directory of the instruction file (POSIX, relative to the root, "." for the root). */
  readonly scopeDir: string;
}

export interface NodeVersionClaim extends ClaimBase {
  readonly kind: "node-version";
  readonly major: number;
  readonly comparator: VersionComparator;
}

export interface GoVersionClaim extends ClaimBase {
  readonly kind: "go-version";
  /** `major.minor`, for example "1.26". */
  readonly version: string;
}

export interface ToolVersionClaim extends ClaimBase {
  readonly kind: "tool-version";
  /** Lowercase tool name, for example "python". */
  readonly tool: string;
  readonly major: number;
}

export interface PackageManagerClaim extends ClaimBase {
  readonly kind: "package-manager";
  readonly manager: PackageManager;
}

export interface ScriptClaim extends ClaimBase {
  readonly kind: "script";
  readonly manager: PackageManager;
  readonly scriptName: string;
  /**
   * Targets another package or directory (workspace flags, an earlier `cd`
   * in the same block, or a directory scope hint nearby): unchecked later.
   */
  readonly workspaceScoped: boolean;
}

export interface MakeTargetClaim extends ClaimBase {
  readonly kind: "make-target";
  readonly target: string;
}

export interface PathClaim extends ClaimBase {
  readonly kind: "path";
  /** As written, without a trailing slash, `#fragment` or `?query`. */
  readonly path: string;
  readonly via: "code" | "link";
  /** Written with a trailing slash, so it names a directory. */
  readonly trailingSlash: boolean;
  /**
   * The same sentence or markdown list marks this path as optional: it
   * contains a `~/` path, or the phrase "may use" or "if present".
   */
  readonly optionalContext: boolean;
  /**
   * Extra directories the path may be relative to: the literal prefix of each
   * `globs:` entry in a `.mdc` rule file's frontmatter (D19). Empty otherwise.
   */
  readonly extraScopeDirs: readonly string[];
  /**
   * Instruction files named in a "Generated from" line in the header. When
   * one exists, its directory is an extra scope (D19). Empty otherwise.
   */
  readonly generatedFrom: readonly string[];
  /**
   * A one-segment name ending in `/` (`tmp/`, `claude/`) in a sentence about
   * a branch: it is a branch name prefix, not a directory.
   */
  readonly branchContext: boolean;
  /**
   * Another sentence on the same line says the repo has no such file ("This
   * repository has no `aw.json`"), so the span names it without claiming it
   * exists.
   */
  readonly negatedMention: boolean;
  /**
   * Package or directory names from the same item, a preceding cd/--filter,
   * or the preceding heading, used to resolve short src/, tests/, docs/ paths.
   */
  readonly packageHints: readonly string[];
}

export type ExpiryClaim = ClaimBase & { readonly kind: "expiry" } & (
    | { readonly form: "expires"; readonly date: string }
    | {
        readonly form: "verified";
        readonly verified: string;
        /** From `ttl=Nd`; `"default"` means use `expiry.verified_ttl_days`. */
        readonly ttlDays: number | "default";
      }
    | { readonly form: "malformed"; readonly malformed: MalformedAnnotationReason }
  );

export type Claim =
  | NodeVersionClaim
  | GoVersionClaim
  | ToolVersionClaim
  | PackageManagerClaim
  | ScriptClaim
  | MakeTargetClaim
  | PathClaim
  | ExpiryClaim;

// ---------------------------------------------------------------- results

/** Checks a user can turn off in `lomet.yaml` (docs/architecture.md sections 7 and 9). */
export type ConfigurableCheckId =
  | "node-version"
  | "go-version"
  | "package-manager"
  | "script"
  | "make-target"
  | "path"
  | "conflict"
  | "expiry";

/**
 * Every result's check id. `instruction-file` reports an instruction file
 * that could not be read during a walk (docs/architecture.md section 11); it is not a
 * claim check and cannot be turned off.
 */
export type CheckId = ConfigurableCheckId | "instruction-file";

export const CHECK_IDS: readonly ConfigurableCheckId[] = [
  "node-version",
  "go-version",
  "package-manager",
  "script",
  "make-target",
  "path",
  "conflict",
  "expiry",
];

/** Why a claim could not be checked (docs/architecture.md D16). Each one has its own copy. */
export type UncheckedReason =
  // node-version
  | "no-node-source"
  | "node-source-alias"
  | "node-range-unsupported"
  | "node-source-invalid"
  | "node-sources-disagree"
  // go-version
  | "no-go-mod"
  | "go-mod-invalid"
  | "go-mod-no-version"
  // package-manager and script
  | "no-package-json"
  | "package-json-invalid"
  | "no-package-manager-source"
  | "package-manager-unsupported"
  | "lockfiles-disagree"
  | "workspace-scoped-command"
  | "bin-command"
  // make-target
  | "no-makefile"
  | "makefile-invalid"
  | "makefile-dynamic"
  // path
  | "path-outside-root"
  | "path-unreadable"
  | "gitignored-path"
  | "optional-path"
  | "placeholder"
  | "branch-name"
  | "negation"
  // path and script
  | "template-file"
  // expiry
  | "annotation-malformed"
  // instruction-file
  | "file-unreadable"
  | "file-too-large"
  | "file-missing"
  | "file-outside-root";

/** Reasons whose copy needs no further detail. */
export type PlainUncheckedReason = Exclude<UncheckedReason, "annotation-malformed">;

export type UncheckedParams =
  | { readonly reason: PlainUncheckedReason }
  | { readonly reason: "annotation-malformed"; readonly problem: MalformedAnnotationReason };

/**
 * What a conflict is about: "node", "go", "package-manager", or a tool name
 * from the tool-version extractor ("python", "pnpm", ...).
 */
export type ConflictSubject = string;

/**
 * Parameters per message id. Renderers look the id up in `messages.ts` and
 * format these values; nothing else turns a result into English. Every
 * string here is repo data (versions, names, paths), never copy.
 */
export interface MessageParamsById {
  readonly "fact.current": Readonly<Record<string, never>>;
  /** `claimed` and `actual` are a major ("20") or a range (">=18", ">=18 <=22"). */
  readonly "node-version.mismatch": {
    readonly claimed: string;
    readonly source: string;
    readonly actual: string;
  };
  readonly "go-version.mismatch": {
    readonly claimed: string;
    readonly source: string;
    readonly actual: string;
  };
  readonly "package-manager.mismatch": {
    readonly claimed: PackageManager;
    readonly source: string;
    readonly actual: PackageManager;
  };
  readonly "script.missing": {
    readonly manager: PackageManager;
    readonly scriptName: string;
    readonly source: string;
  };
  readonly "make-target.missing": { readonly target: string; readonly source: string };
  readonly "path.missing": { readonly path: string };
  readonly "conflict.differs": {
    readonly subject: ConflictSubject;
    readonly claimed: string;
    readonly other: string;
    readonly otherFile: string;
    readonly otherLine: number;
  };
  readonly "expiry.expired": { readonly date: string };
  /** `days` is 0 when the date is today. */
  readonly "expiry.expires-soon": { readonly date: string; readonly days: number };
  readonly "fact.unchecked": UncheckedParams;
}

export type MessageId = keyof MessageParamsById;
export type MessageParams = MessageParamsById[MessageId];

export interface Evidence {
  /** Where the truth came from, for example ".nvmrc" or "package.json". */
  readonly source: string;
  /** What the source of truth says, for example "20". */
  readonly expected?: string;
  /** What the instruction file says, for example "18". */
  readonly actual?: string;
}

interface ResultBase {
  readonly check: CheckId;
  readonly status: Status;
  readonly location: Location;
  readonly evidence?: Evidence;
  /**
   * Names the claim when one line can carry several results of the same check
   * (paths). Report merging keeps one result per claim, not per line. Never
   * printed.
   */
  readonly claimKey?: string;
  /** The other side of a conflict. */
  readonly related?: readonly Location[];
}

/** One result; `params` is typed by `messageId`. */
export type Result = {
  readonly [Id in MessageId]: ResultBase & {
    readonly messageId: Id;
    readonly params: MessageParamsById[Id];
  };
}[MessageId];

export interface Summary {
  /** Checked claims, not lines (docs/architecture.md section 4). */
  readonly facts: number;
  readonly wrong: number;
  readonly warn: number;
  readonly pass: number;
  readonly unchecked: number;
}

export interface FileAlias {
  /** The symlink, POSIX path relative to the root. */
  readonly path: string;
  /** The instruction file it resolves to. */
  readonly aliasOf: string;
}

export interface Report {
  readonly results: readonly Result[];
  readonly summary: Summary;
  /** Instruction files that were checked, POSIX paths relative to the root. */
  readonly files: readonly string[];
  /** Symlinked instruction files checked once through their target, sorted by path. */
  readonly aliases: readonly FileAlias[];
  /** A discovery cap was hit (docs/architecture.md section 5). */
  readonly truncated: boolean;
  /** 0 or 1; tool errors (2) never produce a report (docs/architecture.md section 11). */
  readonly exitCode: 0 | 1;
}

// ---------------------------------------------------------------- reality

/**
 * A Node version source reduced to the majors it allows. A pin such as
 * "20.11.0" is `{ minMajor: 20, maxMajor: 20 }`. Anything the hand-written
 * parser does not understand is `unsupported`, which later means unchecked.
 */
export type NodeVersionSpec =
  | {
      readonly kind: "range";
      readonly minMajor: number;
      readonly maxMajor: number | "unbounded";
    }
  /** `lts/*`, `node`, `latest`, `stable`, `lts/<name>`: no fixed major. */
  | { readonly kind: "alias"; readonly alias: string }
  | { readonly kind: "unsupported"; readonly raw: string };

export type SourceProblem =
  | "invalid-json"
  | "not-an-object"
  | "empty"
  | "too-large"
  | "not-a-file"
  | "outside-root"
  | "unreadable";

/** One source-of-truth file as read from the repo. */
export type SourceFile<Value> =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly path: string; readonly value: Value }
  | {
      readonly kind: "invalid";
      readonly path: string;
      readonly problem: SourceProblem;
      /** The parser's own message, kept for debugging; never shown raw. */
      readonly detail: string;
    };

export type ScriptsField =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly names: readonly string[] }
  | { readonly kind: "invalid" };

export type PackageManagerField =
  | { readonly kind: "ok"; readonly manager: PackageManager; readonly major: number | undefined }
  | { readonly kind: "unsupported"; readonly raw: string };

export interface PackageJsonFacts {
  readonly name: string | undefined;
  /** Package names in dependencies, devDependencies, optionalDependencies and peerDependencies. */
  readonly dependencyNames: readonly string[];
  readonly scripts: ScriptsField;
  readonly engineNode: NodeVersionSpec | undefined;
  readonly voltaNode: NodeVersionSpec | undefined;
  readonly packageManager: PackageManagerField | undefined;
  readonly hasWorkspaces: boolean;
}

export interface Lockfile {
  readonly path: string;
  readonly manager: PackageManager;
}

export interface GoVersion {
  /** `major.minor`, for example "1.26". */
  readonly version: string;
  /** As written, for example "1.26.1". */
  readonly full: string;
}

export interface GoModFacts {
  readonly go: GoVersion | undefined;
  readonly toolchain: GoVersion | undefined;
}

export interface MakefileFacts {
  readonly targets: readonly string[];
  /** `include`, `-include` or `sinclude` lines: targets may come from elsewhere. */
  readonly hasInclude: boolean;
  /** Rules with `%` in a target. */
  readonly hasPatternRules: boolean;
  /** Targets built from variables (`$(NAME):`), which cannot be listed statically. */
  readonly hasComputedTargets: boolean;
}

/** Sources of truth in one directory on the path from an instruction file up to the root. */
export interface DirectoryReality {
  /** POSIX path relative to the root, "." for the root. */
  readonly dir: string;
  readonly packageJson: SourceFile<PackageJsonFacts>;
  readonly nvmrc: SourceFile<NodeVersionSpec>;
  readonly nodeVersionFile: SourceFile<NodeVersionSpec>;
  readonly lockfiles: readonly Lockfile[];
  readonly goMod: SourceFile<GoModFacts>;
  readonly makefile: SourceFile<MakefileFacts>;
  /** Non-blank, non-comment lines of this directory's `.gitignore`. */
  readonly gitignore: SourceFile<readonly string[]>;
}

export interface RepoReality {
  /** Sorted by `dir` in code unit order; the root is always present. */
  readonly directories: readonly DirectoryReality[];
}

/**
 * What is at a repo path (docs/architecture.md section 7, `path`), by lstat on the last
 * segment. A symlink counts as present unless it escapes the root.
 */
export type PathPresence = "file" | "directory" | "missing" | "outside-root" | "unreadable";

// ---------------------------------------------------------------- discovery

export type InstructionFileOrigin = "discovered" | "include" | "argument";

export interface InstructionFile {
  /** POSIX path relative to the root. */
  readonly path: string;
  /** Directory of `path`, "." for the root. */
  readonly scopeDir: string;
  readonly origin: InstructionFileOrigin;
}
