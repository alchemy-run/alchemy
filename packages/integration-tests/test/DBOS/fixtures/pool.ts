import { setTimeout } from "node:timers/promises";
import * as DBOS from "@alchemy.run/dbos";
import { DBOS as SDK } from "@dbos-inc/dbos-sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const worker = Layer.effectDiscard(
  Effect.gen(function* () {
    let closed = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
      }),
    );
    yield* Effect.sync(() =>
      SDK.registerWorkflow(
        async (drain = false) => {
          if (drain) await SDK.setEvent("started", true);
          return SDK.runStep(async () => {
            if (drain) await setTimeout(1500);
            if (closed) throw new Error("Worker scope closed before its workflows completed");
            return { executor: SDK.executorID, version: SDK.applicationVersion };
          });
        },
        { name: "IdentifyWorker" },
      ),
    );
  }),
);

const queue = await Effect.runPromise(Config.String("QUEUE_NAME"));
await DBOS.runWorker(worker, { runMigrations: false, listenQueues: [queue] });
