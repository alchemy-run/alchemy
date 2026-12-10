import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Hetzner from "@alchemy.run/hetzner";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as servers from "@distilled.cloud/hetzner/servers";
import * as volumes from "@distilled.cloud/hetzner/volumes";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { cloneFixture } from "../Cloudflare/Utils/Fixture.ts";
import { doWork, OtelCollector, waitForWorkSpan, withCollectorUrl } from "../Utils/Telemetry.ts";
import Api from "./fixtures/api.ts";
import { Data, MARKER } from "./fixtures/shared.ts";
import TracedApi from "./fixtures/traced.ts";
import Worker from "./fixtures/worker.ts";
import { hetznerPrimaryIps } from "./limit.ts";

const { test } = Test.make({
  limit: hetznerPrimaryIps,
  providers: Layer.mergeAll(Hetzner.providers(), Cloudflare.providers()),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (id: number) =>
  servers.getServer({ id }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "two services on one server share a mounted volume",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const volume = yield* Data;
          const worker = yield* Worker;
          const api = yield* Api;
          return { volume, worker, api };
        }),
      );

      expect(deployed.api.serverId).toEqual(deployed.worker.serverId);
      expect(deployed.api.ipv4).toEqual(expect.any(String));
      expect(deployed.api.url).toContain(deployed.api.ipv4);
      expect(deployed.api.port).toEqual(3000);
      expect(deployed.api.unitName).toEqual(expect.any(String));
      expect(deployed.api.code.hash).toEqual(expect.any(String));
      expect(deployed.worker.unitName).not.toEqual(deployed.api.unitName);

      const fetched = yield* servers.getServer({
        id: deployed.api.serverId,
      });
      expect(fetched.server?.id).toEqual(deployed.api.serverId);
      expect(fetched.server?.public_net.ipv4?.ip).toEqual(deployed.api.ipv4);

      const liveVolume = yield* volumes.getVolume({
        id: deployed.volume.id,
      });
      expect(liveVolume.volume.server).toEqual(deployed.api.serverId);
      expect(liveVolume.volume.linux_device).toMatch(/^\/dev\//);

      const body = yield* HttpClient.get(deployed.api.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200 ? res.json : Effect.fail(new Error(`api returned ${res.status}`)),
        ),
        Effect.retry({
          schedule: Schedule.spaced("2 seconds"),
          times: 10,
        }),
        Effect.map((value) => value as { text: string; path: string }),
      );
      expect(body.path).toEqual("/data");
      expect(body.text).toEqual(MARKER);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(deployed.api.serverId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:hetzner",
      "provider:hetzner:mountvolume",
      "provider:hetzner:server",
      "provider:hetzner:service",
      "provider:hetzner:volume",
      "live",
    ],
    timeout: 180_000,
  },
);

test.provider(
  "a Service program exports spans to the bound OTLP destination",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // The traced program binds the collector url at deploy, so it deploys first.
      const collector = yield* stack.deploy(OtelCollector());
      const api = yield* stack
        .deploy(
          Effect.gen(function* () {
            yield* OtelCollector();
            return yield* TracedApi;
          }),
        )
        .pipe(withCollectorUrl(collector.url!));

      expect(yield* doWork(api.url!, "hetzner")).toBe("did work hetzner");
      const traces = yield* waitForWorkSpan(collector.url!, "hetzner");
      expect(traces).toContain("work:hetzner");
      expect(traces).toContain("hetzner-service-e2e");

      yield* stack.destroy();
      expect(yield* waitUntilGone(api.serverId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:hetzner",
      "provider:hetzner:server",
      "provider:hetzner:service",
      "provider:cloudflare",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 300_000,
  },
);

// An Effect-native Service carries its runtime `exports` as an unevaluated
// Effect. The diff must still reach the code hash, so an edit to a module the
// entrypoint imports plans an update even though no prop changed.
test.provider(
  "Effect-native Service updates when an imported module changes",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* stack.destroy();

      // Work on a temp copy so editing the source never touches the
      // checked-in fixture. The copy lives under packages/integration-tests/.tmp
      // so its imports resolve exactly like the original's.
      const fixtureDir = yield* cloneFixture(
        yield* path.fromFileUrl(new URL("./fixtures/source-change", import.meta.url)),
        {
          prefix: "alchemy-hetzner-service-source-change-",
          tempRoot: yield* path.fromFileUrl(new URL("../../.tmp", import.meta.url)),
        },
      );
      const marker = path.join(fixtureDir, "marker.ts");
      const fixture = yield* Effect.promise(
        () =>
          import(path.join(fixtureDir, "service.ts")) as Promise<
            typeof import("./fixtures/source-change/service.ts")
          >,
      );
      const declaration = fixture.default;

      yield* Effect.gen(function* () {
        const created = yield* stack.deploy(declaration);

        expect((yield* stack.plan(declaration)).resources.SourceChangeService?.action).toBe("noop");

        yield* fs.writeFileString(marker, 'export const sourceChangeMarker = "source-v2";\n');
        expect((yield* stack.plan(declaration)).resources.SourceChangeService?.action).toBe(
          "update",
        );

        const updated = yield* stack.deploy(declaration);
        expect(updated.unitName).toBe(created.unitName);
        expect(updated.code.hash).not.toBe(created.code.hash);
      }).pipe(Effect.ensuring(fs.remove(fixtureDir, { recursive: true }).pipe(Effect.ignore)));

      yield* stack.destroy();
    }).pipe(
      logLevel,
      Effect.onError(() => stack.destroy().pipe(Effect.ignore)),
    ),
  {
    tags: ["provider:hetzner", "provider:hetzner:server", "provider:hetzner:service", "live"],
    timeout: 300_000,
  },
);
