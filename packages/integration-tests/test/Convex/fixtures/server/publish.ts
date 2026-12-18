import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headlines } from "./headlines.ts";

export class Publish extends Convex.Mutation<Publish>()("press:publish", {
  internal: true,
  args: Schema.Struct({}),
}) {}

export const PublishLive = Layer.succeed(
  Publish,
  Effect.fn(function* () {
    yield* Headlines.query().collect;
  }),
);
