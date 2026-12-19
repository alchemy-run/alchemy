import { DEFAULT_BASE_URLS } from "@distilled.cloud/bunny/Credentials";
import { getEnv, getEnvRedactedRequired } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const BUNNY_AUTH_PROVIDER_NAME = "Bunny";
export const BUNNYNET_API_KEY_ENV = "BUNNYNET_API_KEY";
export const BUNNYNET_API_BASE_URL_ENV = "BUNNYNET_API_BASE_URL";

export type BunnyAuthConfig = StoredAuthConfig;

export type BunnyResolvedCredentials = {
  type: "apiKey";
  /** The account API key (dashboard > Account > API key). */
  apiKey: Redacted.Redacted<string>;
  /** Origin of the management API. */
  apiBaseUrl: string;
  source: { type: BunnyAuthConfig["method"] | "env"; details?: string };
};

const bunnyAuth = makeStoredAuthProvider<BunnyResolvedCredentials>({
  provider: BUNNY_AUTH_PROVIDER_NAME,
  fields: [
    { name: "apiKey", label: "bunny.net account API key", secret: true },
    {
      name: "apiBaseUrl",
      label: "bunny.net API endpoint",
      optional: true,
      placeholder: DEFAULT_BASE_URLS.api,
    },
  ],
  toResolved: (values) => ({
    type: "apiKey",
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    apiBaseUrl: reveal(values.apiBaseUrl) ?? DEFAULT_BASE_URLS.api,
    source: { type: "stored" },
  }),
  readEnvironment: Effect.all({
    apiKey: getEnvRedactedRequired(BUNNYNET_API_KEY_ENV),
    apiBaseUrl: getEnv(BUNNYNET_API_BASE_URL_ENV),
  }).pipe(
    Effect.map(({ apiKey, apiBaseUrl }) => ({
      type: "apiKey" as const,
      apiKey,
      apiBaseUrl: apiBaseUrl ?? DEFAULT_BASE_URLS.api,
      source: {
        type: "env" as const,
        details: apiBaseUrl
          ? `${BUNNYNET_API_KEY_ENV}, ${BUNNYNET_API_BASE_URL_ENV}`
          : BUNNYNET_API_KEY_ENV,
      },
    })),
  ),
  environment: [
    {
      name: BUNNYNET_API_KEY_ENV,
      required: true,
      secret: true,
      description: "Account API key (dashboard > Account > API key).",
    },
    {
      name: BUNNYNET_API_BASE_URL_ENV,
      required: false,
      description: "Origin of the management API, for a proxy or a test server.",
    },
  ],
});

/**
 * Layer that registers the bunny.net {@link AuthProvider} into the
 * {@link AuthProviders} registry.
 *
 * Auth is the account API key (`BUNNYNET_API_KEY`). bunny.net has no OIDC or
 * workload identity, so the key is the only way to deploy. An optional
 * `BUNNYNET_API_BASE_URL` overrides the management API origin.
 */
export const BunnyAuth = bunnyAuth.layer;

/** Schema of bunny.net's stored credential values. */
export const BunnyStoredCredentials = bunnyAuth.storedSchema;
export type BunnyStoredCredentials = typeof BunnyStoredCredentials.Type;
