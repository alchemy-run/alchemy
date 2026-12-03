import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import { isEffectOf } from "alchemy/Util/effect";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";

/**
 * Lift a name input (a literal, an Output, or a Config/Effect-valued
 * name) into an Output so it can feed plan-time derivations.
 *
 * @internal
 */
export const asNameOutput = (name: Input<string>): Output.Output<string> =>
  Output.asOutput(
    (isEffectOf<string>(name) ? name.pipe(Effect.orDie) : name) as
      | string
      | Output.Output<string>
      | Effect.Effect<string>,
  );

/**
 * The account-global name Alchemy generates for a Workflow it creates: the
 * stack, logical ID and stage, then the resource's instance ID, so a Workflow
 * created again (replaced, or deployed after a destroy) never takes the name of
 * one Cloudflare is still deleting. Instances started on a Workflow recreated
 * under a name deleted moments before can vanish (`InstanceNotFound`).
 *
 * @internal
 */
export const workflowPhysicalName = (id: string, instanceId: string) =>
  createPhysicalName({ id, instanceId, lowercase: true, maxLength: 64 });

/**
 * The name Alchemy generated for a Workflow before names carried the instance
 * ID: from the host Worker's name and the exported class. Workflows deployed
 * under it keep it; `read` looks for it when state has no name.
 *
 * @internal
 */
export const generateWorkflowName = Effect.fn(function* (scriptName: string, className: string) {
  const base = `${scriptName}-${className}`.toLowerCase().replaceAll(/[^a-z0-9-]/g, "-");
  const hash = yield* sha256(base);
  const suffix = `-${hash.slice(0, 8)}`;
  // Trim trailing dashes left by mid-name truncation so the result never
  // contains a `--` seam.
  const head = base.slice(0, 64 - suffix.length).replace(/-+$/, "");
  return `${head}${suffix}`;
});
