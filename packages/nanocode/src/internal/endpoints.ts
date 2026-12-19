import { Contracts } from "nanocode-ts";
import { ConfigurationError } from "../ConfigurationError.ts";

/** Where model requests go once they leave the host, with every name resolved. */
export type Backend =
  | { readonly type: "direct" }
  | { readonly type: "bedrock"; readonly region: string }
  | { readonly type: "azure"; readonly host: string; readonly deployment: string };

/** The variable a backend's API key is read from when none is given. */
export function credentialName(
  provider: Contracts.ModelProvider,
  model: string,
  backend: Backend["type"] = "direct",
) {
  if (backend === "bedrock") return "AWS_BEARER_TOKEN_BEDROCK";
  if (backend === "azure") return "AZURE_OPENAI_API_KEY";
  switch (Contracts.wireProvider(provider, model)) {
    case "claude":
      return "ANTHROPIC_API_KEY";
    case "codex":
      return "OPENAI_API_KEY";
    case "antigravity":
      return "GEMINI_API_KEY";
  }
}

export function bedrockEndpoint(region: string) {
  if (!/^[a-z]{2}-[a-z]+-\d+$/.test(region))
    throw new ConfigurationError({ message: "Invalid Bedrock region" });
  return `https://bedrock-runtime.${region}.amazonaws.com/anthropic/v1/messages`;
}

/** The Azure OpenAI host of an account's custom subdomain. */
export function azureHost(subdomain: string | undefined) {
  if (!subdomain || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(subdomain))
    throw new ConfigurationError({
      message: "Azure OpenAI requires an account with a custom subdomain",
    });
  return `${subdomain.toLowerCase()}.openai.azure.com`;
}

/** Fail when a backend cannot serve the model's wire protocol. */
export function checkBackend(
  provider: Contracts.ModelProvider,
  model: string,
  backend:
    | { readonly type: "direct" | "azure" }
    | { readonly type: "bedrock"; readonly region: string },
) {
  const wire = Contracts.wireProvider(provider, model);
  if (backend.type === "bedrock") {
    if (provider !== "claude" || wire !== "claude")
      throw new ConfigurationError({ message: "Bedrock Messages requires a Claude model" });
    bedrockEndpoint(backend.region);
  }
  if (backend.type === "azure" && wire !== "codex")
    throw new ConfigurationError({ message: "Azure OpenAI requires a model on the Responses API" });
}

/**
 * The SDK addresses every model request to the provider's own API. Answer the
 * URL it takes on this backend, or nothing when the request may not leave.
 */
export function destination(wire: Contracts.WireProvider, backend: Backend, url: URL) {
  const known =
    wire === "claude"
      ? url.origin === "https://api.anthropic.com" &&
        ["/v1/messages", "/v1/messages/count_tokens"].includes(url.pathname)
      : wire === "codex"
        ? url.origin === "https://api.openai.com" &&
          ["/v1/responses", "/v1/responses/compact"].includes(url.pathname)
        : !!geminiModel(url);
  if (!known) return;
  if (backend.type === "bedrock")
    return new URL(
      bedrockEndpoint(backend.region) + url.pathname.slice("/v1/messages".length) + url.search,
    );
  if (backend.type === "azure")
    return new URL(`https://${backend.host}/openai${url.pathname}${url.search}`);
  return url;
}

/** Azure names a deployment where OpenAI names a model. */
export async function deployed(body: BodyInit, deployment: string) {
  const payload: object = await new Response(body).json();
  return new TextEncoder().encode(JSON.stringify({ ...payload, model: deployment }));
}

export function authorize(
  headers: Headers,
  wire: Contracts.WireProvider,
  key: string,
  backend: Backend["type"] = "direct",
) {
  headers.delete("authorization");
  headers.delete("x-api-key");
  headers.delete("x-goog-api-key");
  headers.delete("api-key");
  if (backend === "azure") headers.set("api-key", key);
  else if (wire === "claude") {
    headers.set("x-api-key", key);
    if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
  } else if (wire === "codex") headers.set("authorization", "Bearer " + key);
  else headers.set("x-goog-api-key", key);
}

export function geminiModel(url: URL) {
  if (url.origin !== "https://generativelanguage.googleapis.com") return;
  const match = /^\/v1(?:beta)?\/models\/([^/:]+):(?:streamGenerateContent|generateContent)$/.exec(
    url.pathname,
  );
  return match && decodeURIComponent(match[1]!);
}

export const httpsOnly = () =>
  Response.json(
    { error: { type: "invalid_request_error", message: "Use HTTPS for model requests" } },
    { status: 426 },
  );
