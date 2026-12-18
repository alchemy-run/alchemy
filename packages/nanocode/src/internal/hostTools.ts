import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import { toolHandler } from "@alchemy.run/ai/Process";
import {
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

export function hostTools(refs: readonly unknown[]) {
  let codeMode = false;
  const listed = new Set<unknown>();
  const visit = (ref: unknown) => {
    if (isCodeMode(ref)) codeMode = true;
    if (isToolGroup(ref) || isCodeMode(ref)) ref.tools.forEach(visit);
    else listed.add(ref);
  };
  refs.forEach(visit);
  return { listed, codeMode };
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
