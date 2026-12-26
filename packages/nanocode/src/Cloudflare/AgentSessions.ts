import type { CodeModeGroup } from "@alchemy.run/ai/CodeMode";
import { CodingTools } from "@alchemy.run/ai/CodingTools";
import type { Harness } from "@alchemy.run/ai/Harness";
import { isMcpServer, type AnyMcpServer } from "@alchemy.run/ai/McpServer";
import type { Checks } from "@alchemy.run/ai/Middleware";
import { isModel, type AnyModel, type ModelClass } from "@alchemy.run/ai/Model";
import {
  Self,
  processReferences,
  unbuildable,
  prepareRemote,
  type Acts,
  type DefaultModel,
  type InlineProcess,
  type ProcessLayer,
  type Requires,
} from "@alchemy.run/ai/Process";
import type { Sandboxes } from "@alchemy.run/ai/Sandbox";
import { isTool, isToolTag, type ToolGroup } from "@alchemy.run/ai/Tool";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import type { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import type { PlatformServices } from "alchemy/Platform";
import type { DistributiveOmit } from "alchemy/Util/types";
import type { ConfigError } from "effect/Config";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
import { ConfigurationError } from "../ConfigurationError.ts";
import {
  Actor,
  type DeclaredProcess,
  stateBindingOf,
  wireModel,
} from "../internal/declaredProcess.ts";
import { hostTools, mixedTools, toolNameOn } from "../internal/hostTools.ts";
import { Agent, type AgentProps } from "./Agent.ts";
import { declareToolWorker, type ToolWorker, type Recover } from "./ToolWorker.ts";

type Needed<T, P> = T extends AnyMcpServer
  ? never
  : T extends ModelClass<infer Service, any, infer Ms>
    ? P extends "effect"
      ? Service
      : Checks<Ms>
    : T extends ToolGroup<infer Nested> | CodeModeGroup<infer Nested>
      ? Needed<Nested[number], P>
      : T extends () => infer Ref
        ? Needed<Ref, P>
        : T extends InlineProcess<any, any, any, infer Nested>
          ? Needed<Nested[number], P>
          : Exclude<Requires<T>, Harness | DefaultModel | Sandboxes | Requires<typeof CodingTools>>;

export type AgentSessions<Service, As = never> = ToolWorker & {
  readonly agent: ReturnType<typeof Agent<As>>;
  readonly sessions: (
    options?: Parameters<ReturnType<typeof Agent>["sessions"]>[1],
  ) => Layer.Layer<Service, ConfigError, WorkerEnvironment | Worker>;
};

type Host = Worker | WorkerEnvironment | PlatformServices;

/**
 * Deploy a process declaration on a native agent. Export the result as the
 * default of its own Worker module. Yield its `.agent` in the stack and
 * provide `.sessions()` to the Worker that uses the process.
 * Choose `provider: "effect"` to run the supplied AI.Model layers in the
 * private Worker. Supply `sandboxes` for a process that mentions a grant.
 */
export function AgentSessions<
  Service,
  Name extends string,
  As,
  Refs extends readonly unknown[],
  M extends AnyModel,
  P extends Contracts.ModelProvider | "effect",
>(
  id: string,
  layer: ProcessLayer<Service, Name, As, Refs>,
  options: DistributiveOmit<
    AgentProps,
    "model" | "models" | "provider" | "instructions" | "tools"
  > & {
    main: string;
    provider: P;
    model: M & ([Exclude<Acts<M>, As>] extends [never] ? unknown : never);
    sandboxes?: Layer.Layer<Sandboxes, never, Host>;
    recover?: Recover<unknown>;
    /**
     * The `PdfPages` converter. With it, an Effect model without `pdfs`
     * reads a PDF an MCP tool returns as page text and page images instead of a notice.
     */
    pdfPages?: Worker | Effect.Effect<Worker, never, Providers>;
  },
  live: Layer.Layer<Needed<Refs[number] | M, NoInfer<P>>, never, Host | Sandboxes>,
): AgentSessions<Service, As> {
  const { main, model, provider, sandboxes, recover, pdfPages, ...props } = options;
  const effectModels = provider === "effect";
  if (effectModels && (props.egress || props.gateway))
    throw new ConfigurationError({ message: "Effect models supply their own egress" });
  if (pdfPages && !effectModels)
    throw new ConfigurationError({ message: "PdfPages converts PDFs for Effect models only" });
  const problem = unbuildable(layer.definition);
  if (problem !== undefined) throw new ConfigurationError({ message: problem });
  const models = new Map<string, AnyModel>([[model.modelName, model]]);
  const refs = Array.from(processReferences(layer.definition), ({ ref }) => ref);
  const { listed, codeMode, mixed } = hostTools(refs);
  if (mixed) throw new ConfigurationError({ message: mixedTools });
  const coding = CodingTools.tools.filter((tag) => listed.has(tag));
  const self = layer.definition.refs.includes(Self);
  const mcp = Object.keys(props.mcp ?? {});
  const unused = new Set(mcp);
  for (const ref of listed) {
    if (isMcpServer(ref)) {
      if (!mcp.includes(ref.serverName))
        throw new ConfigurationError({
          message: "Bind a private MCP Worker for " + ref.serverName,
        });
      unused.delete(ref.serverName);
    }
    if (!isModel(ref)) continue;
    if (models.has(ref.modelName) && models.get(ref.modelName) !== ref)
      throw new ConfigurationError({
        message: "Conflicting Nanocode model declarations for " + ref.modelName,
      });
    models.set(ref.modelName, ref);
  }
  if (unused.size)
    throw new ConfigurationError({ message: "Undeclared MCP server: " + [...unused].join(", ") });
  if (self && props.authority)
    throw new ConfigurationError({ message: "Self needs a token-backed Split process" });
  if (sandboxes && props.workspace)
    throw new ConfigurationError({ message: "Choose one sandbox for the process" });
  if (coding.length && !sandboxes && props.workspace === false)
    throw new ConfigurationError({
      message: "AI.CodingTools requires an enabled workspace or external sandboxes",
    });
  const nativeWorkspace =
    !sandboxes &&
    (coding.length === CodingTools.tools.length || (!coding.length && !!props.workspace));
  const prepare = Effect.gen(function* () {
    const client = self ? yield* layer.process : undefined;
    return yield* prepareRemote(
      layer,
      model,
      Effect.map(Actor, (as) => as ?? {}),
      {
        toolName: (tool) => {
          if (isTool(tool) || isToolTag(tool))
            return toolNameOn(
              tool,
              nativeWorkspace
                ? effectModels
                  ? "claude"
                  : (provider as Contracts.ModelProvider)
                : undefined,
            );
          throw new ConfigurationError({ message: "Unsupported Nanocode process tool" });
        },
      },
      client,
    );
  });
  const declaration: DeclaredProcess = {
    name: layer.process.processName,
    actorKeys: layer.actorKeys,
    binding: stateBindingOf(id),
    mcp,
    models: [...models.values()],
    nativeWorkspace,
    codeMode,
    externalSandbox: !!sandboxes,
    effectModels,
    prepare: (context) => Effect.provideContext(prepare, context as Context.Context<unknown>),
  };
  const sessions = (options?: Parameters<typeof agent.sessions>[1]) =>
    agent.sessions(layer.process, options);
  const clients = self ? Layer.suspend(() => sessions().pipe(Layer.orDie)) : Layer.empty;
  const worker = declareToolWorker(
    id + "Tools",
    [],
    { main, declaration, sandboxes, recover, pdfPages },
    Layer.merge(live, clients),
  );
  const agent: ReturnType<typeof Agent<As>> = Agent<As>(id, {
    ...props,
    provider: provider === "effect" ? "claude" : provider,
    model: wireModel(model, effectModels),
    models: declaration.models.map((tag) => wireModel(tag, effectModels)),
    workspace: props.workspace ?? (!sandboxes && coding.length > 0),
    workerLoader: props.workerLoader ?? codeMode,
    tools: worker,
  });
  return Object.assign(worker, { agent, sessions });
}
