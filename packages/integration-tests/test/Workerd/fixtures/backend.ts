import * as Workerd from "@alchemy.run/workerd";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";

export class Refused extends Data.TaggedError("Refused")<{ readonly reason: string }> {}

/**
 * A second Worker of the pool, as the Workers that call it see it: its
 * methods, without its implementation. A caller's bundle holds only this.
 */
export class Backend extends Workerd.Worker<
  Backend,
  {
    greet: (name: string) => Effect.Effect<string>;
    refuse: (reason: string) => Effect.Effect<never, Refused>;
    // It calls a Durable Object, which only a running Worker can.
    addNote: (book: string, text: string) => Effect.Effect<string[], never, RuntimeContext>;
  }
>()("Backend") {}
