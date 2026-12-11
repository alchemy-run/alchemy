import { DEFAULT_API_URL } from "@distilled.cloud/motherduck/Credentials";
import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/**
 * Canonical name registered in the AuthProviders registry. Use this key to
 * look up the MotherDuck AuthProvider from inside provider Layers.
 */
export const MOTHERDUCK_AUTH_PROVIDER_NAME = "MotherDuck";

export type MotherDuckAuthConfig = StoredAuthConfig;

/**
 * Resolved MotherDuck credentials.
 *
 * MotherDuck authenticates deploys with access tokens only. It signs no
 * workload identity and has no OAuth flow for machines, so a token is the
 * one path. Use a service account's token: what a token can list and change
 * is scoped to the identity that owns it.
 */
export interface MotherDuckResolvedCredentials {
  type: "accessToken";
  accessToken: Redacted.Redacted<string>;
  apiBaseUrl: string;
  source: { type: MotherDuckAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const primary = yield* getEnvRedacted("MOTHERDUCK_TOKEN");
  const alternative = yield* getEnvRedacted("MOTHERDUCK_ACCESS_TOKEN");
  const token = primary ?? alternative;
  if (token === undefined || Redacted.value(token).trim().length === 0) {
    return yield* AuthError.make({
      message:
        "MotherDuck CI credentials not found. Set MOTHERDUCK_TOKEN or MOTHERDUCK_ACCESS_TOKEN.",
    });
  }
  return {
    type: "accessToken" as const,
    accessToken: Redacted.make(Redacted.value(token).trim()),
    apiBaseUrl: (yield* getEnv("MOTHERDUCK_API_BASE_URL")) ?? DEFAULT_API_URL,
    source: {
      type: "env" as const,
      details: primary === undefined ? "MOTHERDUCK_ACCESS_TOKEN" : "MOTHERDUCK_TOKEN",
    },
  } satisfies MotherDuckResolvedCredentials;
});

const motherDuckAuth = makeStoredAuthProvider<MotherDuckResolvedCredentials>({
  provider: MOTHERDUCK_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "accessToken",
      label: "MotherDuck Access Token",
      description:
        "Create one under Settings → Access Tokens. Managing service accounts needs an Admin's token.",
      secret: true,
      validate: (value) => (value.trim().length === 0 ? "Required" : undefined),
    },
  ],
  toResolved: (values, source) => ({
    type: "accessToken",
    accessToken: storedSecret(values.accessToken) ?? Redacted.make(""),
    apiBaseUrl: DEFAULT_API_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "MOTHERDUCK_TOKEN",
      required: true,
      secret: true,
      alternatives: ["MOTHERDUCK_ACCESS_TOKEN"],
      description: "MotherDuck access token.",
    },
    {
      name: "MOTHERDUCK_API_BASE_URL",
      required: false,
      description: "API base URL override.",
    },
  ],
});

/**
 * Layer that registers the MotherDuck AuthProvider into the AuthProviders
 * registry when built. Included in `MotherDuck.providers()` so the alchemy CLI
 * (`alchemy profile edit`) can configure it.
 */
export const MotherDuckAuth = motherDuckAuth.layer;

/** Schema of MotherDuck's inline access-token values. */
export const MotherDuckStoredCredentials = motherDuckAuth.storedSchema;
export type MotherDuckStoredCredentials = typeof MotherDuckStoredCredentials.Type;
