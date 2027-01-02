import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Print } from "./print.ts";
import { Read } from "./read.ts";

export const PrintLive = Layer.succeed(Print, {
  main: import.meta.url,
  runtime: "node",
  handler: Effect.fn(function* () {
    const ctx = yield* Convex.ActionCtx;
    const { title, headlines } = yield* Effect.promise(() =>
      ctx.runQuery(Convex.reference(Read), {}),
    );
    return createHash("sha256")
      .update([title, ...headlines].join("\n"))
      .digest("hex");
  }),
});
