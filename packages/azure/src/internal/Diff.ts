import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";

/** The props a resource is placed by: Azure can't change either in place. */
export type Placement = "resourceGroup" | "location";

const sameGroup = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// `West Europe` and `westeurope` name the same region.
const sameLocation = (a: string, b: string) =>
  a.replace(/\s/g, "").toLowerCase() === b.replace(/\s/g, "").toLowerCase();

/**
 * The `diff` of a resource whose props are not all resolved yet.
 *
 * Azure can't move a resource to another resource group or region, so a
 * change to either replaces it, even while other props wait on Outputs. A
 * resource group's name and location are stable across its updates, so an
 * unresolved one means the group (or the resource it was read from) is being
 * created or replaced, and this resource moves with it.
 *
 * `placement` lists the props this resource's own `diff` treats as
 * immutable; the rest of that `diff` runs once every prop resolves.
 *
 * The replacement deletes the old resource first when `deleteFirst` is set
 * (a parent holds one of it), or when a pinned `name` stays in the same
 * resource group: two resources can't share that name there.
 */
export const replaceOnMove = (
  news: Input<object>,
  output: { resourceGroup?: string; location?: string },
  placement: ReadonlyArray<Placement>,
  options: { deleteFirst?: boolean } = {},
) => {
  const desired = news as {
    name?: Input<string>;
    resourceGroup?: Input<string>;
    location?: Input<string>;
  };
  const moved = (key: Placement) => {
    const next = desired[key];
    const current = output[key];
    if (next === undefined || current === undefined) return false;
    if (!isResolved(next)) return true;
    return key === "location" ? !sameLocation(next, current) : !sameGroup(next, current);
  };
  if (!placement.some(moved)) return undefined;
  const pinnedInPlace =
    typeof desired.name === "string" &&
    (!placement.includes("resourceGroup") || !moved("resourceGroup"));
  return { action: "replace", deleteFirst: options.deleteFirst ?? pinnedInPlace } as const;
};
