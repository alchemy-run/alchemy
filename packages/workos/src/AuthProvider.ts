import { DEFAULT_API_BASE_URL } from "@distilled.cloud/workos/Credentials";
import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const WORKOS_AUTH_PROVIDER_NAME = "WorkOS";

export type WorkOSAuthConfig = StoredAuthConfig;

/**
 * Resolved WorkOS credentials. A WorkOS API key is scoped to one
 * environment by the key itself (sk_test_... in test, sk_live_... in
 * production): the provider never switches environments, so the resolved
 * value is just the key and the API base URL it is sent to.
 */
export interface WorkOSResolvedCredentials {
  readonly type: "apiKey";
  readonly apiKey: Redacted.Redacted<string>;
  readonly apiBaseUrl: string;
  readonly source: { type: WorkOSAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const apiKey = yield* getEnvRedacted("WORKOS_API_KEY");
  if (!apiKey) {
    return yield* AuthError.make({
      message:
        "WorkOS credentials are missing. In CI set WORKOS_API_KEY; locally run `alchemy profile edit --add WorkOS`.",
    });
  }
  const apiBaseUrl =
    (yield* getEnv("WORKOS_API_URL")) ??
    (yield* getEnv("WORKOS_API_BASE_URL")) ??
    DEFAULT_API_BASE_URL;
  return {
    type: "apiKey" as const,
    apiKey,
    apiBaseUrl,
    source: { type: "env" as const },
  } satisfies WorkOSResolvedCredentials;
});

const workosAuth = makeStoredAuthProvider<WorkOSResolvedCredentials>({
  provider: WORKOS_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "apiKey",
      label: "WorkOS API Key",
      secret: true,
    },
    {
      name: "apiBaseUrl",
      label: "WorkOS API Base URL",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    type: "apiKey",
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    apiBaseUrl: storedValueText(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "WORKOS_API_KEY",
      required: true,
      secret: true,
      description: "WorkOS API key (sk_test_... or sk_live_...); the key selects the environment.",
    },
    {
      name: "WORKOS_API_URL",
      required: false,
      description: "API base URL override (default https://api.workos.com).",
    },
  ],
});

/**
 * Layer that registers the WorkOS AuthProvider into the AuthProviders
 * registry when built. Include this in the WorkOS providers() layer so
 * the alchemy CLI can discover it.
 */
export const WorkOSAuth = workosAuth.layer;

/** Schema of WorkOS's inline static values. */
export const WorkOSStoredCredentials = workosAuth.storedSchema;
export type WorkOSStoredCredentials = typeof WorkOSStoredCredentials.Type;
