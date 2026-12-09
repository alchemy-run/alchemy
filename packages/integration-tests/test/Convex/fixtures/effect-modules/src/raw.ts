// A mutation that writes to the table `messages` without the table's schema
// of Effect. So only the schema that the backend holds can refuse the write.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class InsertRaw extends Convex.Mutation<InsertRaw>()("raw:insert", {
  // The table wants a string here.
  args: Schema.Struct({ channel: Schema.Number }),
}) {}

export class RawModule extends Convex.Module<RawModule>()(
  { main: import.meta.url, functions: [InsertRaw] },
  Layer.succeed(
    InsertRaw,
    Effect.fn(function* ({ channel }) {
      yield* Convex.Writer.use((db) =>
        Effect.promise(() => db.insert("messages", { channel, body: "raw" })),
      );
    }),
  ),
) {}
