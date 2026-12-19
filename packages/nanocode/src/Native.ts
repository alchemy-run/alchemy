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
import { backendOf, type Egress, type KeyedEgress } from "./Egress.ts";
import {
  authorize,
  type Backend,
  checkBackend,
  credentialName,
  deployed,
  destination,
} from "./internal/endpoints.ts";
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
        /** Where model requests go, and the key they carry. */
        readonly egress: KeyedEgress;
        readonly fetch?: (request: Request) => Promise<Response>;
        readonly dispatch?: never;
      }
    | {
        readonly egress?: never;
        readonly dispatch: Dispatch;
        readonly endpoint?: string;
        readonly subscription?: boolean;
      }
  );

function authenticated(
  backend: Backend,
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
    const asked = new URL(request.endpoint);
    const modelRequest = request.provider !== null;
    const url = modelRequest
      ? request.method === "POST"
        ? destination(wire, backend, asked)
        : undefined
      : mcp.has(asked.href)
        ? asked
        : undefined;
    if (!url) throw new Error("Unexpected Nanocode destination");
    const headers = new Headers(request.headers);
    if (modelRequest) authorize(headers, wire, reveal(key), backend.type);
    let body = request.body instanceof Uint8Array ? request.body.slice() : request.body;
    if (modelRequest && backend.type === "azure" && body != null) {
      body = await deployed(body, backend.deployment);
      headers.delete("content-length");
    }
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
    const backend: Backend = options.dispatch ? { type: "direct" } : backendOf(options.egress);
    checkBackend(provider, model, backend);
    // The SDK addresses the provider's own API. `authenticated` sends it to the backend.
    const endpoint =
      wire === "antigravity"
        ? "https://generativelanguage.googleapis.com"
        : wire === "codex"
          ? "https://api.openai.com/v1" + (provider === "claude" ? "/responses" : "")
          : "https://api.anthropic.com/v1" + (provider === "codex" ? "" : "/messages");
    const defaults = {
      ...(backend.type === "bedrock" ? { max_tokens: 8192 } : {}),
      endpoint,
      subscription: false,
      ...(provider === "antigravity" ? { google: { auth: "api_key" as const } } : {}),
    };
    if (options.dispatch) {
      const { dispatch, ...config } = options;
      this.config = { ...defaults, ...config };
      this.dispatch = dispatch;
    } else {
      const { egress, fetch, ...config } = options;
      this.config = { ...defaults, ...config };
      this.dispatch = authenticated(backend, wire, model, egress.apiKey, config.mcp_servers, fetch);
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
  Extract<NativeOptions, { egress: KeyedEgress }>,
  "egress"
> & {
  /**
   * Where model requests go.
   * @default the provider's own API
   */
  readonly egress?: Egress;
};

/** Build a native model whose key, when its egress names none, is read through Effect Config. */
export const configuredModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  options: ConfiguredModelOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { egress = { type: "direct" }, ...settings } = options;
      const apiKey =
        egress.apiKey ??
        (yield* Config.Redacted(credentialName(options.provider, options.model, egress.type)));
      return nativeModel(tag, { ...settings, egress: { ...egress, apiKey } });
    }),
  );
