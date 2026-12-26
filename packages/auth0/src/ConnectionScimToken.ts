import * as auth0 from "@distilled.cloud/auth0";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { ownedConnectionIds } from "./internal/Scim.ts";
import { toRedacted } from "./internal/Tenant.ts";
import type { Providers } from "./Providers.ts";

/** What a SCIM token lets the identity provider do. */
export type ScimTokenScope =
  | "get:users"
  | "post:users"
  | "put:users"
  | "patch:users"
  | "delete:users"
  | "get:groups"
  | "post:groups"
  | "put:groups"
  | "patch:groups"
  | "delete:groups"
  | (string & {});

export interface ConnectionScimTokenProps {
  /**
   * ID of the connection whose SCIM endpoint the token opens. Pass a
   * {@link ConnectionScimConfiguration}'s `connectionId`, so the token is
   * created after the configuration. Changing it replaces the token.
   */
  connectionId: string;
  /**
   * What the token lets the identity provider do. Changing it replaces the
   * token. When it is left out, Auth0 grants its default scopes.
   */
  scopes?: ScimTokenScope[];
  /**
   * Lifetime of the token in seconds (at least 900). Changing it replaces
   * the token.
   * @default the token never expires
   */
  tokenLifetime?: number;
}

export interface ConnectionScimTokenAttributes {
  /** ID of the connection. */
  connectionId: string;
  /** ID of the token (`tok_…`). */
  tokenId: string;
  /**
   * The bearer token to give the identity provider. Auth0 returns it only
   * when the token is created, so it is kept in state, secret.
   */
  token: Redacted.Redacted<string> | undefined;
  /** What the token lets the identity provider do. */
  scopes: string[];
  /** When the token was created (ISO 8601). */
  createdAt: string | undefined;
  /** When the token expires (ISO 8601), or `undefined` when it never does. */
  validUntil: string | undefined;
}

export type ConnectionScimToken = Resource<
  "Auth0.ConnectionScimToken",
  ConnectionScimTokenProps,
  ConnectionScimTokenAttributes,
  never,
  Providers
>;

/**
 * A bearer token an identity provider uses to call a connection's SCIM
 * endpoint (see {@link ConnectionScimConfiguration}).
 *
 * Auth0 shows the token's value once, when it is created: Alchemy keeps it
 * in state as a secret (`token`), for you to hand to the identity
 * provider. A token can't be changed, so any change replaces it (a new
 * value to hand over). A token belongs to its connection: `alchemy nuke`
 * lists it only on connections Alchemy created.
 *
 * @see https://auth0.com/docs/authenticate/protocols/scim/configure-inbound-scim
 *
 * ### Creating a token
 * **Example:** A token for the identity provider
 * ```typescript
 * const scim = yield* Auth0.ConnectionScimConfiguration("AcmeScim", {
 *   connectionId: okta.connectionId,
 * });
 * const token = yield* Auth0.ConnectionScimToken("AcmeScimToken", {
 *   connectionId: scim.connectionId,
 *   scopes: ["get:users", "post:users", "put:users", "patch:users", "delete:users"],
 * });
 * // scim.endpoint and token.token (Redacted) go to the identity provider.
 * ```
 *
 * **Example:** A token that expires after a day
 * ```typescript
 * yield* Auth0.ConnectionScimToken("TemporaryToken", {
 *   connectionId: scim.connectionId,
 *   tokenLifetime: 86_400,
 * });
 * ```
 *
 * @resource
 * @product Enterprise Connections
 */
export const ConnectionScimToken = Resource<ConnectionScimToken>("Auth0.ConnectionScimToken");

const sorted = (values: ReadonlyArray<string> | undefined) => [...(values ?? [])].sort();

/** The connection's tokens (their values are never returned); `[]` when it has no SCIM. */
const listTokens = (connectionId: string) =>
  auth0.getScimTokens({ id: connectionId }).pipe(
    Effect.map((tokens) => [...tokens]),
    // `list` walks every Alchemy-managed connection, and only enterprise
    // strategies have SCIM: a database or social one has no tokens.
    Effect.catchTag(["ScimConfigurationNotFound", "ConnectionNotFound", "ScimNotSupported"], () =>
      Effect.succeed([] as auth0.ScimTokenItem[]),
    ),
  );

const fromItem = (
  connectionId: string,
  item: auth0.ScimTokenItem,
  token: Redacted.Redacted<string> | undefined,
): ConnectionScimTokenAttributes => ({
  connectionId,
  tokenId: item.token_id ?? "",
  token,
  scopes: sorted(item.scopes),
  createdAt: item.created_at,
  validUntil: item.valid_until,
});

export const ConnectionScimTokenProvider = () =>
  Provider.succeed(ConnectionScimToken, {
    stables: ["connectionId", "tokenId", "token", "createdAt", "validUntil"],
    // Tokens hang off a connection's SCIM configuration: delete them first.
    nuke: { dependsOn: ["Auth0.ConnectionScimConfiguration", "Auth0.Connection"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined) return undefined;
      // A token can't be changed: every prop replaces it.
      if (
        !isResolved(news) ||
        news.connectionId !== olds.connectionId ||
        !deepEqual(sorted(news.scopes), sorted(olds.scopes)) ||
        news.tokenLifetime !== olds.tokenLifetime
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      // A token has no name: only the ID in state identifies it.
      if (output === undefined) return undefined;
      const tokens = yield* listTokens(output.connectionId);
      const item = tokens.find((token) => token.token_id === output.tokenId);
      return item === undefined ? undefined : fromItem(output.connectionId, item, output.token);
    }),

    list: Effect.fn(function* () {
      const owned = yield* ownedConnectionIds;
      const all: ConnectionScimTokenAttributes[] = [];
      for (const connectionId of owned) {
        const tokens = yield* listTokens(connectionId);
        for (const item of tokens) {
          if (item.token_id !== undefined) all.push(fromItem(connectionId, item, undefined));
        }
      }
      return all;
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe: the token in state, if it still exists.
      if (output !== undefined && output.connectionId === news.connectionId) {
        const tokens = yield* listTokens(output.connectionId);
        const item = tokens.find((token) => token.token_id === output.tokenId);
        if (item !== undefined) return fromItem(output.connectionId, item, output.token);
      }

      // Ensure: create it. Its value is returned this once.
      const created = yield* auth0.postScimToken({
        id: news.connectionId,
        ...(news.scopes !== undefined ? { scopes: [...new Set(news.scopes)] } : {}),
        ...(news.tokenLifetime !== undefined ? { token_lifetime: news.tokenLifetime } : {}),
      });
      return {
        connectionId: news.connectionId,
        tokenId: created.token_id ?? "",
        token: toRedacted(created.token),
        scopes: sorted(created.scopes),
        createdAt: created.created_at,
        validUntil: created.valid_until,
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 "Not Found" for a token that is already gone, and
      // `inexistent_connection` when its connection is.
      yield* auth0
        .deleteTokensByTokenId({ id: output.connectionId, tokenId: output.tokenId })
        .pipe(Effect.catchTag(["ScimTokenNotFound", "ConnectionNotFound"], () => Effect.void));
    }),
  });
