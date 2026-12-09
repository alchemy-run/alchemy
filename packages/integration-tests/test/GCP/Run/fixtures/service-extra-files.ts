import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import path from "pathe";

const extraFiles = path.resolve(import.meta.dirname, "extra-files");

/** Reads back the files shipped beside the bundle; `root` is null once dropped. */
const serveExtraFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return {
    fetch: Effect.gen(function* () {
      const root = (yield* fs.exists("/app/root.txt"))
        ? (yield* fs.readFileString("/app/root.txt")).trim()
        : null;
      return yield* HttpServerResponse.json({
        public: (yield* fs.readFileString("/app/public/hello.txt")).trim(),
        root,
      });
    }).pipe(Effect.orDie),
  };
});

/**
 * Effect-native Cloud Run Service shipping files beside its bundle: a
 * directory under `/app/public` and a single file merged into `/app`.
 * `fetch` reads both back. Deployed from {@link ../Service.test.ts}.
 */
export default class ExtraFilesService extends GCP.Function<ExtraFilesService>()(
  "ExtraFilesService",
  {
    main: import.meta.url,
    location: "us-central1",
    invokerIamDisabled: true,
    extraFiles: [
      { source: path.join(extraFiles, "assets"), dest: "public" },
      { source: path.join(extraFiles, "root.txt"), dest: "." },
    ],
  },
  serveExtraFiles,
) {}

/**
 * The same Service redeployed without `root.txt`: the same `main` and id,
 * so it rebuilds in the same build context as {@link ExtraFilesService}.
 */
export class ExtraFilesServiceWithoutRoot extends GCP.Function<ExtraFilesServiceWithoutRoot>()(
  "ExtraFilesService",
  {
    main: import.meta.url,
    handler: "ExtraFilesServiceWithoutRoot",
    location: "us-central1",
    invokerIamDisabled: true,
    extraFiles: [{ source: path.join(extraFiles, "assets"), dest: "public" }],
  },
  serveExtraFiles,
) {}
