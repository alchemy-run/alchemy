import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";

export default class QueueOnlyWorker extends Worker<QueueOnlyWorker>()(
  "QueueOnlyWorker",
  {
    main: import.meta.url,
    build: { runtimeServices: false },
  },
  Effect.gen(function* () {
    return {};
  }),
) {}
