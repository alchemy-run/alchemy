import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export const MountDaytonaBucket = Cloudflare.R2.Bucket("MountDaytonaBucket", {
  forceDestroy: true,
});

export const DaytonaNodeBase = Daytona.Image("MountDaytonaBase", {
  image: "node:22-bookworm-slim",
});

/**
 * Daytona sandbox running an Effect program with `Cloudflare.R2.MountBucket`
 * scoped to `project-a/` in read-only mode.
 */
export default class R2MountDaytonaSandbox extends Daytona.Sandbox<R2MountDaytonaSandbox>()(
  "R2MountDaytonaSandbox",
  {
    image: DaytonaNodeBase,
    main: import.meta.url,
    public: true,
  },
  Effect.gen(function* () {
    const mounted = yield* Cloudflare.R2.MountBucket(MountDaytonaBucket, {
      path: "/mnt/r2",
      prefix: "project-a/",
      mode: "read-only",
      readChunkSize: "1M",
      readChunkSizeLimit: "8M",
    });
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner;

    return {
      fetch: Effect.scoped(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          const url = new URL(request.url, "http://daytona");

          if (url.pathname === "/rclone-version") {
            const version = yield* spawner.string(ChildProcess.make("rclone", ["version"]));
            return HttpServerResponse.text(version);
          }

          if (url.pathname === "/range-read") {
            const file = url.searchParams.get("file") ?? "sample.pdf";
            const offset = Number(url.searchParams.get("offset") ?? "0");
            const size = Number(url.searchParams.get("size") ?? "16");
            const dir = yield* mounted.mount();
            const entries = yield* fs.readDirectory(dir);
            const handle = yield* fs.open(`${dir}/${file}`, { flag: "r" });
            const chunk = yield* handle.readAlloc(size, { position: BigInt(offset) });
            const text = Option.isSome(chunk) ? new TextDecoder().decode(chunk.value) : "";

            const writeAttempt = yield* Effect.result(
              fs.writeFileString(`${dir}/should-fail.txt`, "nope"),
            );

            return yield* HttpServerResponse.json({
              dir,
              entries: entries.sort(),
              text,
              writeRejected: writeAttempt._tag === "Failure",
            });
          }

          return HttpServerResponse.text("ok");
        }),
      ).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.R2.MountBucketLive, Gateway.Unprotected))),
) {}
