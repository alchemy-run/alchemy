import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import type { Tally } from "./plain.ts";
import { Default } from "./pool.ts";
import { Sessions } from "./resources.ts";

/**
 * A Worker written without Effect: its module is bundled as it is, and its
 * `env` names what the module is handed and the class it exports.
 */
export const Plain = Workerd.Worker("Plain", {
  main: `${import.meta.dirname}/plain.ts`,
  env: {
    NOTES: Sessions,
    TALLY: Workerd.DurableObject<Tally>("Tally"),
    GREETING: "from a plain Worker",
  },
}).pipe(Effect.provide(Default));

export type PlainEnv = Workerd.InferEnv<typeof Plain>;
