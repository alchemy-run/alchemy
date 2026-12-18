import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { artServer } from "./Vision.ts";

export default class VisionMcp extends Cloudflare.Worker<VisionMcp>()(
  "VisionMcp",
  { main: import.meta.url, workersDev: false },
  Effect.succeed({
    fetch: HttpRouter.toHttpEffect(artServer).pipe(Effect.map(Effect.orDie), Effect.orDie),
  }),
) {}
