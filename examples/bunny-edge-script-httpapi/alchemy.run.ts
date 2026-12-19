import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";
import { Jobs } from "./src/resources.ts";

export default Alchemy.Stack(
  "BunnyEdgeScriptHttpApiExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const jobs = yield* Jobs;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      scriptId: api.scriptId,
      zoneName: jobs.name,
      region: jobs.region,
      password: jobs.password,
    };
  }),
);
