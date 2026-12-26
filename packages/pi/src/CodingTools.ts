import * as AI from "@alchemy.run/ai";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import { Glob, Grep } from "@alchemy.run/ai/SandboxCodingTools";
import type { ToolTagClass } from "@alchemy.run/ai/Tool";
import { CodingTools as PiCodingTools } from "@earendil-works/pi-durable/tools";
import { framed } from "alchemy/CapabilityGraph";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ENGINE, type NativeTool } from "./Tool.ts";

/**
 * One of Pi's own tools as the implementation of a tool tag. It works on
 * files or a shell, so the Layer requires `AI.Sandboxes`.
 */
const native = <Self>(tag: ToolTagClass<Self, string>): Layer.Layer<Self, never, Sandboxes> =>
  Effect.gen(function* () {
    const sandboxes = yield* Sandboxes;
    const registration = (PiCodingTools.tools ?? []).find((tool) => tool.name === tag.toolName);
    if (registration === undefined) {
      return yield* Effect.die(new Error(`Pi's coding tools have no "${tag.toolName}"`));
    }
    return tag.native(ENGINE, { registration, sandboxes } satisfies NativeTool);
  }).pipe(
    // Under the tool's frame: the sandbox is recorded as what it reaches.
    framed("Tool", tag.toolName),
    Layer.unwrap,
  );

/** Pi's `bash` as `AI.Bash`: run a shell command in the conversation's sandbox. */
export const Bash = native(AI.Bash);
/** Pi's `read` as `AI.Read`: text with line numbers, or an image. */
export const Read = native(AI.Read);
/** Pi's `edit` as `AI.Edit`: replace exact text in a file. */
export const Edit = native(AI.Edit);
/** Pi's `write` as `AI.Write`: write a whole file, creating its directories. */
export const Write = native(AI.Write);

/** Pi has no search tools of its own: its `grep` and `glob` are the ones every harness can run in a sandbox. */
export { Grep, Glob };

/**
 * A Layer for every tool in `AI.CodingTools`: Pi's own `bash`, `read`,
 * `edit` and `write`, and a `grep` and `glob` that run in the sandbox.
 */
export const CodingTools = Layer.mergeAll(Bash, Read, Edit, Write, Grep, Glob);
