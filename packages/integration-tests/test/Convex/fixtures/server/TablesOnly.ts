import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import { Headlines } from "./headlines.ts";

export default Convex.Server(
  "Tables",
  { main: import.meta.url, functions: [], schema: [Headlines] },
  Layer.empty,
);
