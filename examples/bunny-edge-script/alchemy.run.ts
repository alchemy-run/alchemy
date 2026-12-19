import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api, { Files } from "./src/Api.ts";

export default Alchemy.Stack(
  "BunnyEdgeScriptExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const files = yield* Files;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      scriptId: api.scriptId,
      zoneName: files.name,
      region: files.region,
      password: files.password,
    };
  }),
);
