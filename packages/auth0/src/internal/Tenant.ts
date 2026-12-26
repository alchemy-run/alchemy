import { Credentials } from "@distilled.cloud/auth0/Credentials";
import { unwrapRedactedDeep } from "@distilled.cloud/core/protocol-rest";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** The tenant the deploy's credentials reach. */
export interface Tenant {
  /** Tenant domain, e.g. `my-tenant.eu.auth0.com`. */
  readonly domain: string;
  /**
   * Client ID of the Machine to Machine application the deploy authenticates
   * as, read from the token's `sub` claim (`<client_id>@clients`), or
   * `undefined` for a token that names no client.
   */
  readonly clientId: string | undefined;
  /** The Management API's identifier (`https://<domain>/api/v2/`). */
  readonly managementAudience: string;
}

const hostOf = (domain: string): string => domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");

const subjectClientId = (token: string): string | undefined => {
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sub?: unknown;
      azp?: unknown;
    };
    if (typeof claims.sub === "string" && claims.sub.endsWith("@clients")) {
      return claims.sub.slice(0, -"@clients".length);
    }
    return typeof claims.azp === "string" ? claims.azp : undefined;
  } catch {
    // An opaque (non-JWT) token names no client.
    return undefined;
  }
};

/** Resolve the tenant from the deploy's Management API credentials. */
export const currentTenant = Effect.gen(function* () {
  const resolve = yield* Credentials;
  const config = yield* resolve;
  const token = Redacted.isRedacted(config.token)
    ? String(unwrapRedactedDeep(config.token))
    : String(config.token);
  const domain = hostOf(config.domain);
  const clientId = yield* Effect.sync(() => subjectClientId(token));
  return {
    domain,
    clientId,
    managementAudience: `https://${domain}/api/v2/`,
  } satisfies Tenant;
});

/**
 * Alchemy refused to change or delete an Auth0 object it must never touch:
 * the deploy's own Machine to Machine application or its Management API
 * grant, the global "All Applications" client, or a system resource server
 * such as the Management API itself.
 */
export class ProtectedAuth0Object extends Data.TaggedError("Auth0.ProtectedObject")<{
  readonly message: string;
}> {}

/**
 * Wrap a secret distilled returned in this package's `Redacted`. Distilled
 * and alchemy can resolve different `effect` copies, so a distilled
 * `Redacted` is unwrapped before it is wrapped again for state encoding.
 */
export const toRedacted = (
  secret: string | Redacted.Redacted<string> | null | undefined,
): Redacted.Redacted<string> | undefined => {
  if (secret === undefined || secret === null) return undefined;
  if (typeof secret === "string") return Redacted.make(secret);
  const unwrapped = unwrapRedactedDeep(secret);
  return typeof unwrapped === "string" ? Redacted.make(unwrapped) : undefined;
};
