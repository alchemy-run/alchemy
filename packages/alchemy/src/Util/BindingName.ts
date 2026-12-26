import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Output from "../Output.ts";
import { sanitizeKey } from "../RuntimeContext.ts";
import { StackContext } from "../StackContext.ts";
import { crc32c } from "./crc32c.ts";
import { isYieldableEffectLike } from "./effect.ts";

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

/**
 * Whether `target` is the `host` it is being bound to: the host's declaration,
 * the host itself, or a ref to it. A ref to the same logical id in another
 * stack or stage is a different resource.
 */
export const isHostResource = Effect.fnUntraced(function* (
  target: unknown,
  host: { readonly FQN: string; readonly LogicalId: string },
) {
  if (typeof target !== "function" && (typeof target !== "object" || target === null)) {
    return false;
  }
  if ("FQN" in target) return target.FQN === host.FQN;
  if (!("LogicalId" in target) || target.LogicalId !== host.LogicalId) return false;
  if (!Output.isRefExpr(target)) return true;
  const { stack, stage } = target;
  const current = Option.getOrUndefined(yield* Effect.serviceOption(StackContext));
  return (
    (stack === undefined || stack === current?.name) &&
    (stage === undefined || stage === current?.stage)
  );
});

/**
 * Whether a binding's `target` is a declaration to yield, rather than the
 * resource itself. A resolved ref is an Output, which is an Effect too, but
 * yielding it reads the target's attributes instead of returning it.
 */
export const isDeclaration = <A, E, R>(
  target: A | Effect.Effect<A, E, R>,
): target is Effect.Effect<A, E, R> => isYieldableEffectLike(target) && !Output.isOutput(target);
