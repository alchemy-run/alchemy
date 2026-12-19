import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ContainersBindingsApp, { Files, Target } from "./fixtures/bindings-app.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyContainersBindingsStack",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* ContainersBindingsApp;
    const target = yield* Target;
    const zone = yield* Files;
    return {
      url: host.url.as<string>(),
      hostId: host.applicationId,
      targetId: target.applicationId,
      containerId: target.containers.app.as<string>(),
      zoneName: zone.name,
      region: zone.region,
      password: zone.password,
    };
  }),
);

// Two rollouts (the target, then the host that binds it) and an image push.
const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A new endpoint takes a few seconds to serve: retry until the route answers
// JSON. A typed refusal (`ok: false`) is an answer too.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

/** The target's pod names, out-of-band with the deployer's key (`BUNNYNET_API_KEY`). */
const podNames = Effect.gen(function* () {
  const { targetId } = yield* stack;
  const overview = yield* containers
    .getApplicationOverview({ appId: targetId })
    .pipe(Effect.provide(Bunny.CredentialsFromEnv));
  return (overview.regions ?? [])
    .flatMap((region) => region.pods ?? [])
    .flatMap((pod) => (pod.name ? [pod.name] : []))
    .sort();
});

describe(
  "bunny.net bindings on a Magic Containers application",
  {
    tags: ["provider:bunny", "provider:bunny:containers", "provider:bunny:storage", "live"],
    sequential: true,
  },
  () => {
    describe("ReadWriteZone", () => {
      test(
        "the container writes and reads the bound zone with the bound password",
        Effect.gen(function* () {
          const uploaded = yield* call("/storage/upload", {
            path: "app/hello.txt",
            text: "from the container",
          });
          expectOk(uploaded);

          const downloaded = yield* call("/storage/download", { path: "app/hello.txt" });
          expectOk(downloaded);
          expect(downloaded.result).toBe("from the container");

          // Out-of-band: the storage API with the zone's own password.
          const { zoneName, region, password } = yield* stack;
          const text = yield* storage
            .downloadFile({ storageZoneName: zoneName, path: "app/hello.txt" })
            .pipe(
              Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
              Effect.provide(
                Bunny.storageCredentials({
                  password: password as Redacted.Redacted<string>,
                  region,
                }),
              ),
            );
          expect(text).toBe("from the container");
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetOverview", () => {
      test(
        "reads the bound application's status and pods",
        Effect.gen(function* () {
          const body = yield* call("/overview");
          expectOk(body);
          expect(body.result.status).toBe("active");
          const pods = (body.result.regions as containers.OverviewRegion[]).flatMap(
            (region) => region.pods ?? [],
          );
          expect(pods.map((pod) => pod.name).sort()).toEqual(yield* podNames);
          expect(pods.length).toBeGreaterThan(0);
        }),
        { timeout: 120_000 },
      );

      test(
        "the host's scoped key is refused on another application",
        Effect.gen(function* () {
          const { hostId } = yield* stack;
          const body = yield* call("/other/overview", { appId: hostId });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("ReadLogs", () => {
      test(
        "lists the labels and the pods that logged",
        Effect.gen(function* () {
          const labels = yield* call("/logs/labels");
          expectOk(labels);
          expect(labels.result).toContain("pod");

          // A record is readable a few seconds after it was written.
          const pods = yield* call("/logs/values", { label: "pod" }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (body) => !body.ok || body.result.length > 0,
              times: 10,
            }),
          );
          expectOk(pods);
          const names = yield* podNames;
          expect(names).toEqual(expect.arrayContaining(pods.result));
        }),
        { timeout: 120_000 },
      );

      test(
        "reads what the bound application's container wrote",
        Effect.gen(function* () {
          const body = yield* call("/logs");
          expectOk(body);
          // What the whoami image prints when it starts, after a timestamp.
          expect((body.result as string[]).join("")).toContain("Starting up on port 80");
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetStatistics", () => {
      test(
        "reads the bound application's charts and usage summary",
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const charts = yield* call("/statistics/charts", {
            from: DateTime.formatIso(now.pipe(DateTime.subtract({ hours: 6 }))),
          });
          expectOk(charts);
          expect(Object.keys(charts.result)).toEqual(
            expect.arrayContaining(["instancesChart", "cpuUsageSplitChart"]),
          );

          const usage = yield* call("/statistics/usage");
          expectOk(usage);
          // This route writes the status in PascalCase.
          expect(usage.result.status).toBe("Active");
          // The application declares no volume.
          expect(usage.result.totalVolumeSizeInGb).toEqual(0);
          // One point per day, the last 30 days.
          expect(Object.keys(usage.result.latencyChart).length).toBeGreaterThanOrEqual(28);
        }),
        { timeout: 120_000 },
      );
    });

    describe("Exec", () => {
      test(
        "opens an exec session in a container of the bound application",
        Effect.gen(function* () {
          const [pod] = yield* podNames;
          const { containerId } = yield* stack;
          const body = yield* call("/exec", { pod: pod ?? "", container: containerId });
          expectOk(body);
          expect(body.result.url).toMatch(/^wss:\/\/api\.bunny\.net\/mc\/exec\//);
          expect(body.result.hasToken).toBe(true);
        }),
        { timeout: 120_000 },
      );

      test(
        "a container's name instead of its id fails with PodContainerNotFound",
        Effect.gen(function* () {
          const [pod] = yield* podNames;
          const body = yield* call("/exec", { pod: pod ?? "", container: "app" });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("PodContainerNotFound");
        }),
        { timeout: 120_000 },
      );

      test(
        "an unknown pod fails with PodNotFound",
        Effect.gen(function* () {
          const body = yield* call("/exec", { pod: "no-such-pod", container: "app" });
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("PodNotFound");
        }),
        { timeout: 120_000 },
      );
    });

    // Last: both start pods anew, which the cases above would race.
    describe("Restart", () => {
      test(
        "recreates one pod of the bound application",
        Effect.gen(function* () {
          const before = yield* podNames;
          const body = yield* call("/recreate", { pod: before[0] ?? "" });
          expectOk(body);
          const after = yield* podNames.pipe(
            Effect.repeat({
              schedule: Schedule.spaced("5 seconds"),
              until: (names) => names.length > 0 && !names.includes(before[0] ?? ""),
              times: 12,
            }),
          );
          expect(after).not.toContain(before[0]);
        }),
        { timeout: 120_000 },
      );

      test(
        "restarts the bound application",
        Effect.gen(function* () {
          const before = yield* podNames;
          const body = yield* call("/restart");
          expectOk(body);
          // Out-of-band: the rolling update starts a pod that was not there.
          const after = yield* podNames.pipe(
            Effect.repeat({
              schedule: Schedule.spaced("5 seconds"),
              until: (names) => names.some((name) => !before.includes(name)),
              times: 12,
            }),
          );
          expect(before).not.toEqual(expect.arrayContaining(after));
        }),
        { timeout: 120_000 },
      );
    });
  },
);
