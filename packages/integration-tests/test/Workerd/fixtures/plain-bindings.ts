import * as Workerd from "@alchemy.run/workerd";
import type { Tally } from "./plain.ts";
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
});

export type PlainEnv = Workerd.InferEnv<typeof Plain>;
