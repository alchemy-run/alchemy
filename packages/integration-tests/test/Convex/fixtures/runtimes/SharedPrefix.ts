import * as Convex from "@alchemy.run/convex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HashInNode } from "./hash.live.ts";
import { Hash, Name } from "./hash.ts";

export const SharedPrefix = Convex.Server("SharedPrefix", { functions: [Name, Hash] });
export default SharedPrefix.make(
  { main: import.meta.url },
  Layer.mergeAll(
    HashInNode,
    Layer.succeed(Name, () => Effect.succeed("SHA-256")),
  ),
);
