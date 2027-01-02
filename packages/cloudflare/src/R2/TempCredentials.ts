import type * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Bucket } from "./Bucket.ts";
import type { S3CredentialsAccess } from "./S3Credentials.ts";

/** Maximum lifetime accepted by R2 temporary credentials (7 days). */
export const MAX_TEMP_CREDENTIALS_TTL_SECONDS = 604_800;

/** Default lifetime for minted R2 temporary credentials (1 hour). */
export const DEFAULT_TEMP_CREDENTIALS_TTL_SECONDS = 3_600;

/** Coarse permission level supported by R2 temporary access credentials. */
export type TempCredentialsPermission = r2.TemporaryCredentialsCreateRequestPermission;

/** Individual S3 action supported in an R2 temporary access credentials allowlist. */
export type TempCredentialsAction = r2.TemporaryCredentialsCreateRequestActionsItem;

/** Bind-time configuration for {@link TempCredentials}. */
export interface TempCredentialsOptions {
  /**
   * Maximum S3 credential access level allowed on this binding (`"read"` or
   * `"read-write"`).
   *
   * Temporary credentials created at runtime cannot exceed this scope:
   * `"read"` only permits read-only credentials (`"object-read-only"`,
   * `"admin-read-only"`, or read-only S3 actions). Pass `"read-write"` when
   * minting read-write temporary credentials.
   *
   * Note that calling `/r2/temp-access-credentials` itself binds an
   * account-level `Workers R2 Storage Write` policy on the host's parent
   * {@link AccountApiToken}, because Cloudflare rejects bucket-item-only
   * tokens on that endpoint. For untrusted sandboxes, keep `TempCredentialsHttp`
   * on a `SandboxGateway` and pass only the minted temporary credentials into
   * the sandbox.
   *
   * @default "read"
   */
  readonly access?: S3CredentialsAccess;
}

/** Shared scoping and lifetime options for {@link TempCredentialsClient.create}. */
export interface CreateTempCredentialsBase {
  /** Optional object key prefixes to restrict the temporary credentials to. */
  readonly prefixes?: ReadonlyArray<string>;
  /** Optional exact object keys to restrict the temporary credentials to. */
  readonly objects?: ReadonlyArray<string>;
  /**
   * Lifetime of the temporary credentials in seconds (`1` to `604800`).
   *
   * @default 3600
   */
  readonly ttlSeconds?: number;
}

/**
 * Request options for {@link TempCredentialsClient.create}.
 *
 * Supply either a coarse {@link permission} preset or an explicit {@link actions}
 * allowlist, never both. When omitted, `permission` defaults to
 * `"object-read-only"` for `"read"` bindings and `"object-read-write"`
 * otherwise.
 */
export type CreateTempCredentialsRequest =
  | (CreateTempCredentialsBase & {
      /**
       * Coarse permission level for the temporary credentials. Mutually
       * exclusive with {@link actions}.
       */
      readonly permission?: TempCredentialsPermission;
      readonly actions?: never;
    })
  | (CreateTempCredentialsBase & {
      /**
       * Explicit S3 action allowlist (e.g. `["GetObject", "HeadObject"]`).
       * Mutually exclusive with {@link permission}.
       */
      readonly actions: ReadonlyArray<TempCredentialsAction>;
      readonly permission?: never;
    });

/**
 * Scoped, short-lived S3 credentials for one R2 bucket, together with the
 * jurisdiction-aware endpoint required to reach it.
 */
export interface TempCredentialsValue {
  /**
   * S3 endpoint without the bucket, accounting for bucket jurisdiction:
   * `https://{accountId}.r2.cloudflarestorage.com` or
   * `https://{accountId}.{jurisdiction}.r2.cloudflarestorage.com`.
   */
  readonly endpoint: string;
  /** Target bucket name. */
  readonly bucketName: string;
  /** Target bucket jurisdiction (`"default"`, `"eu"`, `"us"`, `"fedramp"`). */
  readonly jurisdiction: Bucket.Jurisdiction;
  /** SigV4 signing region (`"auto"`). */
  readonly region: "auto";
  /** Temporary S3 access key ID. */
  readonly accessKeyId: string;
  /** Temporary S3 secret access key. */
  readonly secretAccessKey: Redacted.Redacted<string>;
  /** Session token sent as `X-Amz-Security-Token`. */
  readonly sessionToken: Redacted.Redacted<string>;
  /** ISO 8601 timestamp when these temporary credentials expire. */
  readonly expiresAt: string;
}

