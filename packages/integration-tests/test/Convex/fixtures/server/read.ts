import * as Convex from "@alchemy.run/convex";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headlines } from "./headlines.ts";

export class Read extends Convex.Query<Read>()("press:read", {
  args: Schema.Struct({}),
  returns: Schema.Struct({ title: Schema.String, headlines: Schema.Array(Schema.String) }),
}) {}

export const ReadLive = Layer.effect(
  Read,
  Effect.gen(function* () {
    // Read at deploy, and pushed to the deployment as a variable.
    const title = yield* Config.String("PRESS_TITLE");
    return Effect.fn(function* () {
      const rows = yield* Headlines.query().collect;
      return { title, headlines: rows.map((row) => row.headline) };
    });
  }),
);
