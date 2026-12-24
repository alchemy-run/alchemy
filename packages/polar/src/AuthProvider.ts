import { DEFAULT_API_BASE_URL } from "@distilled.cloud/polar/Credentials";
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

export const POLAR_AUTH_PROVIDER_NAME = "Polar";
export const POLAR_ACCESS_TOKEN_ENV = "POLAR_ACCESS_TOKEN";
export const POLAR_SERVER_ENV = "POLAR_SERVER";
export const POLAR_API_BASE_URL_ENV = "POLAR_API_BASE_URL";

/** Base URL of Polar's sandbox environment. */
export const SANDBOX_API_BASE_URL = "https://sandbox-api.polar.sh";

/**
 * Which Polar environment a token belongs to. Polar's sandbox is a separate
 * deployment with its own organizations and tokens, so a sandbox token is
 * rejected by production and the other way around.
 */
export type PolarServer = "production" | "sandbox";

export type PolarAuthConfig = StoredAuthConfig;

export type PolarResolvedCredentials = {
  type: "accessToken";
  accessToken: Redacted.Redacted<string>;
  apiBaseUrl: string;
  source: { type: PolarAuthConfig["method"] | "env"; details?: string };
};

/** Resolve the API base URL from an explicit URL, then the server name. */
export const apiBaseUrlOf = (server: string | undefined, apiBaseUrl: string | undefined) =>
  apiBaseUrl ?? (server === "sandbox" ? SANDBOX_API_BASE_URL : DEFAULT_API_BASE_URL);

const readEnvironment = Effect.gen(function* () {
  const accessToken =
    (yield* getEnvRedacted(POLAR_ACCESS_TOKEN_ENV)) ?? (yield* getEnvRedacted("POLAR_API_KEY"));
  if (!accessToken) {
    return yield* AuthError.make({
      message: `Polar CI credentials not found. Set ${POLAR_ACCESS_TOKEN_ENV}.`,
    });
  }
  const server = yield* getEnv(POLAR_SERVER_ENV);
  const apiBaseUrl = yield* getEnv(POLAR_API_BASE_URL_ENV);
  return {
    type: "accessToken" as const,
    accessToken,
    apiBaseUrl: apiBaseUrlOf(server, apiBaseUrl),
    source: { type: "env" as const, details: POLAR_ACCESS_TOKEN_ENV },
  };
});

const polarAuth = makeStoredAuthProvider<PolarResolvedCredentials>({
  provider: POLAR_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "accessToken",
      label: "Polar Organization Access Token",
      secret: true,
    },
    {
      name: "server",
      label: "Polar environment (production or sandbox)",
      optional: true,
      placeholder: "production",
    },
    {
      name: "apiBaseUrl",
      label: "Polar API base URL (overrides the environment)",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    type: "accessToken",
    accessToken: storedSecret(values.accessToken) ?? Redacted.make(""),
    apiBaseUrl: apiBaseUrlOf(reveal(values.server), reveal(values.apiBaseUrl)),
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: POLAR_ACCESS_TOKEN_ENV,
      required: true,
      secret: true,
      alternatives: ["POLAR_API_KEY"],
      description: "Organization access token.",
    },
    {
      name: POLAR_SERVER_ENV,
      required: false,
      description: "`sandbox` to target sandbox-api.polar.sh; defaults to production.",
    },
    {
      name: POLAR_API_BASE_URL_ENV,
      required: false,
      description: "API base URL; overrides POLAR_SERVER.",
    },
  ],
});

/**
 * Layer that registers the Polar {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Included in the Polar
 * `providers()` layer so `alchemy profile edit` can configure it.
 */
export const PolarAuth = polarAuth.layer;

/** Schema of Polar's stored profile values. */
export const PolarStoredCredentials = polarAuth.storedSchema;
export type PolarStoredCredentials = typeof PolarStoredCredentials.Type;
