import { CodingTools } from "@alchemy.run/ai/CodingTools";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import { around, needsAs } from "@alchemy.run/ai/Middleware";
import { resolveTool } from "@alchemy.run/ai/Process";
import { Sandbox, SandboxError, Sandboxes } from "@alchemy.run/ai/Sandbox";
import { CodingTools as SandboxTools } from "@alchemy.run/ai/SandboxCodingTools";
import { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
import {
  callTool,
  isToolGroup,
  isToolTag,
  isTool,
  type ToolGroup,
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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Contracts } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";
import { ConfigurationError } from "../ConfigurationError.ts";
import { AuthorizationError, RecoveryError, storageError } from "../Errors.ts";
import { Actor, type DeclaredProcess, wireModel } from "../internal/declaredProcess.ts";
import { effectModel } from "../internal/effectModel.ts";
import { geminiModel, httpsOnly } from "../internal/endpoints.ts";
import { describe, hostTools, mixedTools, resolveHostTool } from "../internal/hostTools.ts";
import { limitsOf } from "../internal/model.ts";
import { pdfPagesClient } from "../internal/pdfPages.ts";
import { sessionSandbox } from "../internal/sessionSandbox.ts";
import { hasActor, sessionObject, stateStore, type Result } from "../internal/sessionState.ts";
import {
  CurrentWorkspace,
  externalSandboxes,
  sessionSandboxes,
  workspaceForTool,
} from "../internal/toolSandbox.ts";

export type ToolWorker = Effect.Effect<Worker, never, Providers> & {
  readonly declaration?: DeclaredProcess;
  readonly recover: boolean;
  readonly definitions: Contracts.HostTool[];
  readonly pdfPages?: Worker | Effect.Effect<Worker, never, Providers>;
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
/**
 * Looks up what an interrupted external call did. A call that may still be
 * running is `unknown` too: a receipt that lands later can't reach the turn.
 */
export type Recover<A> = (
  call: Omit<App.HostToolCall, "input">,
) => Effect.Effect<
  { status: "unknown" } | { status: "confirmed"; receipt: A },
  RecoveryError,
  RuntimeContext | ThreadStateStore | ToolCall
>;
class Caller extends Context.Service<Caller, Call>()("Nanocode.HostToolCaller") {}

/** The account, session, grant and SDK call ID on a private tool invocation. */
export const currentToolCall = Caller.pipe(
  Effect.serviceOption,
  Effect.flatMap((value) =>
    value._tag === "Some"
      ? Effect.succeed(value.value)
      : Effect.die(new Error("No active Nanocode host call")),
  ),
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
    /** Look up the original external receipt by account, session and call ID. Never dispatch the write again. */
    recover?: Recover<Receipt<Member<T[number]>>>;
  },
  live: Layer.Layer<
    Exclude<Needs<Member<T[number]>>, Sandboxes>,
    never,
    Worker | WorkerEnvironment | PlatformServices | Sandboxes
  >,
): ToolWorker {
  const flatten = (tool: unknown): AnyTool[] => {
    if (isToolGroup(tool)) return tool.tools.flatMap(flatten);
    if (!isTool(tool))
      throw new ConfigurationError({ message: "Expected an AI.Tool in Nanocode ToolWorker" });
    return [tool];
  };
  return declareToolWorker(id, options.tools.flatMap(flatten), options, live);
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type Host = Worker | WorkerEnvironment | PlatformServices;

interface ServiceOptions<R> {
  declaration?: DeclaredProcess;
  /** The PdfPages Worker that converts PDFs for Effect models without `pdfs`. */
  pdfPages?: Worker | Effect.Effect<Worker, never, Providers>;
  recover?: Recover<unknown>;
  sandboxes?: Layer.Layer<Sandboxes, never, R>;
}

/** @internal */
export function declareToolWorker(
  id: string,
  tools: readonly AnyTool[],
  options: ServiceOptions<Host> & { main: string },
  live: Layer.Layer<never, never, Host | Sandboxes>,
): ToolWorker {
  const definitions = tools.map((tool) => describe(tool.toolName, tool.spec));
  if (new Set(definitions.map((d) => d.name)).size !== definitions.length)
    throw new ConfigurationError({ message: "Duplicate Nanocode tool name" });
  const implementation = makeToolService(tools, options, live);
  return Object.assign(Worker(id, { main: options.main, workersDev: false }, implementation), {
    definitions,
    declaration: options.declaration,
    recover: !!options.recover,
    pdfPages: options.pdfPages,
  });
}

/** The private Worker runs this service for both plain tools and process declarations. @internal */
export function makeToolService<R>(
  tools: readonly AnyTool[],
  options: ServiceOptions<R>,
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
        return yield* Effect.die(
          new ConfigurationError({
            message: "Provide external sandboxes for Nanocode process grants",
          }),
        );
      const { listed, mixed } = hostTools(prepared?.tools ?? tools);
      if (mixed) return yield* Effect.die(new ConfigurationError({ message: mixedTools }));
      for (const tool of listed) {
        if (isMcpServer(tool) && declaration?.mcp.includes(tool.serverName)) continue;
        if (!isTool(tool) && !isToolTag(tool))
          return yield* Effect.die(
            new ConfigurationError({ message: "Unsupported Nanocode process tool" }),
          );
        if (
          isToolTag(tool) &&
          declaration?.nativeWorkspace &&
          CodingTools.tools.some((tag) => tag === tool)
        )
          continue;
        if (handlers.has(tool.toolName))
          return yield* Effect.die(
            new ConfigurationError({ message: "Duplicate Nanocode tool name" }),
          );
        if (
          isTool(tool) &&
          !declaration?.actorKeys.length &&
          needsAs(tool.spec.middleware, context)
        )
          return yield* Effect.die(
            new ConfigurationError({
              message: "Provide middleware for Nanocode tool " + tool.toolName,
            }),
          );
        // Declared processes already guard their tools. Plain Workers have no process compiler.
        const handler =
          !prepared && isTool(tool)
            ? yield* resolveTool(tool, context, Actor)
            : yield* resolveHostTool(tool).pipe(Effect.orDie);
        handlers.set(tool.toolName, handler);
      }
      const catalog = Array.from(handlers, ([name, tool]) => describe(name, tool.spec));
      const convertPdf = pdfPagesClient(
        () => (env as { NANOCODE_PDF?: { fetch: typeof fetch } }).NANOCODE_PDF,
      );
      const limits = declaration?.effectModels
        ? Object.fromEntries(
            declaration.models.map((model) => [
              wireModel(model, true),
              limitsOf(Context.getUnsafe(context, model).options),
            ]),
          )
        : undefined;
      const actorFor = (authority: App.SessionAuthority) =>
        Effect.gen(function* () {
          if (!declaration) return;
          const { account_id, session_id, session_name } = authority;
          if (!session_name?.startsWith(declaration.name + "/"))
            return yield* Effect.die(
              new AuthorizationError({ message: "Missing Nanocode process", status: 403 }),
            );
          if (!declaration.actorKeys.length) return;
          const namespace = env[declaration.binding] as App.Env["SESSIONS"];
          const actor = yield* Effect.promise(() =>
            sessionObject(namespace, account_id, session_name).alchemyActor(session_id),
          );
          if (!hasActor(actor, declaration.actorKeys))
            return yield* Effect.die(
              new AuthorizationError({ message: "Missing Nanocode identity", status: 403 }),
            );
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
          const decoded = decodeJson(header);
          if (Option.isNone(decoded)) return Response.empty({ status: 400 });
          const descriptor = decoded.value as App.ModelDispatch;
          const as = yield* actorFor(descriptor.authority);
          const gemini = descriptor.endpoint && geminiModel(new URL(descriptor.endpoint));
          const name =
            gemini ||
            (declaration.models.length === 1
              ? wireModel(declaration.models[0]!, declaration.effectModels)
              : (yield* Effect.promise(() => raw.clone().json() as Promise<{ model?: string }>))
                  .model);
          const model = declaration.models.find(
            (tag) => wireModel(tag, declaration.effectModels) === name,
          );
          if (!model) return Response.empty({ status: 403 });
          if (declaration.effectModels) {
            const service = Context.getUnsafe(context, model);
            return Response.fromWeb(
              yield* effectModel(raw, service, as, wireModel(model, true), convertPdf),
            );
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
              actorKeys: declaration?.actorKeys,
            });
          if (declaration && path === "/socket") return Response.fromWeb(httpsOnly());
          if (declaration && path === "/metrics") return yield* Response.json({ ok: true });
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
            Effect.suspend(() => {
              const { stateBinding } = call;
              if (!stateBinding || !session_name)
                return Effect.die(
                  new ConfigurationError({ message: "Missing Nanocode session binding" }),
                );
              return Effect.promise((): Promise<Result> =>
                sessionObject(env[stateBinding], account_id, session_name).alchemyState(
                  action,
                  session_id,
                ),
              );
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
            return Response.empty({ status: 204 });
          }

          const open = workspaceForTool(env, call.stateBinding, call.authority);
          const workspace = open
            ? { key: session_id, handle: yield* Effect.cached(open) }
            : undefined;
          let sandbox = noSandbox;
          if (options.sandboxes && declaration && session_name) {
            const namespace = env[declaration.binding] as App.Env["SESSIONS"];
            const key = sandboxKey(namespace, call.authority);
            const session = () => sessionObject(namespace, account_id, session_name);
            sandbox = yield* sessionSandbox(
              externalSandboxes(sandboxes, session, session_id),
              key,
              prepared?.grants ?? [],
            );
          } else if (workspace) {
            sandbox = yield* sessionSandbox(sandboxes, session_id, []).pipe(
              Effect.provideService(CurrentWorkspace, workspace),
            );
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
          if (result.isError) return Response.text(result.text, { status: 422 });
          return yield* Response.json("structured" in result ? result.structured : result.text);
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
