import * as r2 from "@distilled.cloud/cloudflare/r2";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Credentials } from "../Credentials.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Bucket } from "./Bucket.ts";
import type {
  R2BucketInfo,
  WorkersR2StorageTokenOptions,
  ReadWorkersR2StorageClient,
} from "./ReadWorkersR2Storage.ts";

/**
 * Shared scaffolding for the account-level R2 bindings (`ReadWorkersR2Storage`,
 * `WriteWorkersR2Storage`): each grants exactly one R2 permission group on the
 * account.
 *
 * @internal
 */
export interface WorkersR2StorageAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  accountId: Effect.Effect<string>;
}

/**
 * Resolve the token an R2 account binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the account.
 *
 * @internal
 */
export const makeWorkersR2StorageAuth = (
  permissionGroup: "Workers R2 Storage Read" | "Workers R2 Storage Write",
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (options?: WorkersR2StorageTokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        } satisfies WorkersR2StorageAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // No grant reaches a bucket that doesn't exist yet: the account is the only scope.
        yield* token.bind`R2(${permissionGroup})`({
          policies: [
            {
              effect: "allow",
              permissionGroups: [permissionGroup],
              resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
            },
          ],
        });
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        accountId: yield* token.accountId,
      } satisfies WorkersR2StorageAuth;
    });
  });

/** @internal */
export const toR2BucketInfo = (
  bucket: { name?: string | null; jurisdiction?: string | null; creationDate?: string | null },
  jurisdiction: Bucket.Jurisdiction,
): R2BucketInfo => ({
  name: bucket.name ?? "",
  jurisdiction: (bucket.jurisdiction ?? jurisdiction) as Bucket.Jurisdiction,
  createdOn: bucket.creationDate ?? "",
});

/** @internal */
export const makeReadWorkersR2StorageClient = ({
  authorize,
  accountId,
}: WorkersR2StorageAuth): ReadWorkersR2StorageClient => ({
  getBucket: (name, options) =>
    authorize(
      Effect.gen(function* () {
        const jurisdiction = options?.jurisdiction ?? "default";
        const bucket = yield* r2.getBucket({
          accountId: yield* accountId,
          bucketName: name,
          jurisdiction,
        });
        return toR2BucketInfo(bucket, jurisdiction);
      }).pipe(Effect.catchTag("NoSuchBucket", () => Effect.succeed(undefined))),
    ),
  listBuckets: (options) =>
    authorize(
      Effect.gen(function* () {
        const jurisdiction = options?.jurisdiction ?? "default";
        const buckets = yield* Stream.runCollect(
          r2.listBuckets.items({
            accountId: yield* accountId,
            nameContains: options?.nameContains,
            perPage: 1000,
            jurisdiction,
          }),
        );
        return Array.from(buckets).map((bucket) => toR2BucketInfo(bucket, jurisdiction));
      }),
    ),
});
