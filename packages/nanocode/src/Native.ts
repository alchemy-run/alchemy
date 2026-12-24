import type { List, Stored } from "@alchemy.run/ai/Middleware";
import type { ModelClass, ModelOptions } from "@alchemy.run/ai/Model";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { reveal } from "alchemy/Util/Redaction";
import { LanguageModel } from "effect/ai";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { Contracts } from "nanocode-ts";
import {
  backendOf,
  type BedrockMessages,
  byIdentity,
  type Egress,
  type IdentityEgress,
  type KeyedEgress,
} from "./Egress.ts";
import { checkBackend, credentialName, outbound, routed, unsent } from "./internal/endpoints.ts";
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
        /** Where model requests go, authorized by the host's identity. */
        readonly egress: IdentityEgress;
        readonly fetch?: never;
        readonly dispatch?: never;
      }
    | {
        readonly egress?: never;
        readonly dispatch: Dispatch;
        readonly endpoint?: string;
        readonly subscription?: boolean;
      }
  );

interface Outgoing {
  url: URL;
  headers: Headers;
  body: BodyInit | null | undefined;
  model: string;
}
/** Send one model request to its backend. Nothing when the request may not leave. */
type Route = (request: Outgoing, signal: AbortSignal) => Promise<Response | undefined>;

type Send = (request: Request) => Promise<Response>;

const keyed = (egress: KeyedEgress, wire: Contracts.WireProvider, send: Send): Route => {
  const backend = backendOf(egress);
  return async (request, signal) => {
    const out = await outbound(wire, backend, reveal(egress.apiKey), request);
    return (
      out &&
      send(
        new Request(out.url, {
          method: "POST",
          headers: out.headers,
          signal,
          redirect: "manual",
          duplex: "half",
          body: out.body,
        } as RequestInit),
      )
    );
  };
};

/** The response a binding's client answered, as the SDK reads it. */
export const webResponse = (response: HttpClientResponse.HttpClientResponse) =>
  response.pipe(
    HttpClientResponse.toWeb,
    Option.getOrElse(
      () =>
        new Response(Stream.toReadableStream(response.stream), {
          status: response.status,
          headers: response.headers,
        }),
    ),
  );

const identified =
  (egress: IdentityEgress, wire: Contracts.WireProvider): Route =>
  async (request, signal) => {
    let call: ReturnType<BedrockMessages>;
    if (egress.type === "bedrock") {
      const out = await routed(wire, "bedrock", request);
      if (!out) return;
      call = egress.messages(out);
    } else {
      const out = await routed(wire, "azure", request);
      if (!out) return;
      call = egress.responses(out);
    }
    // `RuntimeContext` marks the client as a host's. It reads its services
    // from the layer it was built in, and none from here.
    return Effect.runPromise(
      call.pipe(
        Effect.map(webResponse),
        Effect.catch((failure) => Effect.succeed(unsent(failure))),
        Effect.provide(RuntimeContext.phantom),
      ),
      { signal },
    );
  };

function authenticated(
  model: string,
  route: Route,
  servers: Contracts.AgentConfiguration["mcp_servers"],
  send: Send,
): Dispatch {
  const mcp = new Set(servers?.map(({ url }) => new URL(url).href));
  return async (request, signal) => {
    const asked = new URL(request.endpoint);
    const sent = {
      url: asked,
      headers: new Headers(request.headers),
      body: request.body instanceof Uint8Array ? request.body.slice() : request.body,
      model,
    };
    const response =
      request.provider !== null
        ? request.method === "POST"
          ? await route(sent, signal)
          : undefined
        : mcp.has(asked.href)
          ? await send(
              new Request(asked, {
                method: request.method,
                headers: sent.headers,
                signal,
                redirect: "manual",
                duplex: "half",
                body: request.method === "GET" || request.method === "HEAD" ? undefined : sent.body,
              } as RequestInit),
            )
          : undefined;
    if (!response) throw new Error("Unexpected Nanocode destination");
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
  readonly pdfs = true;
  readonly contextWindow: number | undefined;
  readonly identity: { provider: Contracts.ModelProvider; model: string };
  readonly services: NativeServices["services"];
  constructor({ services, ...options }: NativeOptions) {
    this.services = services;
    const { provider, model } = options;
    this.identity = { provider, model };
    this.contextWindow = contextWindow(provider, model);
    const wire = Contracts.wireProvider(provider, model);
    const backend = options.dispatch
      ? { type: "direct" as const }
      : byIdentity(options.egress)
        ? { type: options.egress.type }
        : backendOf(options.egress);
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
      const { egress, fetch: send = fetch, ...config } = options;
      this.config = { ...defaults, ...config };
      this.dispatch = authenticated(
        model,
        byIdentity(egress) ? identified(egress, wire) : keyed(egress, wire, send),
        config.mcp_servers,
        send,
      );
    }
  }
}

/**
 * Back an `AI.Model` with Nanocode's native protocol and the model's usual middleware.
 *
 * ### Choosing a model
 * **Example:** A model with a key of your own
 * ```ts
 * const ClaudeLive = Nanocode.nativeModel(Claude, {
 *   provider: "claude",
 *   model: "claude-sonnet-5-5",
 *   egress: { type: "direct", apiKey },
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 */
export const nativeModel = <Self, Name extends string, Ms extends List>(
  tag: ModelClass<Self, Name, Ms>,
  options: NativeOptions,
) =>
  tag.layer(
    failure("A native Nanocode model requires the Nanocode harness").pipe(
      Effect.fail,
      Layer.effect(LanguageModel.LanguageModel),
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

/**
 * Build a native model whose key, when its egress names none, is read through Effect Config.
 *
 * ### Choosing a model
 * **Example:** Read the key from `ANTHROPIC_API_KEY`
 * ```ts
 * const ClaudeLive = Nanocode.configuredModel(Claude, {
 *   provider: "claude",
 *   model: "claude-sonnet-5-5",
 * });
 * ```
 *
 * @layer
 * @provides AI.Model
 */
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
