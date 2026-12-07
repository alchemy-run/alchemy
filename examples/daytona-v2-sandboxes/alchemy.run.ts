// alchemy.run.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";
import { Warm } from "./src/Images.ts";

export default Alchemy.Stack(
  "DaytonaV2Sandboxes",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), DaytonaV2.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const warm = yield* Warm;
    const api = yield* Api;
    return { url: api.url.as<string>(), image: warm.name };
  }),
);
