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

/**
 * A name over the resource's `maxLength` is cut differently: the prefix is
 * sliced wherever the limit falls, often mid-word, and 8 characters of hash
 * plus the 16 of the instance id follow with no `-` between
 * (`bunny-scripting-edgescri` + 24 characters).
 */
const TRUNCATED_PHYSICAL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)+[a-z2-7]{24}$/;

/** True when `name` has the shape of a lowercase `createPhysicalName` result. */
export const looksAlchemyNamed = (name: string | null | undefined): boolean =>
  typeof name === "string" && (PHYSICAL_NAME.test(name) || TRUNCATED_PHYSICAL_NAME.test(name));
