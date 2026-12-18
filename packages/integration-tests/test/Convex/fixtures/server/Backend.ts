import * as Convex from "@alchemy.run/convex";
import * as Cron from "effect/Cron";
import * as Layer from "effect/Layer";
import { Headlines } from "./headlines.ts";
import { PrintLive } from "./print.node.ts";
import { Print } from "./print.ts";
import { Publish, PublishLive } from "./publish.ts";
import { Read, ReadLive } from "./read.ts";
import { Submit, SubmitLive } from "./submit.ts";

export default Convex.Server(
  "Press",
  {
    main: import.meta.url,
    functions: [Submit, Read, Publish, Print],
    schema: [Headlines],
    crons: [Convex.cronJob("Publish", Cron.parseUnsafe("0 0 * * *"), Publish)],
  },
  Layer.mergeAll(SubmitLive, ReadLive, PublishLive, PrintLive),
);
