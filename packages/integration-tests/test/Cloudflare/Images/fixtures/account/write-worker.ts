import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { imagesRoutes } from "./routes.ts";

/** `WriteImages` on a token the deploy mints, granted `Images Write` only. */
export default class ImagesWriteWorker extends Cloudflare.Worker<ImagesWriteWorker>()(
  "ImagesWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.Images.WriteImages();
    return { fetch: imagesRoutes(write, write) };
  }).pipe(Effect.provide(Cloudflare.Images.WriteImagesHttp)),
) {}
