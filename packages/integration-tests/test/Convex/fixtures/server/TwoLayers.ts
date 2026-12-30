import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

class Name extends Convex.Query<Name>()("layer:name", { returns: Schema.String }) {}

export const TwoLayers = Convex.Server("TwoLayers", { functions: [Name] });

const named = (name: string) =>
  TwoLayers.make(
    { main: import.meta.url },
    Layer.succeed(Name, () => Effect.succeed(name)),
  );
export const OtherLive = named("other");
export default named("default");
