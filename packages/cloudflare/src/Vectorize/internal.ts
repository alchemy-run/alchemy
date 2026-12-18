import * as vectorize from "@distilled.cloud/cloudflare/vectorize";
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
import type {
  ReadVectorizeClient,
  VectorizeIndexInfo,
  VectorizeTokenOptions,
} from "./ReadVectorize.ts";
import type { DistanceMetric } from "./VectorizeIndex.ts";

/**
 * Shared scaffolding for the account-level Vectorize bindings
 * (`ReadVectorize`, `WriteVectorize`): each grants exactly one Vectorize
 * permission group on the account.
 *
 * @internal
 */
export interface VectorizeAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  accountId: Effect.Effect<string>;
}

/**
 * Resolve the token a Vectorize account binding calls the API with: the
 * Secrets Store secret in `options.token`, or else an account API token the
 * deploy creates for the host, granted `permissionGroup` on the account.
 *
 * @internal
 */
export const makeVectorizeAuth = (permissionGroup: "Vectorize Read" | "Vectorize Write") =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (options?: VectorizeTokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        } satisfies VectorizeAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // No grant reaches an index that doesn't exist yet: the account is the only scope.
        yield* token.bind`Vectorize(${permissionGroup})`({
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
      } satisfies VectorizeAuth;
    });
  });

/** @internal */
export const toVectorizeIndexInfo = (index: {
  name?: string | null;
  createdOn?: string | null;
  config?: { dimensions?: number | null; metric?: DistanceMetric | null } | null;
}): VectorizeIndexInfo => ({
  name: index.name ?? "",
  dimensions: index.config?.dimensions ?? undefined,
  metric: index.config?.metric ?? undefined,
  createdOn: index.createdOn ?? "",
});

/** @internal */
export const makeReadVectorizeClient = ({
  authorize,
  accountId,
}: VectorizeAuth): ReadVectorizeClient => ({
  getIndex: (name) =>
    authorize(
      Effect.gen(function* () {
        const index = yield* vectorize.getVectorize({
          accountId: yield* accountId,
          indexName: name,
        });
        return toVectorizeIndexInfo(index);
      }).pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.succeed(undefined))),
    ),
  listIndexes: () =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          vectorize.listVectorize.items({ accountId: yield* accountId }),
        );
        return Array.from(all).map(toVectorizeIndexInfo);
      }),
    ),
});
