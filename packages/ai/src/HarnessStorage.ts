/**
 * What a harness that runs on a service keeps beside it.
 *
 * @module
 */
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { HarnessError } from "./Harness.ts";

/**
 * What a harness remembers beside the service that runs its sessions. A
 * Managed Agents harness (`AIAWS.ManagedAgentsHarness`,
 * `AIAnthropic.ManagedAgentsHarness`) keeps which session of the service
 * each of yours is, and which messages were sent: the service keeps
 * everything else. `AIAWS.AgentCoreHarness` keeps each session's
 * transcript.
 *
 * Without one, a harness remembers for the life of the host only, and a
 * message's `requestId` stops being exactly-once when the host restarts.
 * Provide a storage Layer (`AIAWS.TableStorage`) wherever a host can
 * restart.
 */
export class HarnessStorage extends Context.Service<
  HarnessStorage,
  {
    readonly get: (key: string) => Effect.Effect<string | undefined, HarnessError, RuntimeContext>;
    /** Store `value` under `key` unless it has one. Says whether it was stored. */
    readonly create: (
      key: string,
      value: string,
    ) => Effect.Effect<boolean, HarnessError, RuntimeContext>;
    readonly put: (key: string, value: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
    /** Remove a value. Does nothing when there is none. */
    readonly delete: (key: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
  }
>()("AI.HarnessStorage") {}
