import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import path from "pathe";

const extraFiles = path.resolve(import.meta.dirname, "extra-files");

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
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          public: (yield* fs.readFileString("/app/public/hello.txt")).trim(),
          root: (yield* fs.readFileString("/app/root.txt")).trim(),
        });
      }).pipe(Effect.orDie),
    };
  }),
) {}
