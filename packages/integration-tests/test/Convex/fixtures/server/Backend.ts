import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import { Headlines } from "./headlines.ts";
import { PrintLive } from "./print.node.ts";
import { Print } from "./print.ts";
import { Read, ReadLive } from "./read.ts";
import { Submit, SubmitLive } from "./submit.ts";

export default Convex.Server(
  "Press",
  { main: import.meta.url, functions: [Submit, Read, Print], schema: [Headlines] },
  Layer.mergeAll(SubmitLive, ReadLive, PrintLive),
);
