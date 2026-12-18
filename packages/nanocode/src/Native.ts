import type { List, Stored } from "@alchemy.run/ai/Middleware";
import type { ModelClass, ModelOptions } from "@alchemy.run/ai/Model";
import { reveal } from "alchemy/Util/Redaction";
import { LanguageModel } from "effect/ai";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { Contracts } from "nanocode-ts";
import { authorize, bedrockEndpoint, credentialName } from "./internal/endpoints.ts";
import { contextWindow } from "./Models.ts";
import { failure } from "./Runtime.ts";

export interface SessionIdentity {
  readonly name: string;
  readonly id: string;
  readonly acting: Stored | undefined;
}

export class ToolSession extends Context.Service<ToolSession, SessionIdentity>()(
  "Nanocode.ToolSession",
) {}

/** Read the owning session while building an MCP connection or running a tool. */
export const currentSession = Effect.serviceOption(ToolSession).pipe(
  Effect.flatMap((session) =>
    session._tag === "Some"
      ? Effect.succeed(session.value)
      : Effect.die(new Error("No active Nanocode session")),
  ),
);

type Dispatch = Contracts.RuntimeOptions["dispatch"];
type Configuration = Omit<
  Contracts.AgentConfiguration,
  "session_id" | "scope" | "tools" | "instructions" | "endpoint" | "subscription"
>;

interface NativeServices {
  /** Create model socket and discovery hosts for this session. Keep authenticated caches scoped to the caller. */
  readonly services?: (
    session: SessionIdentity,
  ) => Pick<Contracts.RuntimeOptions, "socket" | "mcp">;
}
export type NativeOptions = Configuration &
  NativeServices & {
    readonly provider: Contracts.ModelProvider;
    readonly model: string;
  } & (
    | {
        readonly apiKey: Redacted.Redacted<string>;
        /** Send Claude Messages to this AWS region using a Bedrock API key. */
        readonly bedrockRegion?: string;
        readonly fetch?: (request: Request) => Promise<Response>;
        readonly dispatch?: never;
      }
    | {
        readonly apiKey?: never;
        readonly dispatch: Dispatch;
        readonly endpoint?: string;
        readonly subscription?: boolean;
      }
  );

function authenticated(
  origin: string,
  wire: Contracts.WireProvider,
  model: string,
  key: Redacted.Redacted<string>,
  servers: Contracts.AgentConfiguration["mcp_servers"],
  send: (request: Request) => Promise<Response> = fetch,
): Dispatch {
  const mcp = new Set(servers?.map(({ url }) => new URL(url).href));
  const legacyClaude =
    wire === "claude" &&
    /^(?:claude-)?(?:(?:haiku|sonnet|opus)-)?[34](?:[.-]|$)/i.test(model.trim().split("/").at(-1)!);
  return async (request, signal) => {
    const url = new URL(request.endpoint);
    const modelRequest = request.provider !== null;
    if (modelRequest ? request.method !== "POST" || url.origin !== origin : !mcp.has(url.href))
      throw new Error("Unexpected Nanocode destination");
    const headers = new Headers(request.headers);
    if (modelRequest) authorize(headers, wire, reveal(key));
    let body = request.body instanceof Uint8Array ? request.body.slice() : request.body;
    const beta = headers.get("anthropic-beta");
    if (modelRequest && legacyClaude && beta?.includes("mid-conversation-system")) {
      // Older Claude models reject system messages in the conversation.
      const blocks = (value: string | unknown[]) =>
        typeof value === "string" ? [{ type: "text", text: value }] : value;
      const payload: {
        system?: string | unknown[];
        messages: { role: string; content: string | unknown[] }[];
      } = await new Response(body).json();
      const system = payload.messages.filter((m) => m.role === "system");
      if (system.length) {
        payload.system = [
          ...blocks(payload.system ?? []),
          ...system.flatMap((m) => blocks(m.content)),
        ];
        payload.messages = payload.messages.filter((m) => m.role !== "system");
      }
      body = new TextEncoder().encode(JSON.stringify(payload));
      headers.delete("content-length");
      const betas = beta
        .split(",")
        .filter((value) => !value.trim().startsWith("mid-conversation-system-"));
      if (betas.length) headers.set("anthropic-beta", betas.join(","));
      else headers.delete("anthropic-beta");
    }
    const init = {
      method: request.method,
      headers,
      signal,
      redirect: "manual" as const,
      duplex: "half",
      body: request.method === "GET" || request.method === "HEAD" ? undefined : body,
    };
    const response = await send(new Request(url, init));
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error("Unexpected Nanocode redirect");
    }
    return response;
  };
}

export class Native implements ModelOptions {
  readonly config: Omit<Contracts.AgentConfiguration, "scope" | "session_id">;
  readonly dispatch: Dispatch;
  readonly images = true;
  readonly contextWindow: number | undefined;
  readonly identity: { provider: Contracts.ModelProvider; model: string };
  readonly services: NativeServices["services"];
  constructor({ services, ...options }: NativeOptions) {
    this.services = services;
    const { provider, model } = options;
    this.identity = { provider, model };
    this.contextWindow = contextWindow(provider, model);
    const wire = Contracts.wireProvider(provider, model);
    const region = options.dispatch ? undefined : options.bedrockRegion;
    if (region !== undefined && (provider !== "claude" || wire !== "claude"))
      throw new Error("Bedrock Messages requires a Claude model");
    const endpoint =
      region !== undefined
        ? bedrockEndpoint(region)
        : wire === "antigravity"
          ? "https://generativelanguage.googleapis.com"
          : wire === "codex"
            ? "https://api.openai.com/v1" + (provider === "claude" ? "/responses" : "")
            : "https://api.anthropic.com/v1" + (provider === "codex" ? "" : "/messages");
    const defaults = {
      ...(region !== undefined ? { max_tokens: 8192 } : {}),
      endpoint,
      subscription: false,
      ...(provider === "antigravity" ? { google: { auth: "api_key" as const } } : {}),
    };
    if (options.dispatch) {
      const { dispatch, ...config } = options;
      this.config = { ...defaults, ...config };
      this.dispatch = dispatch;
    } else {
      const { apiKey, fetch, bedrockRegion: _, ...config } = options;
      this.config = { ...defaults, ...config };
      this.dispatch = authenticated(
        new URL(endpoint).origin,
        wire,
        model,
        apiKey,
        config.mcp_servers,
        fetch,
      );
    }
  }
}

/** Back an AI.Model with Nanocode's native protocol and the model's usual middleware. */
export const nativeModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  options: NativeOptions,
) =>
  tag.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      Effect.fail(failure("A native Nanocode model requires the Nanocode harness")),
    ),
    new Native(options),
  );

export type ConfiguredModelOptions = Omit<
  Extract<NativeOptions, { apiKey: Redacted.Redacted<string> }>,
  "apiKey"
> & {
  readonly apiKey?: Config.Config<Redacted.Redacted<string>>;
};

/** Resolve the provider key through Effect Config when the model layer is built. */
export const configuredModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  options: ConfiguredModelOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { apiKey, ...settings } = options;
      const key = yield* (
        apiKey ??
        Config.Redacted(credentialName(options.provider, options.model, options.bedrockRegion))
      );
      return nativeModel(tag, { ...settings, apiKey: key });
    }),
  );
