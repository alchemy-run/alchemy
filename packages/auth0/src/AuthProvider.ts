import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const AUTH0_AUTH_PROVIDER_NAME = "Auth0";

export type Auth0AuthConfig = StoredAuthConfig;

/**
 * Resolved Auth0 credentials: a tenant domain and a Machine to Machine
 * application's client ID and secret. {@link fromAuthProvider} exchanges
 * them for a Management API token with the client-credentials grant.
 */
export interface Auth0ResolvedCredentials {
  readonly domain: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly source: { readonly type: Auth0AuthConfig["method"] | "env"; readonly details?: string };
}

/** A host name, with or without `https://`: the Management API lives at `https://{domain}/api/v2`. */
const validateDomain = (value: string) =>
  /^(https?:\/\/)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\/?$/.test(value.trim())
    ? undefined
    : "Enter the tenant domain, e.g. your-tenant.eu.auth0.com";

const readEnvironment = Effect.gen(function* () {
  const domain = yield* getEnv("AUTH0_DOMAIN");
  const clientId = yield* getEnv("AUTH0_CLIENT_ID");
  const clientSecret = yield* getEnvRedacted("AUTH0_CLIENT_SECRET");
  if (!domain || !clientId || !clientSecret) {
    return yield* AuthError.make({
      message:
        "Auth0 CI credentials not found. Set AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_CLIENT_SECRET.",
    });
  }
  return {
    domain,
    clientId,
    clientSecret,
    source: { type: "env" as const },
  } satisfies Auth0ResolvedCredentials;
});

const auth0Auth = makeStoredAuthProvider<Auth0ResolvedCredentials>({
  provider: AUTH0_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "domain",
      label: "Auth0 tenant domain",
      description:
        "The Domain of the Machine to Machine application, under Applications → your app → Settings.",
      placeholder: "your-tenant.eu.auth0.com",
      validate: validateDomain,
    },
    {
      name: "clientId",
      label: "Auth0 Machine to Machine client ID",
      description:
        "An application authorized for the Auth0 Management API, see https://alchemy.run/auth0/setup",
    },
    {
      name: "clientSecret",
      label: "Auth0 Machine to Machine client secret",
      secret: true,
    },
  ],
  toResolved: (values, source) => ({
    domain: (reveal(values.domain) ?? "").trim(),
    clientId: reveal(values.clientId) ?? "",
    clientSecret: storedSecret(values.clientSecret) ?? Redacted.make(""),
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "AUTH0_DOMAIN",
      required: true,
      description: "Tenant domain, e.g. your-tenant.eu.auth0.com.",
    },
    {
      name: "AUTH0_CLIENT_ID",
      required: true,
      description:
        "Client ID of a Machine to Machine application authorized for the Management API.",
    },
    {
      name: "AUTH0_CLIENT_SECRET",
      required: true,
      secret: true,
      description: "Client secret of that application.",
    },
  ],
});

/**
 * Layer that registers the Auth0 {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Include this in the Auth0
 * `providers()` layer so the alchemy CLI can discover it.
 */
export const Auth0Auth = auth0Auth.layer;

/** Schema of Auth0's stored profile values. */
export const Auth0StoredCredentials = auth0Auth.storedSchema;
export type Auth0StoredCredentials = typeof Auth0StoredCredentials.Type;
