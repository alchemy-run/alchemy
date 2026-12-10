import { DEFAULT_API_BASE_URL } from "@distilled.cloud/braintrust/Credentials";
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

export const BRAINTRUST_AUTH_PROVIDER_NAME = "Braintrust";

export type BraintrustAuthConfig = StoredAuthConfig;

export interface BraintrustResolvedCredentials {
  readonly type: "apiKey";
  readonly apiKey: Redacted.Redacted<string>;
  readonly apiBaseUrl: string;
  readonly orgName?: string;
  readonly source: { type: BraintrustAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const apiKey = yield* getEnvRedacted("BRAINTRUST_API_KEY");
  if (!apiKey) {
    return yield* AuthError.make({
      message: "Braintrust CI credentials not found. Set BRAINTRUST_API_KEY.",
    });
  }
  const apiBaseUrl =
    (yield* getEnv("BRAINTRUST_API_URL")) ??
    (yield* getEnv("BRAINTRUST_API_BASE_URL")) ??
    DEFAULT_API_BASE_URL;
  const orgName = yield* getEnv("BRAINTRUST_ORG_NAME");
  return {
    type: "apiKey" as const,
    apiKey,
    apiBaseUrl,
    orgName,
    source: { type: "env" as const },
  };
});

const braintrustAuth = makeStoredAuthProvider<BraintrustResolvedCredentials>({
  provider: BRAINTRUST_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "apiKey",
      label: "Braintrust API Key",
      secret: true,
    },
    {
      name: "orgName",
      label: "Braintrust Organization Name (required if in multiple orgs)",
      optional: true,
    },
    {
      name: "apiBaseUrl",
      label: "Braintrust API Base URL",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    type: "apiKey",
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    apiBaseUrl: storedValueText(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    orgName: storedValueText(values.orgName),
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "BRAINTRUST_API_KEY",
      required: true,
      secret: true,
      description: "Braintrust API key (Settings -> API keys).",
    },
    {
      name: "BRAINTRUST_ORG_NAME",
      required: false,
      description: "Organization name; required when the user belongs to multiple organizations.",
    },
    {
      name: "BRAINTRUST_API_URL",
      required: false,
      alternatives: ["BRAINTRUST_API_BASE_URL"],
      description:
        "API base URL (defaults to https://api.braintrust.dev; EU: https://api-eu.braintrust.dev).",
    },
  ],
});

/**
 * Layer that registers the Braintrust {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Include this in the Braintrust
 * `providers()` layer so the alchemy CLI can discover it.
 */
export const BraintrustAuth = braintrustAuth.layer;

/** Schema of Braintrust's inline static-token values. */
export const BraintrustStoredCredentials = braintrustAuth.storedSchema;
export type BraintrustStoredCredentials = typeof BraintrustStoredCredentials.Type;
