import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  makeWorkersR2StorageAuth,
  makeReadWorkersR2StorageClient,
  toR2BucketInfo,
} from "./internal.ts";
import { WriteWorkersR2Storage } from "./WriteWorkersR2Storage.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers R2 Storage Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.R2.WriteWorkersR2Storage
 * @product R2
 * @category Storage
 */
export const WriteWorkersR2StorageHttp = Layer.effect(
  WriteWorkersR2Storage,
  Effect.gen(function* () {
    const makeAuth = yield* makeWorkersR2StorageAuth("Workers R2 Storage Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadWorkersR2StorageClient(auth),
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
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
