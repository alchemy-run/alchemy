import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import { CodingTools } from "@alchemy.run/ai/CodingTools";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import { isDelegation, isMentionable, toolHandler } from "@alchemy.run/ai/Process";
import {
  isTool,
  isToolGroup,
  isToolTag,
  parametersJsonSchema,
  type AnyTool,
  type AnyToolTag,
  type ToolSpec,
  type ToolTagService,
} from "@alchemy.run/ai/Tool";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

export const describe = (name: string, spec: ToolSpec): Contracts.HostTool => ({
  name,
  description: spec.description,
  parameters: { ...parametersJsonSchema(spec) },
  effect: spec.replay === "safe" ? "idempotent" : "external",
});

type CodingTool = (typeof CodingTools.tools)[number]["toolName"];

/** What each backend's model calls the tools of a native workspace. It searches with its shell. */
const nativeNames: Record<Contracts.ModelProvider, Record<CodingTool, string>> = {
  claude: { bash: "Bash", read: "Read", edit: "Edit", write: "Write", grep: "Bash", glob: "Bash" },
  codex: {
    bash: "exec_command",
    read: "exec_command",
    edit: "apply_patch",
    write: "apply_patch",
    grep: "exec_command",
    glob: "exec_command",
  },
  pi: { bash: "bash", read: "read", edit: "edit", write: "write", grep: "bash", glob: "bash" },
  antigravity: {
    bash: "run_command",
    read: "read_file",
    edit: "edit_file",
    write: "write_file",
    grep: "run_command",
    glob: "run_command",
  },
};

/** What the model calls `tool`, where `native` is the backend whose workspace has the coding tools. */
export const toolNameOn = (tool: AnyTool | AnyToolTag, native?: Contracts.ModelProvider) => {
  const coding = native && CodingTools.tools.find((tag) => tag === tool);
  return coding ? nativeNames[native][coding.toolName] : tool.toolName;
};

/** The coding tools of `listed` that Nanocode's workspace provides, and whether it has the whole group. */
export const nativeTools = (listed: ReadonlySet<unknown>, context: Context.Context<never>) => {
  const native = CodingTools.tools.filter((tag) => {
    if (!listed.has(tag)) return false;
    const impl = Context.getUnsafe(context, tag as unknown as Context.Key<never, ToolTagService>);
    return impl.kind === "native" && impl.engine === "nanocode";
  });
  return { native, full: native.length === CodingTools.tools.length };
};

export const mixedTools =
  "Nanocode Code Mode applies to the whole session. Put all tools inside AI.CodeMode or use only direct tools.";

export function hostTools(refs: readonly unknown[]) {
  let codeMode = false;
  const listed = new Set<unknown>();
  let direct = false;
  const visit = (ref: unknown, program: boolean) => {
    if (isToolGroup(ref) || isCodeMode(ref)) {
      const nested = program || isCodeMode(ref);
      for (const tool of ref.tools) visit(tool, nested);
    } else {
      listed.add(ref);
      // These come with a process, and are called the way its own tools are.
      if (isDelegation(ref)) return;
      if (isTool(ref) || isToolTag(ref) || isMcpServer(ref) || isMentionable(ref)) {
        if (program) codeMode = true;
        else direct = true;
      }
    }
  };
  for (const ref of refs) visit(ref, false);
  return { listed, codeMode, mixed: codeMode && direct };
}

export const resolveHostTool = Effect.fn(function* (ref: AnyTool | AnyToolTag) {
  const context = yield* Effect.context<never>();
  if (isToolTag(ref)) {
    const impl = Context.getUnsafe(context, ref as unknown as Context.Key<never, ToolTagService>);
    if (impl.kind === "native")
      return yield* failure("Cannot use " + impl.engine + " tool " + ref.toolName + " on Nanocode");
    return impl;
  }
  const spec: ToolSpec = ref.spec;
  return { spec, handler: yield* toolHandler(ref, context) };
});
