import { ClusterObjects, layerObjectHost, providers } from "@alchemy.run/effect-cluster";
import { bootstrap, pool } from "@alchemy.run/effect-cluster/Runner";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const Objects = layerObjectHost("StandaloneObjects", { main: import.meta.url, pool }).pipe(
  Layer.provide(providers()),
);

const App = Layer.effectDiscard(
  Effect.gen(function* () {
    const objects = yield* ClusterObjects;
    if (objects.runner === undefined) {
      return yield* Effect.die(new Error("Expected an object host on the runner"));
    }
    // Stop after Construction so the test needs no database or listening ports.
    console.log("Object host constructed");
    process.exit(0);
  }),
).pipe(Layer.provide(Objects));

await bootstrap([{ name: "App", value: App }]);
