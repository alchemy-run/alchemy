import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Print } from "./print.ts";
import { Read } from "./read.ts";

export const PrintLive = Layer.succeed(
  Print,
  Effect.fn(function* () {
    const { title, headlines } = yield* Convex.run(Read, {});
    return createHash("sha256")
      .update([title, ...headlines].join("\n"))
      .digest("hex");
  }),
);
