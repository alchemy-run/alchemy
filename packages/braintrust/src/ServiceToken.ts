import { Credentials } from "@distilled.cloud/braintrust/Credentials";
import * as Retry from "@distilled.cloud/braintrust/Retry";
import * as serviceTokensApi from "@distilled.cloud/braintrust/service_tokens";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { braintrustName, confirmDeleted, isGeneratedName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface ServiceTokenProps {
  /**
   * Id of the service account the token acts as, e.g.
   * `serviceAccount.serviceAccountId`. Changing it replaces the token with a new key.
   */
  serviceAccountId: string;
  /**
   * Token name. Names don't have to be unique. If omitted, a name is
   * generated from the stack, stage and logical ID. Changing it replaces the token with a new key.
   */
  name?: string;
  /**
   * Seconds from creation until the token expires. Braintrust refuses a
   * token that would outlive the token creating it, so when omitted the
   * token never expires if the deployer's token doesn't, and otherwise
   * expires a minute before it. Changing it replaces the token with a new key.
   */
  expiresInSeconds?: number;
}

export interface ServiceTokenAttributes {
  /** Unique identifier of the service token. */
  serviceTokenId: string;
  /** Id of the service account the token acts as. */
  serviceAccountId: string;
  /** Token name. */
  name: string;
  /** Masked preview of the token, e.g. `bt-st-…AbCd`. */
  previewName: string;
  /** The token itself (`bt-st-…`). Braintrust returns it only when the token is created. */
  key: Redacted.Redacted<string>;
  /** When the token expires (ISO 8601); `undefined` if it never does. */
  expiresAt: string | undefined;
  /** When the token was created (ISO 8601). */
  created: string | undefined;
}

export type ServiceToken = Resource<
  "Braintrust.ServiceToken",
  ServiceTokenProps,
  ServiceTokenAttributes,
  never,
  Providers
>;

/**
 * A Braintrust service token: an API key (`bt-st-…`) that acts as a service
 * account, with that account's access. See
 * [Service tokens](https://www.braintrust.dev/docs/guides/access-control#service-tokens).
 *
 * Braintrust returns the key once, when the token is created. Alchemy keeps
 * it `Redacted` in state, so it can be passed to other resources as a
 * secret. A token can't be changed, so changing any prop replaces it with a
 * new key, and destroying it revokes the key. There is no lookup: a token
 * found later has no key to give.
 *
 * Creating a service token needs a service token deployer (a user API key is
 * refused) with all of the service account's permissions.
 *
 * :::caution
 * Every prop replaces the token: a new key is created and the old one is
 * revoked once everything using the token has been updated. An expired
 * token is not renewed; change a prop to replace it.
 * :::
 *
 * ### Creating a Service Token
 * **Example:** A 90-day token for a service account
 * ```typescript
 * const ci = yield* Braintrust.ServiceAccount("CI", {});
 * const token = yield* Braintrust.ServiceToken("CIToken", {
 *   serviceAccountId: ci.serviceAccountId,
 *   expiresInSeconds: 90 * 24 * 60 * 60,
 * });
 * ```
 *
 * ### Rotating a Service Token
 * **Example:** Rename the token to rotate its key
 * ```typescript
 * const ci = yield* Braintrust.ServiceAccount("CI", {});
 * const token = yield* Braintrust.ServiceToken("CIToken", {
 *   serviceAccountId: ci.serviceAccountId,
 *   name: "ci-2026-12",
 *   expiresInSeconds: 90 * 24 * 60 * 60,
 * });
 * ```
 *
 * @resource
 * @product Access control
 */
export const ServiceToken = Resource<ServiceToken>("Braintrust.ServiceToken");

const toAttributes = (
  token: serviceTokensApi.ServiceToken,
  key: Redacted.Redacted<string>,
): ServiceTokenAttributes => ({
  serviceTokenId: token.id,
  serviceAccountId: token.service_account_id ?? "",
  name: token.name,
  previewName: token.preview_name,
  key,
  expiresAt: token.expires_at ?? undefined,
  created: token.created ?? undefined,
});

/**
 * When the deployer's own service token expires, if it does. Braintrust
 * refuses a token that outlives the one creating it. The token list shows
 * each token's masked key (`bt-st-…` and its last four characters), which
 * picks out the deployer's.
 */
const deployerExpiry = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const key = reveal((yield* credentials).apiKey);
  const preview = `${key.slice(0, 6)}…${key.slice(-4)}`;
  const tokens = yield* Stream.runCollect(serviceTokensApi.listServiceTokens.items({}));
  const expiries = tokens.flatMap((token) =>
    token.preview_name === preview && token.expires_at ? [Date.parse(token.expires_at)] : [],
  );
  return expiries.length > 0 ? Math.min(...expiries) : undefined;
});

