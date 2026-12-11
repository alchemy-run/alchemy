import * as Api from "@distilled.cloud/depot/registry";
import { none } from "@distilled.cloud/depot/Retry";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { physicalName, requireResource, tokenSecret } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface AccessTokenProps {
  /** Pull-only access or combined push and pull access. */
  permission: "pull" | "push";
  /** Depot repository paths or scope patterns this token may access. */
  repositoryScopes: readonly [string, ...string[]];
  /** Optional expiry in RFC 3339 format. */
  expiresAt?: string;
  /** Optional description shown in Depot. */
  description?: string;
}

export interface AccessTokenAttrs {
  /** Depot token identifier. */
  tokenId: string;
  /** Generated token name. */
  name: string;
  /** Secret retained in state after creation. Depot never returns it when reading a token. */
  secret?: Redacted.Redacted<string>;
}

export type AccessToken = Resource<
  "Depot.Registry.AccessToken",
  AccessTokenProps,
  AccessTokenAttrs,
  never,
  Providers
>;

/**
 * Creates a repository-scoped Depot Registry token. Docker uses `x-token`
 * as the username and the redacted `secret` output as its password. Changing
 * the scopes, permission, expiry, or description replaces the token.
 * The Depot organization must have API token creation enabled for Registry
 * access tokens.
 *
 * ### Create a pull token
 * **Example:** Authorize image pulls from a single repository
 * ```typescript
 * const token = yield* Depot.Registry.AccessToken("PullImages", {
 *   permission: "pull",
 *   repositoryScopes: [images.repository],
 * });
 * ```
 *
 * @resource
 * @product Registry
 */
export const AccessToken = Resource<AccessToken>("Depot.Registry.AccessToken");

export const AccessTokenProvider = () =>
  Provider.effect(
    AccessToken,
    Effect.gen(function* () {
      const create = yield* Api.createToken;
      const revokeToken = yield* Api.revokeToken;
      const revoke = (tokenId: string) =>
        revokeToken({ tokenId }).pipe(Effect.catchTag("DepotNotFound", () => Effect.void));
      const active = (name: string) =>
        Api.listTokens
          .items({ query: name })
          .pipe(Stream.filter((token) => token.name === name && !token.revokedAt));
      const find = ({ name, tokenId }: AccessTokenAttrs) =>
        active(name).pipe(
          Stream.filter((token) => token.id === tokenId),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );
      const revokeOrphaned = Effect.fn(function* (name: string) {
        const tokens = yield* active(name).pipe(Stream.runCollect);
        yield* Effect.forEach(tokens, ({ id }) => revoke(id), { discard: true });
      });

      return {
        stables: ["tokenId", "name", "secret"],
        nuke: { skip: true },
        diff: ({ olds, news }) =>
          Effect.succeed(
            !isResolved(news) || !deepEqual(olds, news)
              ? ({ action: "replace" } as const)
              : undefined,
          ),
        read: Effect.fn(function* ({ id, output }) {
          if (output) return (yield* find(output)) ? output : undefined;
          const name = yield* physicalName(id);
          const token = yield* active(name).pipe(Stream.runHead);
          return Option.isSome(token) ? { name, tokenId: token.value.id } : undefined;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          if (output?.secret && (yield* find(output))) return output;
          const name = yield* physicalName(id);

          // A previous create may have reached Depot without the secret reaching state.
          yield* revokeOrphaned(name);
          const created = yield* create({
            ...news,
            name,
            repositoryScopes: [...news.repositoryScopes],
            permission:
              news.permission === "push"
                ? "REGISTRY_ACCESS_TOKEN_PERMISSION_PUSH"
                : "REGISTRY_ACCESS_TOKEN_PERMISSION_PULL",
          }).pipe(none);
          const token = yield* requireResource(created.token, "RegistryService.CreateToken");
          const secret = yield* tokenSecret(created.secret, "RegistryService.CreateToken").pipe(
            Effect.tapError(() => revoke(token.id)),
          );
          return { tokenId: token.id, name: token.name, secret };
        }),
        delete: Effect.fn(function* ({ id, output }) {
          if (output.secret) {
            if (yield* find(output)) yield* revoke(output.tokenId);
          } else {
            yield* revokeOrphaned(yield* physicalName(id));
          }
        }),
      };
    }),
  );
