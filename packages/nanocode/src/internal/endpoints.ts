import { Contracts } from "nanocode-ts";

export function credentialName(
  provider: Contracts.ModelProvider,
  model: string,
  bedrockRegion?: string,
) {
  if (bedrockRegion !== undefined) return "AWS_BEARER_TOKEN_BEDROCK";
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
  if (!/^[a-z]{2}-[a-z]+-\d+$/.test(region)) throw new Error("Invalid Bedrock region");
  return `https://bedrock-runtime.${region}.amazonaws.com/anthropic/v1/messages`;
}

export function authorize(headers: Headers, wire: Contracts.WireProvider, key: string) {
  headers.delete("authorization");
  headers.delete("x-api-key");
  headers.delete("x-goog-api-key");
  if (wire === "claude") {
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
