import { Bash, Edit, Glob, Grep, Read, Write } from "@alchemy.run/ai/CodingTools";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import * as Layer from "effect/Layer";

/**
 * Bind AI.CodingTools to Nanocode's workspace in the session sandbox.
 * Nanocode chooses the tools and argument schemas for the active backend.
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
