import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Hash } from "./hash.ts";

export const HashInNode = Layer.succeed(Hash, {
  main: import.meta.url,
  runtime: "node",
  handler: Effect.fn(function* ({ text }) {
    if (text === "") return yield* Effect.fail("Nothing to hash");
    return { digest: createHash("sha256").update(text).digest("hex"), runtime: "node" };
  }),
});
