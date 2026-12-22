import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import { isMentionable, toolHandler } from "@alchemy.run/ai/Process";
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
