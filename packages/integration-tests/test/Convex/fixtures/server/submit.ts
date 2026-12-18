import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headline, Headlines } from "./headlines.ts";

export class Submit extends Convex.Mutation<Submit>()("press:submit", {
  args: Headline,
  returns: Schema.Boolean,
}) {}

export const SubmitLive = Layer.succeed(
  Submit,
  Effect.fn(function* (entry) {
    yield* Headlines.insert(entry);
    return true;
  }),
);
