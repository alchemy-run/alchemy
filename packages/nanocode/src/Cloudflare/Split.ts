import { DurableObject } from "@alchemy.run/cloudflare/Workers/DurableObject";
import {
  Worker,
  type WorkerBindingProps,
  type WorkerProps,
} from "@alchemy.run/cloudflare/Workers/Worker";
import { WorkerEntrypoint } from "@alchemy.run/cloudflare/Workers/WorkerEntrypoint";
import * as Effect from "effect/Effect";
import { siblingWorker } from "../internal/siblingWorker.ts";

export interface SplitProps extends Pick<
  WorkerProps<WorkerBindingProps>,
  | "access"
  | "build"
  | "compatibility"
  | "domain"
  | "env"
  | "limits"
  | "observability"
  | "workersDev"
> {
  /** Native Worker module exporting the default fetch handler and SessionRunner. */
  main: string;
  /** Private service that rechecks grants for active sessions. */
  authority?: Worker;
}

/**
 * Deploy Nanocode's HTTP and WebSocket API on two Workers. The runner owns
 * model credentials and WebAssembly. A private Worker hosts the SQLite
 * Durable Objects and calls the runner over RPC for alarms and socket turns.
 *
 * The runner is private by default. Supply a domain or enable workersDev to
 * accept external requests. Create the runner with `Split.create` from
 * `@alchemy.run/nanocode/Cloudflare/SessionRunner`, with hands set to "attached".
 * Configure authentication and model egress there. The SESSIONS binding is reserved.
 *
 * ### Deploying a runner
 * **Example:** A runner behind a private gateway
 * ```ts
 * const { runner } = yield* Split("Agent", {
 *   main: "./src/runner.ts",
 *   env: { EGRESS: gateway },
 * });
 * ```
 */
export const Split = (id: string, { authority, ...props }: SplitProps) =>
  Effect.gen(function* () {
    const objects = yield* Worker(`${id}Objects`, {
      main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/SessionObjects"),
      workersDev: false,
      compatibility: props.compatibility,
      env: {
        ...(authority ? { AUTH: authority } : {}),
        AgentSession: DurableObject("AgentSession"),
        RUNNER: WorkerEntrypoint(yield* siblingWorker(id), "SessionRunner"),
      },
    });
    const runner = yield* Worker(id, {
      ...props,
      workersDev: props.workersDev ?? false,
      env: {
        ...props.env,
        SESSIONS: DurableObject("AgentSession", { scriptName: objects.workerName }),
      },
    });
    return { runner, objects };
  });
