import { dnsSuffix } from "@distilled.cloud/s3/rules-engine/aws-functions";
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
  if (!/^[a-z]{2,}(?:-[a-z]+)+-\d+$/.test(region))
    throw new ConfigurationError({ message: "Invalid Bedrock region" });
  return `https://bedrock-runtime.${region}.${dnsSuffix(region)}/anthropic/v1/messages`;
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
  backend: { readonly type: Backend["type"]; readonly region?: string },
) {
  const wire = Contracts.wireProvider(provider, model);
  if (backend.type === "bedrock") {
    if (provider !== "claude" || wire !== "claude")
      throw new ConfigurationError({ message: "Bedrock Messages requires a Claude model" });
    // A route by identity names no region: its binding sends to the host's own.
    if (backend.region !== undefined) bedrockEndpoint(backend.region);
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

/** `model` may be a Bedrock model or inference profile, by ID or ARN: `us.anthropic.claude-…`. */
const legacyClaude = (model: string) =>
  /^(?:(?:[a-z-]+\.)?anthropic\.)?(?:claude-)?(?:(?:haiku|sonnet|opus)-)?[34](?:[.-]|$)/i.test(
    model.trim().split("/").at(-1)!,
  );

/** Older Claude models reject system messages in the conversation: fold them into `system`. */
async function withoutConversationSystem(headers: Headers, body: BodyInit, model?: string) {
  const beta = headers.get("anthropic-beta");
  if (!beta?.includes("mid-conversation-system")) return body;
  const blocks = (value: string | unknown[]) =>
    typeof value === "string" ? [{ type: "text", text: value }] : value;
  const payload: {
    model?: string;
    system?: string | unknown[];
    messages: { role: string; content: string | unknown[] }[];
  } = await new Response(body).json();
  const encoded = () => new TextEncoder().encode(JSON.stringify(payload));
  headers.delete("content-length");
  if (!legacyClaude(model ?? payload.model ?? "")) return encoded();
  const system = payload.messages.filter((m) => m.role === "system");
  if (system.length) {
    payload.system = [...blocks(payload.system ?? []), ...system.flatMap((m) => blocks(m.content))];
    payload.messages = payload.messages.filter((m) => m.role !== "system");
  }
  const betas = beta
    .split(",")
    .filter((value) => !value.trim().startsWith("mid-conversation-system-"));
  if (betas.length) headers.set("anthropic-beta", betas.join(","));
  else headers.delete("anthropic-beta");
  return encoded();
}

interface ModelRequest {
  url: URL;
  headers: Headers;
  body: BodyInit | null | undefined;
  model?: string;
}

/**
 * The body a backend takes, however the request reaches it: by key or by
 * identity. Edits `headers` to match.
 */
async function normalized(
  wire: Contracts.WireProvider,
  backend: Backend["type"],
  headers: Headers,
  request: ModelRequest,
) {
  let body = request.body ?? undefined;
  if (body !== undefined && wire === "claude")
    body = await withoutConversationSystem(headers, body, request.model);
  if (body !== undefined && backend === "bedrock" && request.url.pathname === "/v1/messages") {
    // Bedrock checks metadata against its own pattern and refuses the SDK's session metadata.
    const { metadata: _, ...payload }: Record<string, unknown> = await new Response(body).json();
    body = new TextEncoder().encode(JSON.stringify(payload));
    headers.delete("content-length");
  }
  return body;
}

/**
 * One model request as its backend takes it with a key: where it goes, how
 * it is authorized and what it carries. Nothing when the request may not
 * leave. The embedded dispatcher and the Agent's Worker both send what this
 * answers.
 */
export async function outbound(
  wire: Contracts.WireProvider,
  backend: Backend,
  key: string,
  request: ModelRequest,
) {
  const url = destination(wire, backend, request.url);
  if (!url) return;
  const headers = new Headers(request.headers);
  authorize(headers, wire, key, backend.type);
  let body = await normalized(wire, backend.type, headers, request);
  if (body !== undefined && backend.type === "azure") {
    body = await deployed(body, backend.deployment);
    headers.delete("content-length");
  }
  return { url, headers, body };
}

/** The operations a provider binding serves, as the SDK's path names them. */
export interface Operations {
  bedrock: "messages" | "messages/count_tokens";
  azure: "responses" | "responses/compact";
}

/**
 * One model request as a provider binding takes it: the operation it names,
 * its headers without a credential, and its body. The binding addresses and
 * authorizes it with the host's identity. Nothing when the request may not
 * leave. The embedded dispatcher and an egress Worker both send what this
 * answers.
 */
export async function routed<B extends keyof Operations>(
  wire: Contracts.WireProvider,
  backend: B,
  request: ModelRequest,
) {
  if (!request.body || !destination(wire, { type: "direct" }, request.url)) return;
  if (wire !== (backend === "bedrock" ? "claude" : "codex")) return;
  const headers = new Headers(request.headers);
  for (const name of ["authorization", "x-api-key", "api-key", "content-length", "host"])
    headers.delete(name);
  const body = await normalized(wire, backend, headers, request);
  return {
    // `destination` admitted only these paths.
    path: request.url.pathname.slice("/v1/".length) as Operations[B],
    headers: Object.fromEntries(headers),
    body: new Uint8Array(await new Response(body).arrayBuffer()),
  };
}

/**
 * The answer to a model request its binding did not send. A request that can
 * never be sent (a missing name, a body the backend cannot take) is the
 * caller's error, so the SDK does not send it again.
 */
export const unsent = (failure: { readonly reason: string; readonly message: string }) => {
  const final = failure.reason === "configuration" || failure.reason === "request";
  return Response.json(
    { error: { type: final ? "invalid_request_error" : "api_error", message: failure.message } },
    { status: final ? 400 : 502 },
  );
};

/** An Azure OpenAI deployment on its account's own host. */
export function azureBackend(subdomain: string | undefined, deployment: string | undefined) {
  if (!deployment?.trim())
    throw new ConfigurationError({ message: "Azure OpenAI requires a deployment name" });
  return { type: "azure", host: azureHost(subdomain), deployment } satisfies Backend;
}

/** The backend a deployed Agent was declared with. A name it needs and lacks is an error, never a fallback. */
export function declaredBackend(
  declared: { type: Backend["type"]; region?: string },
  bindings: { AZURE_OPENAI_SUBDOMAIN?: string; AZURE_OPENAI_DEPLOYMENT?: string },
): Backend {
  if (declared.type === "azure")
    return azureBackend(bindings.AZURE_OPENAI_SUBDOMAIN, bindings.AZURE_OPENAI_DEPLOYMENT);
  if (declared.type === "bedrock") {
    bedrockEndpoint(declared.region ?? "");
    return { type: "bedrock", region: declared.region! };
  }
  return { type: "direct" };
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
