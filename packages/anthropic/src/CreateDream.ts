import type * as dreams from "@distilled.cloud/anthropic/unstable/beta_dreams";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Body } from "./internal/Request.ts";

/** A dream as the API reports it: its inputs, status, outputs and usage. */
export type Dream = dreams.BetaDream;

/** What a dream reads, which model runs it, and where its result goes. */
export type CreateDreamOptions = Body<dreams.CreateDreamRequest>;

/** Which dreams to list. */
export type ListDreamsOptions = Pick<
  dreams.ListDreamsRequest,
  "include_archived" | "statuses__" | "created_at_gt_" | "created_at_lt_"
>;

/** Start dreams, and read how they ended. */
export interface DreamsClient {
  /** Starts a dream. It runs in the background; poll `get` until its status is terminal. */
  create(
    options: CreateDreamOptions,
  ): Effect.Effect<Dream, dreams.CreateDreamError, RuntimeContext>;
  /** The dream with this id (`drm_…`), or `undefined`. */
  get(dreamId: string): Effect.Effect<Dream | undefined, dreams.GetDreamError, RuntimeContext>;
  /** The workspace's dreams, newest first, read page by page as the stream is pulled. */
  list(options?: ListDreamsOptions): Stream.Stream<Dream, dreams.ListDreamsError, RuntimeContext>;
  /** Cancels a dream that is pending or running. */
  cancel(dreamId: string): Effect.Effect<Dream, dreams.CancelDreamError, RuntimeContext>;
  /** Archives a dream that has ended: it leaves the default listing. */
  archive(dreamId: string): Effect.Effect<Dream, dreams.ArchiveDreamError, RuntimeContext>;
}

/**
 * Start dreams from your own code. A dream is a background run that reads a
 * memory store, and optionally past sessions, and writes a tidied memory
 * store: duplicates merged, stale notes dropped, lessons from the sessions
 * added.
 *
 * A dream is a run, not configuration: start one on a schedule or after a
 * session ends, then read its `outputs` for the store it wrote.
 * @see https://platform.claude.com/docs/en/managed-agents/dreams
 *
 * Dreams belong to the workspace of the API key and are not deleted when
 * the stack is destroyed.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Starting a dream
 * **Example:** Tidy a memory store into a new one
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const dreams = yield* Anthropic.CreateDream();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         const memoryStoreId = url.searchParams.get("memoryStoreId") ?? "";
 *         const dream = yield* dreams.create({
 *           model: "claude-sonnet-4-5",
 *           inputs: [{ type: "memory_store", memory_store_id: memoryStoreId }],
 *         });
 *         return yield* HttpServerResponse.json({ dreamId: dream.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateDreamHttp)),
 * ) {}
 * ```
 *
 * ### Reading a dream
 * **Example:** Wait for a dream to end
 * ```typescript
 * const ended = yield* dreams.get(dream.id).pipe(
 *   Effect.repeat({
 *     schedule: Schedule.spaced("10 seconds"),
 *     until: (dream) => dream?.status !== "pending" && dream?.status !== "running",
 *     times: 60,
 *   }),
 * );
 * ```
 *
 * @binding
 * @product Dream
 */
export interface CreateDream extends Binding.Service<
  CreateDream,
  "Anthropic.CreateDream",
  () => Effect.Effect<DreamsClient>
> {}

export const CreateDream = Binding.Service<CreateDream>("Anthropic.CreateDream");
