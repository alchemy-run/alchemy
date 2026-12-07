import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FunctionImpl, GroupImpl } from "./_generated/server";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import messagesTable from "./_generated/tables/messages";
import messagesSpec from "./messages.spec";

const list = FunctionImpl.make(messagesSpec, "list", () =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader.table(messagesTable).index("by_creation_time").collect();
  }).pipe(Effect.orDie),
);

const add = FunctionImpl.make(messagesSpec, "add", ({ body }) =>
  Effect.gen(function* () {
    const writer = yield* DatabaseWriter;
    return yield* writer.table(messagesTable).insert({ body });
  }).pipe(Effect.orDie),
);

export default GroupImpl.make(messagesSpec).pipe(
  Layer.provide(list),
  Layer.provide(add),
  GroupImpl.finalize,
);
