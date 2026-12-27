import * as Output from "../Output.ts";
import { sanitizeKey } from "../RuntimeContext.ts";
import { crc32c } from "./crc32c.ts";

/**
 * The name a host binds `resource` under: its logical id, or for a ref to
 * another stack or stage, the id with that stack and stage.
 *
 * A ref's `LogicalId` is its target's, so a resource and its ref from another
 * stage have the same one, and a binding named after it would replace the
 * other. The deploy and the running host each compute the name, so it depends
 * on the resource alone.
 *
 * ```ts
 * bindingName(Content)                                  // "Content"
 * bindingName(Bucket.ref("Content"))                    // "Content"
 * bindingName(Bucket.ref("Content", { stage: "live" })) // "Content_live_<hash>"
 * ```
 *
 * The hash keeps refs apart whose parts join to the same text, such as the
 * stages `a-b` and `a_b`.
 */
export const bindingName = (resource: { readonly LogicalId: string }): string => {
  if (!Output.isRefExpr(resource)) return resource.LogicalId;
  const { resourceId, stack, stage } = resource;
  if (stack === undefined && stage === undefined) return resourceId;
  const hash = crc32c(JSON.stringify([resourceId, stack ?? null, stage ?? null]));
  return [
    ...[resourceId, stack, stage].filter((part) => part !== undefined).map(sanitizeKey),
    hash.toString(16).padStart(8, "0"),
  ].join("_");
};
