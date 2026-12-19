import {
  DEFAULT_ANTHROPIC_VERSION,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/anthropic/Credentials";
import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

export const ANTHROPIC_AUTH_PROVIDER_NAME = "Anthropic";

export type AnthropicAuthConfig = StoredAuthConfig;

/**
 * Resolved Claude Platform credentials. The API has two kinds of key, and a
 * profile may hold either or both:
 *
 * - `apiKey` (`sk-ant-api…`) belongs to one workspace and manages what lives
 *   in it: agents, environments, vaults, memory stores, skills and files.
 * - `adminApiKey` (`sk-ant-admin…`) manages the organization: workspaces,
 *   members, invites and rate limits.
 * - `authToken` (`sk-ant-oat01-…`) is an OAuth access token with the
 *   `org:admin` scope. Service accounts, federation, telemetry destinations
 *   and MCP tunnels take nothing else. It is short-lived: in CI, set
 *   `ANTHROPIC_AUTH_TOKEN` from a fresh sign-in or a federation exchange.
 */
export interface AnthropicResolvedCredentials {
  apiKey: Redacted.Redacted<string> | undefined;
  adminApiKey: Redacted.Redacted<string> | undefined;
  authToken: Redacted.Redacted<string> | undefined;
  apiBaseUrl: string;
  version: string;
  source: { type: AnthropicAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const apiKey = yield* getEnvRedacted("ANTHROPIC_API_KEY");
  const adminApiKey = yield* getEnvRedacted("ANTHROPIC_ADMIN_API_KEY");
  const authToken = yield* getEnvRedacted("ANTHROPIC_AUTH_TOKEN");
  if (apiKey === undefined && adminApiKey === undefined && authToken === undefined) {
    return yield* AuthError.make({
      message:
        "Anthropic CI credentials not found. Set ANTHROPIC_API_KEY, ANTHROPIC_ADMIN_API_KEY, ANTHROPIC_AUTH_TOKEN, or several of them.",
    });
  }
  const apiBaseUrl = yield* getEnv("ANTHROPIC_BASE_URL");
  const version = yield* getEnv("ANTHROPIC_VERSION");
  return {
    apiKey,
    adminApiKey,
    authToken,
    apiBaseUrl: apiBaseUrl ?? DEFAULT_API_BASE_URL,
    version: version ?? DEFAULT_ANTHROPIC_VERSION,
    source: { type: "env" as const },
  } satisfies AnthropicResolvedCredentials;
});

const anthropicAuth = makeStoredAuthProvider<AnthropicResolvedCredentials>({
  provider: ANTHROPIC_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "apiKey",
      label: "Claude API key (sk-ant-api…)",
      description: "Manages agents, environments, vaults, memory stores and skills in a workspace.",
      secret: true,
      optional: true,
    },
    {
      name: "adminApiKey",
      label: "Admin API key (sk-ant-admin…)",
      description: "Manages workspaces, members, service accounts, groups and federation.",
      secret: true,
      optional: true,
    },
    {
      name: "authToken",
      label: "OAuth access token (sk-ant-oat01-…)",
      description:
        "Manages service accounts, federation, telemetry destinations and MCP tunnels. From `ant auth print-credentials --profile admin --access-token` after `ant auth login --profile admin --admin`. Short-lived.",
      secret: true,
      optional: true,
    },
    {
      name: "apiBaseUrl",
      label: "API base URL",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    apiKey: storedSecret(values.apiKey),
    adminApiKey: storedSecret(values.adminApiKey),
    authToken: storedSecret(values.authToken),
    apiBaseUrl: reveal(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    version: DEFAULT_ANTHROPIC_VERSION,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "ANTHROPIC_API_KEY",
      required: true,
      secret: true,
      alternatives: ["ANTHROPIC_ADMIN_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
      description: "Claude API key of the workspace to deploy into.",
    },
    {
      name: "ANTHROPIC_ADMIN_API_KEY",
      required: false,
      secret: true,
      description: "Admin API key, for organization resources.",
    },
    {
      name: "ANTHROPIC_AUTH_TOKEN",
      required: false,
      secret: true,
      description:
        "OAuth access token with the org:admin scope, for service accounts, federation, telemetry destinations and MCP tunnels.",
    },
    {
      name: "ANTHROPIC_BASE_URL",
      required: false,
      description: "API base URL.",
    },
    {
      name: "ANTHROPIC_VERSION",
      required: false,
      description: "The anthropic-version header to send.",
    },
  ],
});

/**
 * Layer that registers the Anthropic AuthProvider, so `alchemy profile edit
 * --add Anthropic` can configure it.
 */
export const AnthropicAuth = anthropicAuth.layer;

/** Schema of Anthropic's stored profile values. */
export const AnthropicStoredCredentials = anthropicAuth.storedSchema;
export type AnthropicStoredCredentials = typeof AnthropicStoredCredentials.Type;
