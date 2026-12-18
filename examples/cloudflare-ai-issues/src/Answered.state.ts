import * as AI from "@alchemy.run/ai";
import * as Schema from "effect/Schema";

/** How many answers a session has posted on its issue. */
export class Answered extends AI.ThreadState("answered", {
  schema: Schema.Struct({ count: Schema.Number }),
  initial: { count: 0 },
}) {}
