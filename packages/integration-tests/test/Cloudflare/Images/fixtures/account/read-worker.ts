import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { imagesRoutes } from "./routes.ts";

/** `ReadImagesMetadata` on a token the deploy mints, granted `Images Metadata Read` only. */
export default class ImagesReadWorker extends Cloudflare.Worker<ImagesReadWorker>()(
  "ImagesReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: imagesRoutes(yield* Cloudflare.Images.ReadImagesMetadata()) };
  }).pipe(Effect.provide(Cloudflare.Images.ReadImagesMetadataHttp)),
) {}
