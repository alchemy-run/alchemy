import { needsAs } from "@alchemy.run/ai/Middleware";
import { resolveTool } from "@alchemy.run/ai/Process";
import {
  callTool,
  parametersJsonSchema,
  ToolCall,
  type AnyTool,
  type ChecksOf,
  type InlineTool,
  type ToolHandler,
  type ToolSpec,
  type ToolServices,
} from "@alchemy.run/ai/Tool";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import { Worker, type WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import type { PlatformServices } from "alchemy/Platform";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";

export type ToolWorker = Effect.Effect<Worker, never, Providers> & {
  readonly definitions: Contracts.HostTool[];
};

type Needs<T> = T extends { readonly "~requires": infer R }
  ? R
  : T extends InlineTool<string, infer S, any>
    ? ChecksOf<S>
    : never;
type Call = Pick<App.HostToolCall, "authority" | "grant" | "context">;
class Caller extends Context.Service<Caller, Call>()("Nanocode.HostToolCaller") {}

/** The account, session, grant and SDK call ID on a private tool invocation. */
export const currentToolCall = Effect.flatMap(Effect.serviceOption(Caller), (value) =>
  value._tag === "Some"
    ? Effect.succeed(value.value)
    : Effect.die(new Error("No active Nanocode host call")),
);

/**
 * Export this Worker from its own module and pass the declaration to Agent's tools.
 * Every middleware must have a layer here. The runner supplies the authenticated
 * grant through currentToolCall. The Worker has no public URL.
 */
export function ToolWorker<const T extends readonly AnyTool[]>(
  id: string,
  options: { main: string; tools: T },
  live: Layer.Layer<Needs<T[number]>, never, Worker | WorkerEnvironment | PlatformServices>,
): ToolWorker {
  const definitions = options.tools.map((tool): Contracts.HostTool => ({
    name: tool.toolName,
    description: tool.spec.description,
    parameters: { ...parametersJsonSchema(tool.spec) },
    effect: tool.spec.replay === "safe" ? "idempotent" : "external",
  }));
  if (new Set(definitions.map((d) => d.name)).size !== definitions.length)
    throw new Error("Duplicate Nanocode tool name");
  const implementation = Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const handlers = new Map<string, { spec: ToolSpec; handler: ToolHandler<ToolSpec> }>();
    for (const tool of options.tools) {
      const spec: ToolSpec = tool.spec;
      if (needsAs(spec.middleware, context))
        throw new Error("Provide middleware for Nanocode tool " + tool.toolName);
      handlers.set(tool.toolName, yield* resolveTool(tool, context, Effect.succeed(undefined)));
    }
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (request.method !== "POST" || new URL(request.url, "http://tools").pathname !== "/call")
          return Response.empty({ status: 404 });
        const call = (yield* request.json) as App.HostToolCall;
        const tool = handlers.get(call.name);
        if (!tool) return Response.empty({ status: 404 });
        const services = yield* Effect.context<RuntimeContext>();
        const result = yield* callTool(tool.spec, tool.handler, call.input).pipe(
          Effect.provideService(ToolCall, {
            conversationId: call.authority.session_id,
            callId: call.context.call_id,
          }),
          Effect.provideService(Caller, call),
          Effect.provideContext(services as Context.Context<ToolServices>),
        );
        return yield* Response.json(
          result.isError
            ? { error: result.text }
            : "structured" in result
              ? result.structured
              : result.text,
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(Response.empty({ status: 500 })))),
    };
  }).pipe(Effect.provide(live));
  return Object.assign(Worker(id, { main: options.main, workersDev: false }, implementation), {
    definitions,
  });
}
