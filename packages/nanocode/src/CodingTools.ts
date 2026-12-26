import { Bash, Edit, Glob, Grep, Read, Write } from "@alchemy.run/ai/CodingTools";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import * as Layer from "effect/Layer";

/**
 * The full AI.CodingTools group uses Nanocode's native workspace.
 * Individual tags use the shared AI sandbox handlers. A subset disables
 * the native workspace even when the model specifies a workspace root.
 *
 * @layer
 * @provides AI.CodingTools
 */
export const CodingTools = Layer.mergeAll(
  Layer.effect(Sandboxes, Sandboxes),
  Bash.native("nanocode", Bash),
  Read.native("nanocode", Read),
  Write.native("nanocode", Write),
  Edit.native("nanocode", Edit),
  Glob.native("nanocode", Glob),
  Grep.native("nanocode", Grep),
);
