import { bootstrap } from "@alchemy.run/effect-cluster/internal/Bootstrap";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

await bootstrap([
  {
    name: "Lifetime",
    value: Layer.effectDiscard(Effect.addFinalizer(() => Effect.logInfo("runner finalized"))),
  },
]);
