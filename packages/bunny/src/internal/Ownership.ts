/**
 * bunny.net has no tags or labels, so the only mark Alchemy can leave on a
 * resource is its generated name: `createPhysicalName` ends every name with
 * `-` and 16 base32 characters of the instance id (`a-z2-7`), after the
 * stack, logical id and stage.
 *
 * `list` uses this so `alchemy unsafe nuke` only enumerates resources
 * Alchemy named. A resource created under a name the user chose is not
 * listed; it is still deleted with its stack.
 */
const PHYSICAL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+){2,}-[a-z2-7]{16,24}$/;

/** True when `name` has the shape of a lowercase `createPhysicalName` result. */
export const looksAlchemyNamed = (name: string | null | undefined): boolean =>
  typeof name === "string" && PHYSICAL_NAME.test(name);
