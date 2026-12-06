import * as r2 from "@distilled.cloud/cloudflare/r2";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret } from "../SecretsStore/ReadSecret.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import type { Bucket } from "./Bucket.ts";
import { WriteR2, type R2BucketInfo, type R2TokenOptions } from "./WriteR2.ts";

const toR2BucketInfo = (
  bucket: { name?: string | null; jurisdiction?: string | null; creationDate?: string | null },
  jurisdiction: Bucket.Jurisdiction,
): R2BucketInfo => ({
  name: bucket.name ?? "",
  jurisdiction: (bucket.jurisdiction ?? jurisdiction) as Bucket.Jurisdiction,
  createdOn: bucket.creationDate ?? "",
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers R2 Storage Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.R2.WriteR2
 * @product R2
 * @category Storage
 */
export const WriteR2Http = Layer.effect(
  WriteR2,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    const resolveAuth = Effect.fn(function* (options?: R2TokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        };
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // No grant reaches a bucket that doesn't exist yet: the account is the only scope.
        yield* token.bind`R2(Workers R2 Storage Write)`({
          policies: [
            {
              effect: "allow",
              permissionGroups: ["Workers R2 Storage Write"],
              resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
            },
          ],
        });
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        accountId: yield* token.accountId,
      };
    });

    return Effect.fn(function* (options) {
      const { authorize, accountId } = yield* resolveAuth(options);
      return {
        createBucket: (name, createOptions) =>
          authorize(
            Effect.gen(function* () {
              const jurisdiction = createOptions?.jurisdiction ?? "default";
              const created = yield* r2.createBucket({
                accountId: yield* accountId,
                name,
                locationHint: createOptions?.locationHint,
                jurisdiction,
              });
              return toR2BucketInfo({ ...created, name: created.name ?? name }, jurisdiction);
            }),
          ),
        deleteBucket: (name, deleteOptions) =>
          authorize(
            Effect.gen(function* () {
              yield* r2.deleteBucket({
                accountId: yield* accountId,
                bucketName: name,
                jurisdiction: deleteOptions?.jurisdiction ?? "default",
              });
            }).pipe(Effect.catchTag("NoSuchBucket", () => Effect.void)),
          ),
        getBucket: (name, getOptions) =>
          authorize(
            Effect.gen(function* () {
              const jurisdiction = getOptions?.jurisdiction ?? "default";
              const bucket = yield* r2.getBucket({
                accountId: yield* accountId,
                bucketName: name,
                jurisdiction,
              });
              return toR2BucketInfo(bucket, jurisdiction);
            }).pipe(Effect.catchTag("NoSuchBucket", () => Effect.succeed(undefined))),
          ),
        listBuckets: (listOptions) =>
          authorize(
            Effect.gen(function* () {
              const jurisdiction = listOptions?.jurisdiction ?? "default";
              const buckets = yield* Stream.runCollect(
                r2.listBuckets.items({
                  accountId: yield* accountId,
                  nameContains: listOptions?.nameContains,
                  perPage: 1000,
                  jurisdiction,
                }),
              );
              return Array.from(buckets).map((bucket) => toR2BucketInfo(bucket, jurisdiction));
            }),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
