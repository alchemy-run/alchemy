import * as Convex from "@alchemy.run/convex";
import * as Cron from "effect/Cron";
import * as Layer from "effect/Layer";
import ArchiveLive, { Archive } from "./archive.ts";
import { Headlines } from "./headlines.ts";
import { HttpLive, Latest, Post } from "./http.ts";
import { PrintLive } from "./print.node.ts";
import { Print } from "./print.ts";
import { Publish, PublishLive } from "./publish.ts";
import { Read, ReadLive } from "./read.ts";
import { Submit, SubmitLive } from "./submit.ts";

// Vault must be able to load without evaluating this module.
Reflect.set(globalThis, "__pressLoaded", true);

export const Press = Convex.Server("Press", {
  functions: [Submit, Read, Publish, Print],
  schema: [Headlines],
  components: [Archive],
  crons: [Convex.cronJob("Publish", Cron.parseUnsafe("0 0 * * *"), Publish)],
  http: [Latest, Post],
});

export const handlers = Layer.mergeAll(SubmitLive, ReadLive, PublishLive, PrintLive, HttpLive);

export default Press.make({ main: import.meta.url }, Layer.mergeAll(handlers, ArchiveLive));
