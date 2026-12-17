import * as DBOS from "@alchemy.run/dbos";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../Workflows/conformance/app.ts";
import { Journal } from "../../Workflows/conformance/journal.ts";
import { WorkflowsLive } from "../../Workflows/conformance/workflows.ts";
import { serve } from "./serve.ts";

// Record what actually ran outside the workflow's replay journal.
class Log extends DBOS.DurableObject<Log>()(
  "Log",
  Effect.gen(function* () {
    const { storage } = yield* DBOS.DurableObjectState;
    const list = () => Effect.map(storage.get<string[]>("entries"), (entries) => entries ?? []);
    return {
      list,
      append: Effect.fn(function* (entry: string) {
        yield* storage.put("entries", [...(yield* list()), entry]);
      }),
    };
  }),
) {}

const JournalLive = Layer.effect(
  Journal,
  Effect.gen(function* () {
    const logs = yield* Log;
    return Journal.of({
      append: (id, entry) => logs.getByName(id).append(entry).pipe(Effect.orDie),
      list: (id) => logs.getByName(id).list().pipe(Effect.orDie),
    });
  }),
);

serve(() =>
  Effect.gen(function* () {
    // A native step cannot start another workflow directly. Register Log
    // here, then use a producer to keep its writes outside the replay log.
    yield* Log;
    const engine =
      process.env.WORKFLOW_ENGINE === "native"
        ? DBOS.Workflows.NativeEngine
        : DBOS.Workflows.layerDurableObjectEngine();
    const journal = JournalLive.pipe(
      Layer.provide(DBOS.layerRemoteObjectHost("App")),
      Layer.provide(
        DBOS.Client.layer({
          name: "alchemy-test",
          systemDatabaseUrl: yield* Config.Redacted("DATABASE_URL"),
        }),
      ),
    );
    const services = yield* Layer.build(
      WorkflowsLive.pipe(Layer.provideMerge(Layer.merge(engine, journal))),
    );
    const { fetch } = yield* Effect.provideContext(app, services);
    return fetch;
  }),
);
