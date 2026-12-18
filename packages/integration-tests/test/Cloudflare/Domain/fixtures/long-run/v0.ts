import * as Cloudflare from "@alchemy.run/cloudflare";
import { longRunWorker } from "./worker.ts";

/** The long-run Worker at layout 0 (`GET /version` answers `v0`). */
export default class LongRunV0Worker extends Cloudflare.Worker<LongRunV0Worker>()(
  "LongRunWorker",
  { main: import.meta.url },
  longRunWorker("v0", 0),
) {}
