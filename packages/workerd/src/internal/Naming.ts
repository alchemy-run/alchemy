/**
 * Names every pool Layer shares, kept apart from the bundling in
 * `PoolHost.ts` so a Worker that bundles a pool Layer never pulls in the
 * bundler.
 *
 * @internal
 */
import { createHash } from "node:crypto";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";

const hashOf = (text: string) => Effect.sync(() => createHash("sha256").update(text).digest("hex"));

/** `label` as a lowercase name of at most `max` characters, ending in a hash when shortened. */
export const shorten = Effect.fn(function* (label: string, max: number) {
  const clean = label
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 9).replace(/-+$/, "")}-${(yield* hashOf(clean)).slice(0, 8)}`;
});

/**
 * `${stack}-${stage}-${id}` as a lowercase DNS label of at most `max`
 * characters. A longer one keeps its start and ends in a hash of the whole.
 */
export const stackDnsLabel = Effect.fn(function* (id: string, max = 63) {
  const stack = yield* Stack;
  return yield* shorten(`${stack.name}-${stack.stage}-${id}`, max);
});

/** The first port a pool gives a Worker's socket. */
export const PORT_BASE = 20000;
/** How many ports a pool chooses from. */
export const PORT_RANGE = 20000;

/**
 * The port a Worker's socket listens on, on every node of its pool: chosen
 * from the Worker's name, so it is the same on every deploy and no Worker's
 * port depends on which others the pool hosts.
 */
export const portOf = (name: string) =>
  hashOf(name).pipe(
    Effect.map((hash) => PORT_BASE + (Number.parseInt(hash.slice(0, 8), 16) % PORT_RANGE)),
  );

/** The port a pool's nodes reach each other on. */
export const CLUSTER_PORT = 7000;
