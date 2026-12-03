/**
 * The names a binding that makes resources at runtime gives them.
 *
 * Buckets, indexes, D1 databases and KV namespaces carry no tags and have no
 * parent, and a binding's token reaches every one on the account. So a
 * binding names everything it makes with a prefix of its own, and its `get`,
 * `list` and `delete` only ever address names with that prefix: nothing it
 * didn't make is listed or deleted.
 *
 * The prefix starts with a fixed-length hash of the stack, scope and stage,
 * then follows the physical-name convention (`createPhysicalName`: stack, id,
 * stage) with the binding's scope in place of a resource's id:
 * `s<hash>-<stack>-<scope>-<stage>-`, lowercased to letters, digits and
 * hyphens, the readable part cut to fit. The hash leads because `-` both
 * separates the parts and appears inside them: stage `live`'s
 * `platform-tenants-live-` would otherwise begin stage `live_dev`'s
 * `platform-tenants-live-dev-`, and its `list` and `delete` would reach the
 * other stage's names. Two prefixes with different hashes differ inside their
 * fixed-length head, so neither begins the other.
 *
 * @internal
 */

/** FNV-1a, 64 bits, in base 36 padded to 13 characters: fixed-length, stable, sync, runs anywhere. */
const hash64 = (value: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < value.length; i++) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(36).padStart(13, "0");
};

/**
 * The prefix of every name a binding scoped to `scope` makes: at most
 * `maxLength` characters, unique to the stack, scope and stage, and the same
 * each time it is computed.
 *
 * @internal
 */
export const scopedPrefix = (
  parts: { stack: string; scope: string; stage: string },
  maxLength: number,
): string => {
  // A letter first: some services' names must start with one.
  const head = `s${hash64(JSON.stringify([parts.stack, parts.scope, parts.stage]))}-`;
  const readable = `${parts.stack}-${parts.scope}-${parts.stage}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-");
  const room = maxLength - head.length - 1;
  return room > 0 ? `${head}${readable.slice(0, room)}-` : head;
};
