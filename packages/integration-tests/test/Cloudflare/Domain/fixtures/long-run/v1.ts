import * as Cloudflare from "@alchemy.run/cloudflare";
import { longRunWorker } from "./worker.ts";

/** The long-run Worker at layout 1 (`GET /version` answers `v1`). */
export default class LongRunV1Worker extends Cloudflare.Worker<LongRunV1Worker>()(
  "LongRunWorker",
  { main: import.meta.url },
  longRunWorker("v1", 1),
) {}
