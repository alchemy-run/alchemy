import { fileURLToPath } from "node:url";
import { Worker, type WorkerProps } from "@alchemy.run/cloudflare/Workers/Worker";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import { ConfigError } from "effect/Config";
import { SourceError } from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Deploy the SDK's private PythonRunner for an Agent workspace. */
export const Python = Effect.fn("Nanocode.Python")(function* (
  id: string,
  props: Pick<WorkerProps, "compatibility" | "limits" | "observability"> = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* dotAlchemyDirectory;
  const path = yield* Path.Path;
  const directory = path.join(root, "nanocode", "python-a4c8bfd");
  const source = fileURLToPath(import.meta.resolve("nanocode-ts/python.data"));
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(directory, { recursive: true });
    const temp = yield* fs.makeTempFileScoped({ directory: root });
    yield* fs.copyFile(source, temp);
    yield* fs.rename(temp, path.join(directory, "python.data"));
  }).pipe(
    Effect.scoped,
    Effect.mapError(
      (cause) =>
        new ConfigError(
          new SourceError({ message: "Failed to stage Nanocode python.data", cause }),
        ),
    ),
  );
  return yield* Worker(id, {
    ...props,
    main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/PythonRunner"),
    workersDev: false,
    assets: { directory, base: "/nanocode-ts" },
  });
});
