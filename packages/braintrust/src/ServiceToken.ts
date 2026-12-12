import * as ServiceTokens from "@distilled.cloud/braintrust/service_tokens";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type ServiceTokenProps = ServiceTokens.CreateServiceTokenRequest;

export interface ServiceTokenAttrs extends Omit<ServiceTokens.CreateServiceTokenOutput, "key"> {
  /** The raw service token key (exposed once on create, kept Redacted in state). */
  readonly key: Redacted.Redacted<string>;
}

export type ServiceToken = Resource<
  "Braintrust.ServiceToken",
  ServiceTokenProps,
  ServiceTokenAttrs,
  never,
  Providers
>;

/**
 * A Braintrust service token — a non-human API credential tied to a service
 * account. The raw `key` is returned once at creation and stored as a
 * `Redacted<string>` in state.
 *
 * Service tokens are immutable; changing any property replaces the token.
 *
 * Braintrust returns the key only once. If creation succeeds but the stack
 * cannot save state, revoke the orphaned credential before redeploying.
 *
 * @see https://www.braintrust.dev/docs/api-reference/service-tokens/create-service-token
 *
 * ### Creating a ServiceToken
 * ```typescript
 * const serviceAccountId = yield* Config.String("BRAINTRUST_SERVICE_ACCOUNT_ID");
 * const token = yield* Braintrust.ServiceToken("WorkerToken", {
 *   name: "eval-worker-token",
 *   service_account_id: serviceAccountId,
 * });
 * ```
 *
 * @resource
 * @product AccessControl
 */
export const ServiceToken = Resource<ServiceToken>("Braintrust.ServiceToken");

export const ServiceTokenProvider = () =>
  Provider.effect(
    ServiceToken,
    Effect.gen(function* () {
      const create = yield* ServiceTokens.createServiceToken;
      const get = yield* ServiceTokens.getServiceTokenByServiceTokenId;
      const del = yield* ServiceTokens.deleteServiceTokenByServiceTokenId;

      return {
        stables: ["id", "org_id", "created", "key"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (
            olds.name !== news.name ||
            olds.org_name !== news.org_name ||
            olds.service_account_id !== news.service_account_id ||
            olds.expires_in_seconds !== news.expires_in_seconds
          ) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(ServiceTokens.getServiceToken.items({})).pipe(
            Effect.map((chunk) =>
              Array.from(chunk).map((t) => ({
                ...t,
                key: Redacted.make(""),
              })),
            ),
          ),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ service_token_id: output.id }).pipe(
            Effect.map((current) => ({
              ...current,
              key: output.key,
            })),
            catchNotFound,
          );
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ service_token_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed !== undefined) {
            return {
              ...observed,
              key: output!.key,
            };
          }

          const created = yield* create(news);
          return {
            ...created,
            key: Redacted.isRedacted(created.key) ? created.key : Redacted.make(created.key),
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ service_token_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
