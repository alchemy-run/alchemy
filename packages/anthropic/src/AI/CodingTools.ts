import * as AI from "@alchemy.run/ai";
import type { ToolTagClass } from "@alchemy.run/ai/Tool";
import * as Layer from "effect/Layer";

/** The name `AI.Tool`'s `native` Layers carry for this harness. */
export const ENGINE = "anthropic";

/** One of the tools Claude Managed Agents runs itself, in the session's container. */
export interface NativeTool {
  /** The tool's name in the `agent_toolset_20260401` toolset. */
  readonly name: string;
}

const native = <Self>(tag: ToolTagClass<Self, string>): Layer.Layer<Self> =>
  tag.native(ENGINE, { name: tag.toolName } satisfies NativeTool);

/** Managed Agents' `bash` as `AI.Bash`: run a shell command in the session's container. */
export const Bash = native(AI.Bash);
/** Managed Agents' `read` as `AI.Read`: read a file in the session's container. */
export const Read = native(AI.Read);
/** Managed Agents' `edit` as `AI.Edit`: replace text in a file. */
export const Edit = native(AI.Edit);
/** Managed Agents' `write` as `AI.Write`: write a whole file. */
export const Write = native(AI.Write);
/** Managed Agents' `grep` as `AI.Grep`: search file contents. */
export const Grep = native(AI.Grep);
/** Managed Agents' `glob` as `AI.Glob`: find files by pattern. */
export const Glob = native(AI.Glob);

/**
 * A Layer for every tool in `AI.CodingTools`, each one Claude Managed
 * Agents' own. Anthropic runs them in the session's container, so they need
 * no sandbox of yours.
 *
 * **Example:** Coding tools on Managed Agents
 * ```typescript
 * const Harness = Layer.mergeAll(
 *   AnthropicAI.HarnessLive,
 *   AnthropicAI.CodingTools,
 *   AI.DefaultModel(Smart),
 *   SmartLive,
 * );
 * ```
 *
 * @layer
 * @provides AI.Bash
 * @provides AI.Read
 * @provides AI.Edit
 * @provides AI.Write
 * @provides AI.Grep
 * @provides AI.Glob
 */
export const CodingTools = Layer.mergeAll(Bash, Read, Edit, Write, Grep, Glob);
