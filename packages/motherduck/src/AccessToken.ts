import * as motherduck from "@distilled.cloud/motherduck/motherduck";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

/**
 * What a token may do. `read_write` runs any query as the account.
 * `read_scaling` is read-only and runs on the account's read-scaling
 * Ducklings.
 */
export type AccessTokenType = motherduck.CreateTokenRequestTokenType;

export interface AccessTokenProps {
  /**
   * Username of the account the token signs in as, e.g. a
   * `ServiceAccount`'s `username`.
   */
  serviceAccount: string;
  /**
   * Token name, unique among the account's tokens. If omitted, a unique
   * name is generated from the stack, stage, and logical ID.
   */
  name?: string;
  /**
   * What the token may do.
   * @default "read_write"
   */
  tokenType?: AccessTokenType;
  /**
   * Lifetime in seconds, 300 to 31536000 (one year). Omit for a token that
   * never expires. A token close to its expiry is re-minted on the next
   * deploy.
   */
  ttl?: number;
}

export interface AccessTokenAttributes {
  /** Token ID. */
  id: string;
  /** Token name. */
  name: string;
  /** Username of the account the token signs in as. */
  username: string;
  /** The access token, sent as `Authorization: Bearer <token>` or as `motherduck_token`. */
  token: Redacted.Redacted<string>;
  /** When the token expires (ISO 8601), or `undefined` for a token that never expires. */
  expiresAt: string | undefined;
  /** What the token may do. */
  tokenType: AccessTokenType;
}

export type AccessToken = Resource<
  "MotherDuck.AccessToken",
  AccessTokenProps,
  AccessTokenAttributes,
  never,
  Providers
>;

/**
 * An access token of a MotherDuck account, usually a
 * {@link ServiceAccount}. An app connects with it (`md:?motherduck_token=…`)
 * or calls the REST API and MCP server with it.
 *
 * MotherDuck shows the token once, when it's created, so Alchemy stores it
 * in state as a `Redacted` value. A token can't be changed: changing a prop
 * mints a new token and revokes the old one. Destroying the resource
 * revokes the token.
 * @see https://motherduck.com/docs/key-tasks/authenticating-and-connecting-to-motherduck/authenticating-to-motherduck/
 *
 * ### Creating a Token
 * **Example:** Read-write token for a service account
 * ```typescript
 * const account = yield* MotherDuck.ServiceAccount("Reporting", {
 *   username: "reporting",
 * });
 * const token = yield* MotherDuck.AccessToken("ReportingToken", {
 *   serviceAccount: account.username,
 * });
 * ```
 *
 * **Example:** Read-scaling token
 * ```typescript
 * const token = yield* MotherDuck.AccessToken("Dashboard", {
 *   serviceAccount: account.username,
 *   tokenType: "read_scaling",
 * });
 * ```
 *
 * ### Rotating a Token
 * With a `ttl` the token expires. A deploy that finds less than an hour of
 * it left (or less than half of a `ttl` under two hours) mints a new one,
 * so deploy more often than the `ttl`.
 *
 * **Example:** Token that lives for 30 days
 * ```typescript
 * const token = yield* MotherDuck.AccessToken("Ci", {
 *   serviceAccount: account.username,
 *   ttl: 30 * 24 * 60 * 60,
 * });
 * ```
 *
 * @resource
 * @product Access Token
 */
export const AccessToken = Resource<AccessToken>("MotherDuck.AccessToken");

const tokenName = (id: string, name: string | undefined) =>
  name ? Effect.succeed(name) : createPhysicalName({ id, maxLength: 255, delimiter: "-" });

/**
 * Whether a token is close enough to its expiry to re-mint: within the
 * hour, or within half its lifetime when that is shorter.
 */
const isExpiring = Effect.fn(function* (
  output: AccessTokenAttributes | undefined,
  ttl: number | undefined,
) {
  if (output?.expiresAt === undefined) return false;
  const now = yield* Clock.currentTimeMillis;
  const window = Math.min(60 * 60, (ttl ?? Infinity) / 2) * 1000;
  return Date.parse(output.expiresAt) - now <= window;
});

export const AccessTokenProvider = () =>
  Provider.effect(
    AccessToken,
    Effect.gen(function* () {
      const observe = (username: string, name: string) =>
        motherduck
          .listTokens({ username })
          .pipe(Effect.map(({ tokens }) => tokens.find((t) => t.name === name)));

      const revoke = (username: string, tokenId: string) =>
        motherduck.deleteToken({ username, token_id: tokenId }).pipe(
          Effect.asVoid,
          // The token, or its whole account, is already gone.
          Effect.catchTag("NotFound", () => Effect.void),
        );

      return {
        stables: ["name", "username"],
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          const name = output?.name ?? (yield* tokenName(id, olds?.name));
          // A token is immutable: any change mints a new one.
          if (
            (news.name !== undefined && news.name !== name) ||
            news.serviceAccount !== olds?.serviceAccount ||
            (news.tokenType ?? "read_write") !== (olds?.tokenType ?? "read_write") ||
            news.ttl !== olds?.ttl
          ) {
            // A pinned name can't be held by two tokens of one account.
            return {
              action: "replace",
              deleteFirst:
                news.name !== undefined &&
                news.name === name &&
                news.serviceAccount === olds?.serviceAccount,
            } as const;
          }
          // An unchanged token that is about to expire is re-minted.
          if (yield* isExpiring(output, news.ttl)) return { action: "update" } as const;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          const username = output?.username ?? olds?.serviceAccount;
          if (username === undefined) return undefined;
          const name = output?.name ?? (yield* tokenName(id, olds?.name));
          const observed = yield* observe(username, name).pipe(
            Effect.catchTag("NotFound", () => Effect.undefined),
          );
          if (!observed) return undefined;
          if (output !== undefined && output.id === observed.id) return output;
          // The generation a delete-first replacement is about to revoke.
          if (previous !== undefined && previous.id === observed.id) return previous;
          // The secret is only revealed at creation, so a token we have no
          // state for can't be adopted with its value: reconcile re-mints.
          return Unowned({
            id: observed.id,
            name,
            username,
            token: Redacted.make(""),
            expiresAt: observed.expire_at,
            tokenType: observed.token_type,
          });
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const username = news.serviceAccount;
          const name = output?.name ?? (yield* tokenName(id, news.name));

          // Observe
          const observed = yield* observe(username, name);
          if (
            observed &&
            output &&
            output.id === observed.id &&
            Redacted.value(output.token) !== "" &&
            !(yield* isExpiring(output, news.ttl))
          ) {
            return output;
          }

          // Ensure: a token we hold no secret for (a lost create, or an
          // adoption) or one about to expire is revoked and re-minted.
          if (observed) {
            yield* session.note(`Re-minting access token ${name}...`);
            yield* revoke(username, observed.id);
          }
          const created = yield* motherduck.createToken({
            username,
            name,
            token_type: news.tokenType,
            ttl: news.ttl,
          });
          return {
            id: created.id,
            name,
            username,
            token: typeof created.token === "string" ? Redacted.make(created.token) : created.token,
            expiresAt: created.expire_at,
            tokenType: created.token_type,
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* revoke(output.username, output.id);
        }),
      };
    }),
  );
