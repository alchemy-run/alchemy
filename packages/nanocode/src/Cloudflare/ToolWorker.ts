import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import { CodingTools } from "@alchemy.run/ai/CodingTools";
import { around, needsAs } from "@alchemy.run/ai/Middleware";
import { resolveTool } from "@alchemy.run/ai/Process";
import { Sandbox, SandboxError, Sandboxes, sandboxOf } from "@alchemy.run/ai/Sandbox";
import { CodingTools as SandboxTools } from "@alchemy.run/ai/SandboxCodingTools";
import { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
import {
  callTool,
  isToolGroup,
  isToolTag,
  type ToolTagService,
  isTool,
  type ToolGroup,
  parametersJsonSchema,
  ToolCall,
  type AnyTool,
  type ChecksOf,
  type InlineTool,
  type ToolHandler,
  type ToolSpec,
} from "@alchemy.run/ai/Tool";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import type { PlatformServices } from "alchemy/Platform";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { Contracts } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";
import { RecoveryError, storageError } from "../Errors.ts";
import { Actor, type DeclaredProcess } from "../internal/declaredProcess.ts";
import { effectModel } from "../internal/effectModel.ts";
import { sessionSandbox } from "../internal/sessionSandbox.ts";
import { sessionObject, sessionState, stateStore } from "../internal/sessionState.ts";
import { CurrentWorkspace, sessionSandboxes, workspaceForTool } from "../internal/toolSandbox.ts";

export type ToolWorker = Effect.Effect<Worker, never, Providers> & {
  readonly declaration?: DeclaredProcess;
  readonly recover: boolean;
  readonly definitions: Contracts.HostTool[];
};

const noSandbox = Sandbox.of({
  exec: () => unavailable("exec"),
  readFile: () => unavailable("readFile"),
  readTextFile: () => unavailable("readTextFile"),
  writeFile: () => unavailable("writeFile"),
});
const unavailable = (operation: string) =>
  Effect.fail(
    new SandboxError({
      operation,
      code: "unavailable",
      message: "Enable the Nanocode agent workspace to use AI.Sandbox",
    }),
  );

type Member<T> = T extends ToolGroup<infer Nested> ? Member<Nested[number]> : T;
type Needs<T> = T extends { readonly "~requires": infer R }
  ? R
  : T extends InlineTool<string, infer S, any>
    ? ChecksOf<S>
    : never;
type Receipt<T> = T extends { readonly spec: infer Spec extends ToolSpec }
  ? Spec["success"]["Type"]
  : never;
type Call = Pick<App.HostToolCall, "authority" | "grant" | "context">;
export type Recover<A> = (
  call: Omit<App.HostToolCall, "input">,
) => Effect.Effect<
  { status: "running" | "unknown" } | { status: "confirmed"; receipt: A },
  RecoveryError,
  RuntimeContext | ThreadStateStore | ToolCall
>;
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
export function ToolWorker<const T extends readonly (AnyTool | ToolGroup)[]>(
  id: string,
  options: {
    main: string;
    tools: T;
    /** @internal Provided by AgentSessions. */
    declaration?: DeclaredProcess;
    /** Look up the original external receipt by account, session and call ID. Never dispatch the write again. */
    recover?: Recover<Receipt<Member<T[number]>>>;
    /** @internal Provided by AgentSessions. */
    sandboxes?: Layer.Layer<Sandboxes, never, Worker | WorkerEnvironment | PlatformServices>;
  },
  live: Layer.Layer<
    Exclude<Needs<Member<T[number]>>, Sandboxes>,
    never,
    Worker | WorkerEnvironment | PlatformServices | Sandboxes
  >,
): ToolWorker {
  const flatten = (tool: unknown): AnyTool[] => {
    if (isToolGroup(tool)) return tool.tools.flatMap(flatten);
    if (!isTool(tool)) throw new Error("Expected an AI.Tool in Nanocode ToolWorker");
    return [tool];
  };
  const { declaration } = options;
  const tools = options.tools.flatMap(flatten);
  const definitions = tools.map((tool) => describe(tool.toolName, tool.spec));
  if (new Set(definitions.map((d) => d.name)).size !== definitions.length)
    throw new Error("Duplicate Nanocode tool name");
  const implementation = makeToolService(tools, options, live);
  return Object.assign(Worker(id, { main: options.main, workersDev: false }, implementation), {
    definitions,
    declaration,
    recover: !!options.recover,
  });
}

const describe = (name: string, spec: ToolSpec): Contracts.HostTool => ({
  name,
  description: spec.description,
  parameters: { ...parametersJsonSchema(spec) },
  effect: spec.replay === "safe" ? "idempotent" : "external",
});

/** The private Worker runs this service for both plain tools and process declarations. @internal */
export function makeToolService<R>(
  tools: readonly AnyTool[],
  options: {
    declaration?: DeclaredProcess;
    recover?: Recover<unknown>;
    sandboxes?: Layer.Layer<Sandboxes, never, R>;
  },
  live: Layer.Layer<never, never, R | Sandboxes>,
) {
  const { declaration } = options;
  return Effect.flatMap(WorkerEnvironment, (env) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const handlers = new Map<string, { spec: ToolSpec; handler: ToolHandler<ToolSpec> }>();
      const prepared = declaration ? yield* declaration.prepare(context) : undefined;
      const sandboxes: Sandboxes["Service"] = yield* Sandboxes;
      if (prepared?.grants.length && !options.sandboxes)
        throw new Error("Provide external sandboxes for Nanocode process grants");
      const members = (ref: unknown): unknown[] =>
        isToolGroup(ref) || isCodeMode(ref) ? ref.tools.flatMap(members) : [ref];
      for (const tool of new Set((prepared?.tools ?? tools).flatMap(members))) {
        if (!isTool(tool) && !isToolTag(tool)) throw new Error("Unsupported Nanocode process tool");
        if (handlers.has(tool.toolName)) throw new Error("Duplicate Nanocode tool name");
        if (isToolTag(tool)) {
          if (declaration?.nativeWorkspace && CodingTools.tools.some((tag) => tag === tool))
            continue;
          const impl = yield* Effect.service(tool as unknown as Context.Key<never, ToolTagService>);
          if (impl.kind !== "tool")
            throw new Error("Expected a sandbox handler for " + tool.toolName);
          handlers.set(tool.toolName, impl);
        } else {
          const spec: ToolSpec = tool.spec;
          if (!declaration?.actorKeys.length && needsAs(spec.middleware, context))
            throw new Error("Provide middleware for Nanocode tool " + tool.toolName);
          handlers.set(tool.toolName, yield* resolveTool(tool, context, Actor));
        }
      }
      const catalog = Array.from(handlers, ([name, tool]) => describe(name, tool.spec));
      const limits = declaration?.effectModels
        ? Object.fromEntries(
            declaration.models.map((model) => {
              const { maxTokens, contextWindow } = Context.getUnsafe(context, model).options;
              return [
                model.modelName,
                { maxTokens: maxTokens ?? 8192, contextWindow: contextWindow ?? 128000 },
              ];
            }),
          )
        : undefined;
      const actorFor = (authority: App.SessionAuthority) =>
        Effect.gen(function* () {
          if (!declaration) return;
          const { account_id, session_name } = authority;
          if (!session_name?.startsWith(declaration.name + "/"))
            throw new Error("Missing Nanocode process");
          if (!declaration.actorKeys.length) return;
          const namespace = env[declaration.binding] as App.Env["SESSIONS"];
          const actor = yield* Effect.promise(() =>
            sessionObject(namespace, account_id, session_name).alchemyActor(),
          );
          if (!actor) throw new Error("Missing Nanocode identity");
          return actor;
        });
      const sandboxKey = (namespace: App.Env["SESSIONS"], authority: App.SessionAuthority) =>
        namespace
          .idFromName(
            JSON.stringify([authority.account_id, authority.session_name, authority.session_id]),
          )
          .toString()
          .slice(0, 48);
      const dispatch = (raw: Request) =>
        Effect.gen(function* () {
          if (!declaration) return Response.empty({ status: 404 });
          if (new URL(raw.url).pathname === "/warm") return Response.empty({ status: 204 });
          const header = raw.headers.get("x-nanocode-model");
          if (!header) return Response.empty({ status: 403 });
          const descriptor: App.ModelDispatch & { model?: string } = JSON.parse(header);
          const as = yield* actorFor(descriptor.authority);
          const name =
            descriptor.model ??
            (declaration.models.length === 1
              ? declaration.models[0]!.modelName
              : (yield* Effect.promise(() => raw.clone().json() as Promise<{ model?: string }>))
                  .model);
          const model = declaration.models.find((tag) => tag.modelName === name);
          if (!model) return Response.empty({ status: 403 });
          if (declaration.effectModels) {
            const service = Context.getUnsafe(context, model);
            return Response.fromWeb(yield* effectModel(raw, service, as, model.modelName));
          }
          const egress = env.MODEL_EGRESS as App.PrivateBinding;
          return yield* Effect.tryPromise(() => egress.fetch(raw)).pipe(
            Effect.orElseSucceed(() => new globalThis.Response(null, { status: 502 })),
            around(model.middleware, context, { name: "AI.Model/" + model.modelName, as }),
            Effect.map(Response.fromWeb),
            Effect.orElseSucceed(() => Response.empty({ status: 403 })),
          );
        }).pipe(Effect.catchCause(() => Effect.succeed(Response.empty({ status: 403 }))));
      return {
        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          const path = new URL(request.url, "http://tools").pathname;
          if (declaration && options.sandboxes && path === "/remove" && request.method === "POST") {
            const authority = (yield* request.json) as App.SessionAuthority;
            if (!authority.session_name?.startsWith(declaration.name + "/"))
              return Response.empty({ status: 403 });
            const namespace = env[declaration.binding] as App.Env["SESSIONS"];
            yield* Effect.mapError(
              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- AI.Sandboxes leaves provider errors unknown. Map them to StorageError here.
              sandboxes.remove(sandboxKey(namespace, authority)),
              storageError,
            );
            return Response.empty({ status: 204 });
          }
          if (prepared && path === "/declaration" && request.method === "GET")
            return yield* Response.json({
              instructions: yield* prepared.instructions,
              tools: catalog,
              limits,
            });
          if (declaration && (path === "/model" || path === "/warm"))
            return yield* dispatch(request.source as Request);
          if (request.method !== "POST" || (path !== "/call" && path !== "/recover"))
            return Response.empty({ status: 404 });
          const call = (yield* request.json) as App.HostToolCall & { stateBinding?: string };
          if (declaration && call.stateBinding !== declaration.binding)
            return Response.empty({ status: 403 });
          const tool = handlers.get(call.name);
          if (!tool) return Response.empty({ status: 404 });
          const { account_id, session_id, session_name } = call.authority;
          const as = yield* actorFor(call.authority);
          const service = { conversationId: session_id, callId: call.context.call_id };
          const store = stateStore((action) =>
            Effect.promise(async () => {
              if (!call.stateBinding || !session_name)
                throw new Error("Missing Nanocode session binding");
              const namespace = (env as Record<string, App.Env["SESSIONS"]>)[call.stateBinding];
              return sessionState(namespace, account_id, session_name)(action);
            }),
          );
          if (path === "/recover") {
            if (!options.recover) return Response.empty({ status: 404 });
            const found = yield* options.recover(call).pipe(
              around(tool.spec.middleware, context, { name: call.name, as }),
              Effect.mapError((cause) =>
                cause instanceof RecoveryError
                  ? cause
                  : new RecoveryError({ message: "Receipt lookup denied", cause }),
              ),
              Effect.provideService(ToolCall, service),
              Effect.provideService(ThreadStateStore, store),
              Effect.provideService(Caller, call),
            );
            if (found.status === "confirmed") {
              const success = tool.spec.success;
              const receipt =
                success.ast._tag === "Void"
                  ? "done"
                  : yield* Schema.encodeUnknownEffect(success as Schema.Codec<unknown, unknown>)(
                      found.receipt,
                    );
              return yield* Response.json(receipt ?? null);
            }
            return Response.empty({ status: found.status === "running" ? 202 : 204 });
          }

          const open = workspaceForTool(env, call.stateBinding, call.authority);
          const workspace = open ? yield* open : undefined;
          let sandbox = workspace ? sandboxOf(workspace.handle) : noSandbox;
          if (options.sandboxes && declaration && session_name) {
            const namespace = env[declaration.binding] as App.Env["SESSIONS"];
            const key = sandboxKey(namespace, call.authority);
            yield* Effect.promise(() =>
              sessionObject(namespace, account_id, session_name).alchemyWorkspace(session_id),
            );
            sandbox = yield* sessionSandbox(sandboxes, key, prepared?.grants ?? []);
          }
          const invoke = callTool(tool.spec, tool.handler, call.input).pipe(
            Effect.provideService(ToolCall, service),
            Effect.provideService(ThreadStateStore, store),
            Effect.provideService(Caller, call),
            Effect.provideService(Actor, as),
            Effect.provideService(Sandbox, sandbox),
          );
          const result = yield* workspace
            ? Effect.provideService(invoke, CurrentWorkspace, workspace)
            : invoke;
          return yield* Response.json(
            result.isError
              ? { error: result.text }
              : "structured" in result
                ? result.structured
                : result.text,
          );
        }).pipe(Effect.catchCause(() => Effect.succeed(Response.empty({ status: 500 })))),
      };
    }).pipe(
      Effect.provide(
        Layer.merge(live, SandboxTools).pipe(
          Layer.provideMerge(options.sandboxes ?? sessionSandboxes),
        ),
      ),
    ),
  );
}
