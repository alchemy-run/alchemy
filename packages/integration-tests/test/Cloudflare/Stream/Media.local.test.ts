import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { videoDimensions } from "./fixtures/media/mp4.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
  body: string;
}> {}

/**
 * Media Transformations has no local simulation: under `alchemy dev` the
 * `media` binding proxies to the real service through the remote-binding
 * bridge, with no `Alchemy.remote()` needed.
 */
test.provider(
  "media binding proxies to the real service under alchemy dev",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixtures = path.join(import.meta.dirname, "fixtures", "media");
      const input = yield* fs.readFile(path.join(fixtures, "tiny.mp4"));

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const worker = yield* Cloudflare.Worker("media-local-worker", {
            main: path.join(fixtures, "async-worker.ts"),
            env: { MEDIA: Cloudflare.Stream.Media() },
          });
          return { url: worker.url.as<string>() };
        }),
      );

      // Served from the local dev proxy — proof the worker runs locally.
      expect(deployed.url).toMatch(/^http:\/\/localhost:\d+$/);

      const res = yield* HttpClient.execute(
        HttpClientRequest.post(deployed.url).pipe(HttpClientRequest.bodyUint8Array(input)),
      ).pipe(
        Effect.flatMap((res) =>
          res.status === 200
            ? Effect.succeed(res)
            : res.text.pipe(
                Effect.flatMap((body) =>
                  Effect.fail(new WorkerNotReady({ status: res.status, body })),
                ),
              ),
        ),
        // A fresh dev worker can briefly 503 while workerd boots.
        Effect.retry({
          while: (e) => e._tag === "WorkerNotReady",
          schedule: Schedule.max([
            Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("2 seconds")]),
            Schedule.recurs(10),
          ]),
        }),
      );
      expect(res.headers["content-type"]).toBe("video/mp4");
      const output = new Uint8Array(yield* res.arrayBuffer);
      // The 640x360 input comes back 320x180: the transform ran remotely.
      expect(videoDimensions(output)).toEqual({ width: 320, height: 180 });

      yield* stack.destroy();
    }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:stream", "local", "live"],
    timeout: 180_000,
  },
);
