import * as Docker from "@alchemy.run/docker";
import * as Workerd from "@alchemy.run/workerd";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/api.ts";
import { Default } from "./src/cluster.ts";

export default Alchemy.Stack(
  "WorkerdEffectWorkflows",
  {
    providers: Layer.mergeAll(Docker.providers(), Workerd.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
    // The pool every Worker of the Stack runs on.
  }).pipe(Effect.provide(Default)),
);
