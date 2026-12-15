import * as Dbos from "@alchemy.run/dbos";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../Workflows/conformance/app.ts";
import { Journal } from "../../Workflows/conformance/journal.ts";
import { WorkflowsLive } from "../../Workflows/conformance/workflows.ts";
import { serve } from "./serve.ts";

// Record what actually ran outside the workflow's replay journal.
class Log extends Dbos.DurableObject<Log>()(
  "Log",
  Effect.gen(function* () {
    const { storage } = yield* Dbos.DurableObjectState;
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

const Live = WorkflowsLive.pipe(
  Layer.provideMerge(Layer.merge(Dbos.layerDurableObjectEngine(), JournalLive)),
);

serve(() =>
  Effect.gen(function* () {
    const services = yield* Layer.build(Live);
    const { fetch } = yield* Effect.provideContext(app, services);
    return fetch;
  }),
);
