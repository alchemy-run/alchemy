import type { Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import type { Bucket } from "../Bucket.ts";
import type { S3CredentialsAccess } from "../S3Credentials.ts";
import { liveEndpoint } from "../S3CredentialsBinding.ts";
import {
  DEFAULT_TEMP_CREDENTIALS_TTL_SECONDS,
  InvalidTempCredentialsRequest,
  MAX_TEMP_CREDENTIALS_TTL_SECONDS,
  TempCredentialsResponseIncomplete,
  type CreateTempCredentialsRequest,
  type TempCredentialsAction,
  type TempCredentialsClient,
  type TempCredentialsPermission,
  type TempCredentialsValue,
} from "../TempCredentials.ts";

/**
 * Auth and target metadata resolved for a {@link TempCredentials} binding.
 *
 * NOT exported from `index.ts`.
 */
export interface TempCredentialsAuth {
  readonly authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
  readonly accountId: Effect.Effect<string>;
  readonly parentAccessKeyId: Effect.Effect<string>;
  readonly bucketName: Effect.Effect<string>;
  readonly jurisdiction: Effect.Effect<Bucket.Jurisdiction>;
  readonly defaultAccess: S3CredentialsAccess;
}

const WRITE_PERMISSIONS: ReadonlySet<TempCredentialsPermission> = new Set([
  "object-read-write",
  "admin-read-write",
]);

const WRITE_ACTIONS: ReadonlySet<TempCredentialsAction> = new Set([
  "PutObject",
  "DeleteObject",
  "DeleteObjects",
  "DeleteObjectsByPrefix",
  "CopyObject",
  "CreateMultipartUpload",
  "UploadPart",
  "UploadPartCopy",
  "AbortMultipartUpload",
  "CompleteMultipartUpload",
]);

const unwrapText = (
  value: string | Redacted.Redacted<string> | null | undefined,
): string | undefined =>
  value == null ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

const toRedacted = (
  value: string | Redacted.Redacted<string> | null | undefined,
): Redacted.Redacted<string> | undefined =>
  value == null ? undefined : Redacted.isRedacted(value) ? value : Redacted.make(value);

const validateRequest = (
  request: CreateTempCredentialsRequest | undefined,
  defaultAccess: S3CredentialsAccess,
): Effect.Effect<
  {
    readonly ttlSeconds: number;
    readonly permission: TempCredentialsPermission | undefined;
    readonly actions: ReadonlyArray<TempCredentialsAction> | undefined;
    readonly prefixes: ReadonlyArray<string> | undefined;
    readonly objects: ReadonlyArray<string> | undefined;
  },
  InvalidTempCredentialsRequest
> => {
  const ttlSeconds = request?.ttlSeconds ?? DEFAULT_TEMP_CREDENTIALS_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > MAX_TEMP_CREDENTIALS_TTL_SECONDS
  ) {
    return Effect.fail(
      new InvalidTempCredentialsRequest({
        message: `ttlSeconds must be an integer between 1 and ${MAX_TEMP_CREDENTIALS_TTL_SECONDS}, got ${ttlSeconds}.`,
      }),
    );
  }

  const permission = request?.permission;
  const actions = request?.actions;
  if (permission !== undefined && actions !== undefined) {
    return Effect.fail(
      new InvalidTempCredentialsRequest({
        message: "Provide either `permission` or `actions`, not both.",
      }),
    );
  }
  if (actions !== undefined && actions.length === 0) {
    return Effect.fail(
      new InvalidTempCredentialsRequest({
        message: "`actions` must contain at least one S3 action when provided.",
      }),
    );
  }

  if (defaultAccess === "read") {
    if (permission !== undefined && WRITE_PERMISSIONS.has(permission)) {
      return Effect.fail(
        new InvalidTempCredentialsRequest({
          message: `Cannot request "${permission}" on a read-only TempCredentials binding (pass \`{ access: "read-write" }\`).`,
        }),
      );
    }
    const writeAction = actions?.find((action) => WRITE_ACTIONS.has(action));
    if (writeAction !== undefined) {
      return Effect.fail(
        new InvalidTempCredentialsRequest({
          message: `Cannot request write S3 action "${writeAction}" on a read-only TempCredentials binding (pass \`{ access: "read-write" }\`).`,
        }),
      );
    }
  }

  const resolvedPermission =
    actions !== undefined
      ? undefined
      : (permission ?? (defaultAccess === "read" ? "object-read-only" : "object-read-write"));

  const prefixes =
    request?.prefixes !== undefined && request.prefixes.length > 0 ? request.prefixes : undefined;
  const objects =
    request?.objects !== undefined && request.objects.length > 0 ? request.objects : undefined;

  return Effect.succeed({
    ttlSeconds,
    permission: resolvedPermission,
    actions,
    prefixes,
    objects,
  });
};

/**
 * Build a {@link TempCredentialsClient} over `@distilled.cloud/cloudflare/r2`.
 *
 * NOT exported from `index.ts`.
 */
export const makeTempCredentialsClient = (auth: TempCredentialsAuth): TempCredentialsClient => ({
  create: Effect.fn("Cloudflare.R2.TempCredentials.create")(function* (
    request?: CreateTempCredentialsRequest,
  ) {
    const validated = yield* validateRequest(request, auth.defaultAccess);
    const accountId = yield* auth.accountId;
    const parentAccessKeyId = yield* auth.parentAccessKeyId;
    const bucketName = yield* auth.bucketName;
    const jurisdiction = yield* auth.jurisdiction;
    const now = yield* DateTime.now;

    // Cloudflare's `/r2/temp-access-credentials` API takes no `cf-r2-jurisdiction`
    // header or `jurisdiction` field; jurisdictional isolation is enforced on
    // the data-plane S3 endpoint (`liveEndpoint(accountId, jurisdiction)` below).
    const response = yield* auth.authorize(
      r2.createTemporaryCredential({
        accountId,
        bucket: bucketName,
        parentAccessKeyId,
        ttlSeconds: validated.ttlSeconds,
        ...(validated.permission !== undefined ? { permission: validated.permission } : {}),
        ...(validated.actions !== undefined ? { actions: [...validated.actions] } : {}),
        ...(validated.prefixes !== undefined ? { prefixes: [...validated.prefixes] } : {}),
        ...(validated.objects !== undefined ? { objects: [...validated.objects] } : {}),
      }),
    );

    const accessKeyId = unwrapText(response.accessKeyId);
    const secretAccessKey = toRedacted(response.secretAccessKey);
    const sessionToken = toRedacted(response.sessionToken);
    if (
      accessKeyId === undefined ||
      accessKeyId.length === 0 ||
      secretAccessKey === undefined ||
      Redacted.value(secretAccessKey).length === 0 ||
      sessionToken === undefined ||
      Redacted.value(sessionToken).length === 0
    ) {
      return yield* new TempCredentialsResponseIncomplete({
        message:
          "Cloudflare R2 temp-access-credentials response did not include accessKeyId, secretAccessKey, and sessionToken.",
      });
    }

    const expiresAt = DateTime.formatIso(
      DateTime.addDuration(now, Duration.seconds(validated.ttlSeconds)),
    );

    return {
      endpoint: liveEndpoint(accountId, jurisdiction),
      bucketName,
      jurisdiction,
      region: "auto",
      accessKeyId,
      secretAccessKey,
      sessionToken,
      expiresAt,
    } satisfies TempCredentialsValue;
  }),
});
