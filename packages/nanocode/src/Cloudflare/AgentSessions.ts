import { isCodeMode, type CodeModeGroup } from "@alchemy.run/ai/CodeMode";
import { CodingTools } from "@alchemy.run/ai/CodingTools";
import type { Checks } from "@alchemy.run/ai/Middleware";
import { isModel, type AnyModel } from "@alchemy.run/ai/Model";
import { Self, type Acts, type ProcessLayer, type Requires } from "@alchemy.run/ai/Process";
import type { Sandboxes } from "@alchemy.run/ai/Sandbox";
import { isTool, isToolGroup, isToolTag, type AnyTool, type ToolGroup } from "@alchemy.run/ai/Tool";
import type { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import type { PlatformServices } from "alchemy/Platform";
import { sanitizeKey } from "alchemy/RuntimeContext";
import type { ConfigError } from "effect/Config";
import type * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
import { Agent, type AgentProps } from "./Agent.ts";
import { ToolWorker } from "./ToolWorker.ts";

type Deployment<T> = T extends unknown
  ? Omit<T, "model" | "models" | "provider" | "instructions" | "tools">
  : never;

type Needed<T> = T extends AnyModel
  ? Checks<T["middleware"]>
  : T extends ToolGroup<infer Nested> | CodeModeGroup<infer Nested>
    ? Needed<Nested[number]>
    : T extends AnyTool
      ? Exclude<Requires<T>, Sandboxes>
      : T extends () => infer Ref
        ? Needed<Ref>
        : never;

export type AgentSessions<Service, As = never> = ToolWorker & {
  readonly agent: ReturnType<typeof Agent<As>>;
  readonly sessions: (
    options?: Parameters<ReturnType<typeof Agent>["sessions"]>[1],
  ) => Layer.Layer<Service, ConfigError, WorkerEnvironment | Worker>;
};

/**
 * Deploy a process declaration on a native agent. Export the result as the
 * default of its own Worker module. Yield its `.agent` in the stack and
 * provide `.sessions()` to the Worker that uses the process.
 */
export function AgentSessions<
  Service,
  Name extends string,
  As,
  Refs extends readonly unknown[],
  M extends AnyModel,
>(
  id: string,
  layer: ProcessLayer<Service, Name, As, Refs>,
  options: Deployment<AgentProps> & {
    main: string;
    provider: Contracts.ModelProvider;
    model: M & ([Exclude<Acts<M>, As>] extends [never] ? unknown : never);
  },
  live: Layer.Layer<
    Needed<Refs[number]> | Checks<M["middleware"]>,
    never,
    Worker | WorkerEnvironment | PlatformServices | Sandboxes
  >,
): AgentSessions<Service, As> {
  const { main, model, ...props } = options;
  const models = new Map<string, AnyModel>([[model.modelName, model]]);
  const tools = new Set<AnyTool>();
  const coding = new Set<unknown>();
  let codeMode = false;
  const mention = (ref: unknown): string => {
    if (typeof ref === "string" || typeof ref === "number") return String(ref);
    if (ref === Self) return layer.process.processName;
    if (isModel(ref)) {
      if (models.has(ref.modelName) && models.get(ref.modelName) !== ref)
        throw new Error("Conflicting Nanocode model declarations for " + ref.modelName);
      models.set(ref.modelName, ref);
      return "`" + ref.modelName + "`";
    }
    if (isCodeMode(ref)) codeMode = true;
    if (isToolGroup(ref) || isCodeMode(ref)) return ref.tools.map(mention).join(", ");
    if (isToolTag(ref) && CodingTools.tools.some((tag) => tag === ref)) {
      coding.add(ref);
      return "`" + ref.toolName + "`";
    }
    if (!isTool(ref))
      throw new Error("Unsupported Nanocode process mention in " + layer.process.processName);
    tools.add(ref);
    return "`" + ref.toolName + "`";
  };
  const instructions = layer.render(mention);
  if (coding.size && (coding.size !== CodingTools.tools.length || options.workspace === false))
    throw new Error(
      "Nanocode workspace access requires the full AI.CodingTools group and an enabled workspace",
    );
  const declaration = {
    name: layer.process.processName,
    actorKeys: layer.actorKeys,
    binding: sanitizeKey("NANOCODE_STATE_" + id),
    models: [...models.values()],
  };
  const worker = ToolWorker(id + "Tools", { main, tools: [...tools], declaration }, live);
  const agent = Agent<As>(id, {
    ...props,
    model: model.modelName,
    models: [...models.keys()],
    instructions,
    workspace: props.workspace ?? coding.size > 0,
    workerLoader: props.workerLoader ?? codeMode,
    tools: worker,
  });
  return Object.assign(worker, {
    agent,
    sessions: (options?: Parameters<typeof agent.sessions>[1]) =>
      agent.sessions(layer.process, options),
  });
}
