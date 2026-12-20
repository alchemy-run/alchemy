import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import DiagnosticsLive, { Diagnostics } from "./Diagnostics.ts";
import { greet } from "./existing.ts";
import ShelfLive, { Save, Shelf } from "./Shelf.ts";

const Morning = Shelf.mount({ name: "morning", httpPrefix: "/am", env: { LABEL: "AM_LABEL" } });
const Evening = Shelf.mount({ name: "evening", httpPrefix: "/pm", env: { LABEL: "PM_LABEL" } });

class Publish extends Convex.Mutation<Publish>()("library:publish", {
  args: Schema.Struct({}),
}) {}
const PublishLive = Layer.succeed(
  Publish,
  Effect.fn(function* () {
    yield* Morning.run(Save, { headline: "Sunrise" });
    yield* Evening.run(Save, { headline: "Sunset" });
  }),
);

export const Library = Convex.Server("Library", {
  functions: [Publish, greet],
  components: [Morning, Evening, Diagnostics.mount({ httpPrefix: "/diagnostics" })],
  env: { AM_LABEL: "Breakfast", PM_LABEL: "Default" },
});
export default Library.make(
  { main: import.meta.url },
  Layer.mergeAll(PublishLive, ShelfLive, DiagnosticsLive),
);
