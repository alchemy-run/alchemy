import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FunctionImpl, GroupImpl } from "./_generated/server";
import { Outbox } from "./Outbox";
import outboxSpec from "./outbox.spec";

const publish = FunctionImpl.make(outboxSpec, "publish", ({ body }) =>
  Effect.gen(function* () {
    const outbox = yield* Outbox;
    return yield* outbox.publish(body);
  }),
);

export default GroupImpl.make(outboxSpec).pipe(Layer.provide(publish), GroupImpl.finalize);
