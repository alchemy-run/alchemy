import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { cloneDatabase } from "./CloneDatabase.ts";
import { makeD1Auth, makeReadD1MetadataClient, toD1Database } from "./internal.ts";
import { WriteD1 } from "./WriteD1.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `D1 Write`, unless the binding passes
 * `token`, a Secrets Store secret holding one; then it reads that secret and
 * the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.D1.WriteD1
 * @product D1
 * @category Storage
 */
export const WriteD1Http = Layer.effect(
  WriteD1,
  Effect.gen(function* () {
    const makeAuth = yield* makeD1Auth("D1 Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadD1MetadataClient(auth),
        createDatabase: (name, createOptions) =>
          authorize(
            Effect.gen(function* () {
              const created = yield* d1.createDatabase({
                accountId: yield* accountId,
                name,
                jurisdiction: createOptions?.jurisdiction,
                primaryLocationHint: createOptions?.primaryLocationHint,
              });
              return toD1Database(created);
            }),
          ),
        deleteDatabase: (databaseId) =>
          authorize(
            Effect.gen(function* () {
              yield* d1.deleteDatabase({ accountId: yield* accountId, databaseId });
            }).pipe(Effect.catchTag("DatabaseNotFound", () => Effect.void)),
          ),
        cloneDatabase: ({ sourceDatabaseId, targetDatabaseId }) =>
          authorize(
            Effect.gen(function* () {
              yield* cloneDatabase({
                accountId: yield* accountId,
                sourceDatabaseId,
                targetDatabaseId,
              });
            }),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
