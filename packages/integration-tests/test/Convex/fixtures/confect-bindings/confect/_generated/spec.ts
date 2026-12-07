import { GroupSpec as GroupSpec_, Spec } from "@confect/core";
import outboxSpec from "../outbox.spec";

/**
 * Function contract for the application, assembled from its group specs. Use it
 * to inspect the complete function tree without loading handler implementations
 * or evaluating the functions' schema factories.
 *
 * @category models
 */
const spec: Spec.Spec<{
  readonly outbox: GroupSpec_.NamedAt<typeof outboxSpec, "outbox">;
}> = Spec.fromGroups({
  ["outbox"]: outboxSpec,
}) as typeof spec;

export default spec;