/** The parameters passed to {@link TempCredentialsClient.create} are invalid. */
export class InvalidTempCredentialsRequest extends Data.TaggedError(
  "Cloudflare.R2.InvalidTempCredentialsRequest",
)<{
  readonly message: string;
}> {}

/** Cloudflare's temp-access-credentials endpoint omitted a required credential field. */
export class TempCredentialsResponseIncomplete extends Data.TaggedError(
  "Cloudflare.R2.TempCredentialsResponseIncomplete",
)<{
  readonly message: string;
}> {}

/** Errors returned by {@link TempCredentialsClient.create}. */
export type TempCredentialsError =
  | r2.CreateTemporaryCredentialError
  | InvalidTempCredentialsRequest
  | TempCredentialsResponseIncomplete;

/** Runtime client for minting scoped temporary S3 credentials on one R2 bucket. */
export interface TempCredentialsClient {
  /**
   * Mint short-lived, optionally prefix- or object-scoped S3 credentials for
   * this bucket via `POST /accounts/{account_id}/r2/temp-access-credentials`.
   */
  create(
    request?: CreateTempCredentialsRequest,
  ): Effect.Effect<TempCredentialsValue, TempCredentialsError, RuntimeContext>;
}

/**
 * Mint short-lived, prefix- or object-scoped S3 credentials for an R2
 * {@link Bucket} at runtime (`POST /accounts/{account_id}/r2/temp-access-credentials`).
 *
 * At deploy time, the binding attaches an account-level `Workers R2 Storage Write`
 * {@link AccountApiToken} to the host (required by Cloudflare's
 * `temp-access-credentials` endpoint). At runtime,
 * {@link TempCredentialsClient.create} derives single-bucket STS credentials
 * (`accessKeyId`, `secretAccessKey`, `sessionToken`) from that parent token,
 * restricted to the requested `prefixes`, `objects`, `permission` or `actions`,
 * and `ttlSeconds` (up to 7 days).
 *
 * Unlike {@link S3Credentials}, temporary credentials work on any host (Workers,
 * Containers, Daytona sandboxes, Lambda, ECS tasks), can narrow access to
 * individual prefixes or objects, and keep `secretAccessKey` and
 * `sessionToken` as `Redacted` values.
 *
 * ### Minting Prefix-Scoped Read Credentials
 * **Example:** Issue 1-hour read-only credentials scoped to a project prefix
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * const Files = Cloudflare.R2.Bucket("Files", { jurisdiction: "eu" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const tempCreds = yield* Cloudflare.R2.TempCredentials(Files);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const creds = yield* tempCreds.create({
 *           prefixes: ["projects/acme/"],
 *           ttlSeconds: 3600,
 *         });
 *         return yield* HttpServerResponse.json({
 *           endpoint: creds.endpoint,
 *           bucketName: creds.bucketName,
 *           accessKeyId: creds.accessKeyId,
 *           expiresAt: creds.expiresAt,
 *         });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Cloudflare.R2.TempCredentialsHttp)),
 * ) {}
 * ```
 *
 * ### Minting Read-Write Credentials with Explicit S3 Actions
 * **Example:** Allow only `GetObject` and `PutObject` under one prefix
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 *
 * const Uploads = Cloudflare.R2.Bucket("Uploads");
 *
 * const program = Effect.gen(function* () {
 *   const tempCreds = yield* Cloudflare.R2.TempCredentials(Uploads, {
 *     access: "read-write",
 *   });
 *   return yield* tempCreds.create({
 *     prefixes: ["incoming/"],
 *     actions: ["GetObject", "PutObject"],
 *     ttlSeconds: 900,
 *   });
 * }).pipe(Effect.provide(Cloudflare.R2.TempCredentialsHttp));
 * ```
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface TempCredentials extends Binding.Service<
  TempCredentials,
  "Cloudflare.R2.TempCredentials",
  (bucket: Bucket, options?: TempCredentialsOptions) => Effect.Effect<TempCredentialsClient>
> {}

export const TempCredentials = Binding.Service<TempCredentials>("Cloudflare.R2.TempCredentials");