const getById = (serviceTokenId: string) =>
  serviceTokensApi
    .getServiceToken({ service_token_id: serviceTokenId })
    .pipe(Effect.catchTag("ResourceInaccessible", () => Effect.undefined));

const revoke = (serviceTokenId: string) =>
  serviceTokensApi
    .deleteServiceToken({ service_token_id: serviceTokenId })
    .pipe(
      Effect.catchTag("ResourceInaccessible", () =>
        confirmDeleted("service token", serviceTokenId, getById(serviceTokenId)),
      ),
    );

export const ServiceTokenProvider = () =>
  Provider.effect(
    ServiceToken,
    Effect.gen(function* () {
      return {
        stables: ["serviceTokenId", "serviceAccountId", "key"],
        diff: Effect.fn(function* ({ news, olds }) {
          // A token has no update; any change is a new token. A prop that
          // resolves only at apply (a replaced account's id) may change, so
          // the old key can't be offered as stable.
          if (!isResolved(news) || !deepEqual(news, olds)) return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ output }) {
          // Without state there is no key to recover, so nothing is ours.
          if (!output) return undefined;
          const token = yield* getById(output.serviceTokenId);
          return token ? toAttributes(token, output.key) : undefined;
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // By the cached id; the key exists only in state.
          const cached = output ? yield* getById(output.serviceTokenId) : undefined;
          if (output && cached?.service_account_id === news.serviceAccountId) {
            return toAttributes(cached, output.key);
          }

          // A missing token (revoked outside Alchemy) gets a new key.
          const name = yield* braintrustName(id, news.name);
          yield* session.note(`Creating service token ${name}...`);
          // With no expiry asked for, an expiring deployer gets a token that
          // expires a minute before its own. An explicit expiry is kept.
          let expiresInSeconds = news.expiresInSeconds;
          if (expiresInSeconds === undefined) {
            const expires = yield* deployerExpiry;
            if (expires !== undefined) {
              const now = yield* Clock.currentTimeMillis;
              expiresInSeconds = Math.max(1, Math.floor((expires - now) / 1000) - 60);
            }
          }
          // Never replayed: every create mints a token, so a retry would leave
          // a live key no state holds.
          const created = yield* serviceTokensApi
            .createServiceToken({
              name,
              service_account_id: news.serviceAccountId,
              expires_in_seconds: expiresInSeconds,
            })
            .pipe(Retry.none);

          // An earlier deploy that lost its reply left a live key no state
          // holds. A generated name carries this instance's suffix, so every
          // other token under it is one of those; an explicit name may be
          // anyone's.
          if (news.name === undefined) {
            const tokens = yield* Stream.runCollect(serviceTokensApi.listServiceTokens.items({}));
            const extra = tokens.filter(
              (token) =>
                token.id !== created.id &&
                token.name === name &&
                token.service_account_id === news.serviceAccountId,
            );
            yield* Effect.forEach(extra, (token) => revoke(token.id), { discard: true });
          }
          return toAttributes(created, created.key);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* revoke(output.serviceTokenId);
        }),
        list: Effect.fn(function* () {
          // Only generated names: the token the deployer signs in with is
          // never in the list.
          const tokens = yield* Stream.runCollect(serviceTokensApi.listServiceTokens.items({}));
          return tokens
            .filter((token) => isGeneratedName(token.name))
            .map((token) => toAttributes(token, Redacted.make("")));
        }),
      };
    }),
  );
