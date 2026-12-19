import * as Convex from "@alchemy.run/convex";
import * as Cron from "effect/Cron";
import * as Layer from "effect/Layer";
import { Archive, ArchiveLive } from "./archive.ts";
import { Headlines } from "./headlines.ts";
import { PrintLive } from "./print.node.ts";
import { Print } from "./print.ts";
import { Publish, PublishLive } from "./publish.ts";
import { Read, ReadLive } from "./read.ts";
import { Submit, SubmitLive } from "./submit.ts";

export const Press = Convex.Server("Press", {
  functions: [Submit, Read, Publish, Print],
  schema: [Headlines],
  components: [Archive],
  crons: [Convex.cronJob("Publish", Cron.parseUnsafe("0 0 * * *"), Publish)],
});

export const handlers = Press.make().pipe(
  Layer.provide([SubmitLive, ReadLive, PublishLive, PrintLive]),
);

export default handlers.pipe(Press.register({ main: import.meta.url }), Layer.provide(ArchiveLive));
