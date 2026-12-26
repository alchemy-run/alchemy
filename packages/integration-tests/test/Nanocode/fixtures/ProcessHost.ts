import * as AI from "@alchemy.run/ai";
import { DurableObjectSessions } from "@alchemy.run/ai/Cloudflare";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { HarnessLive } from "@alchemy.run/nanocode";
import { claude, DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare/Storage";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Canned, cannedLive } from "./Notes.ts";
import { Notebook } from "./ProcessTag.ts";

const sessions = DurableObjectSessions(
  Notebook.toLayer({ description: "Remember notes." })`Repeat the marker.`.pipe(
    Layer.provide(
      Layer.mergeAll(
        HarnessLive.pipe(
          Layer.provide(
            DurableObjectStorage(claude, (sample) => {
              if (sample.operation === "history") throw new Error("Offline metrics sink");
            }),
          ),
        ),
        AI.DefaultModel(Canned).pipe(Layer.provideMerge(cannedLive(Effect.void))),
      ),
    ),
  ),
);
export default class Host extends Worker<Host>()(
  "NotebookHost",
  { main: import.meta.url, workersDev: false },
  Effect.as(Notebook, { fetch: Effect.succeed(HttpServerResponse.empty({ status: 404 })) }).pipe(
    Effect.provide(sessions),
  ),
) {}
