import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Imports nothing from Node: a Worker or a browser decodes a record with it.

/**
 * The record's name in a stage of a file or object store. It has no `.json`
 * because versions from before the record read every other `.json` entry of
 * a stage as a resource.
 */
export const DEPLOYMENT_RUN_FILE = "__deployment_run__";

/** The repository that was deployed. */
export interface DeploymentRunRepository {
  /** The host software, an open string such as `"github"`. */
  readonly provider: string;
  /** The base URL of the instance, such as `https://github.com`. It scopes `id` and `ownerId`. */
  readonly serverUrl: string;
  /** The opaque id of the repository, which a rename or a transfer keeps. */
  readonly id?: string;
  /** The opaque id of the owner at deploy time, which a transfer to another owner changes. */
  readonly ownerId?: string;
  /** The full path at deploy time, such as `acme/web`. It can hold more than one `/`. */
  readonly name: string;
}

/** The pull or merge request that was deployed. */
export interface DeploymentRunChange {
  /** The id the repository gives the change, such as `"42"`. */
  readonly id: string;
  readonly url?: string;
  /**
   * The full ref of the change's head branch, such as `refs/heads/feature`.
   * It names a branch of the head repository, which for a fork is not `repository`.
   */
  readonly headRef?: string;
  /** The head commit of the change, which differs from `commit` when a merge commit was deployed. */
  readonly headCommit?: string;
}

/** The CI system that ran the deploy. */
export interface DeploymentRunCi {
  /** An open string such as `"github-actions"`, or `"unknown"` for a system the writer does not recognise. */
  readonly system: string;
  /** The run of the CI system. */
  readonly url?: string;
}

/**
 * What a stage's state says about the last full deploy that wrote it.
 *
 * A value that is not known is left out, never null; `ci` alone is always
 * written, and null there says that no CI system was detected, such as for a
 * deploy by hand. Readers ignore fields they do not know, so only a breaking
 * change raises `version`. The record is self-reported and unsigned, and the
 * file and bucket stores keep it as plain JSON: its repository, branch and
 * file names are readable there.
 */
export interface DeploymentRun {
  readonly version: 1;
  /** ISO 8601 UTC, when the record was written. */
  readonly recordedAt: string;
  /** Path of the stack file from the repository root, POSIX separators. */
  readonly stackFile?: string;
  readonly repository?: DeploymentRunRepository;
  /** The full hash that was checked out and deployed. */
  readonly commit?: string;
  /**
   * The full git ref that was deployed: `refs/heads/…`, `refs/tags/…`, or for
   * a pull request `refs/pull/42/merge`, whose branch is `change.headRef`.
   */
  readonly ref?: string;
  readonly change?: DeploymentRunChange;
  /** The CI system that ran the deploy, or null when none was detected, such as for a deploy by hand. */
  readonly ci: DeploymentRunCi | null;
}

export const DeploymentRunSchema: Schema.Codec<DeploymentRun, unknown> = Schema.Struct({
  version: Schema.Literal(1),
  recordedAt: Schema.String,
  stackFile: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(
    Schema.Struct({
      provider: Schema.String,
      serverUrl: Schema.String,
      id: Schema.optionalKey(Schema.String),
      ownerId: Schema.optionalKey(Schema.String),
      name: Schema.String,
    }),
  ),
  commit: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  change: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      url: Schema.optionalKey(Schema.String),
      headRef: Schema.optionalKey(Schema.String),
      headCommit: Schema.optionalKey(Schema.String),
    }),
  ),
  ci: Schema.NullOr(
    Schema.Struct({ system: Schema.String, url: Schema.optionalKey(Schema.String) }),
  ),
});

/** The record in `value` without the fields this version does not know, or undefined when it holds none. */
export const decodeDeploymentRun = (value: unknown): DeploymentRun | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(DeploymentRunSchema)(value));

const DeploymentRunJson = Schema.fromJsonString(DeploymentRunSchema);

/** {@link decodeDeploymentRun} of a record stored as JSON text. */
export const decodeDeploymentRunJson = (text: string): DeploymentRun | undefined =>
  Option.getOrUndefined(Schema.decodeOption(DeploymentRunJson)(text));
