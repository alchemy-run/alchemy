import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Archive, Copy } from "./archive.ts";
import { Headline, Headlines } from "./headlines.ts";

export class Submit extends Convex.Mutation<Submit>()("press:submit", {
  args: Headline,
  returns: Schema.Boolean,
}) {}

export const SubmitLive = Layer.succeed(
  Submit,
  Effect.fn(function* (entry) {
    const headline = yield* Archive.run(Copy, entry);
    // A native read sees the Effect write in the same uncommitted transaction.
    const id = yield* Headlines.insert({ headline });
    const ctx = yield* Convex.MutationCtx;
    const row = yield* Effect.promise(() => ctx.db.get("headlines", id));
    return row?.headline === headline;
  }),
);
