import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import DaytonaPausedApi from "./fixtures/volume-sandboxes/DaytonaPaused.ts";
import DaytonaSnapshotApi, {
  DaytonaSnapshotRefused,
} from "./fixtures/volume-sandboxes/DaytonaSnapshot.ts";
import { conformance, refuses } from "./workspaces/conformance.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), Daytona.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const tags = ["provider:daytona", "provider:cloudflare", "live"];
const timeout = 300_000;

class NotServing extends Data.TaggedError("NotServing")<{ readonly message: string }> {}
class Refused extends Data.TaggedError("Refused")<{ readonly message: string }> {}

const post = (baseUrl: Effect.Effect<string>, path: string, body: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const base = (yield* baseUrl).replace(/\/+$/, "");
    const request = yield* HttpClientRequest.post(`${base}${path}`).pipe(
      HttpClientRequest.bodyJson(body),
    );
    const response = yield* HttpClient.execute(request);
    const text = yield* response.text;
    if (response.status === 200) return JSON.parse(text) as Record<string, any>;
    const message = `${response.status} ${text}`;
    return yield* text.trimStart().startsWith("<!DOCTYPE html")
      ? new NotServing({ message })
      : new Refused({ message });
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "NotServing",
      schedule: Schedule.spaced("2 seconds"),
      times: 30,
    }),
  );

const Stack = Alchemy.Stack(
  "AIDaytonaSnapshotSandboxes",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const snapshotApi = yield* DaytonaSnapshotApi;
    const pausedApi = yield* DaytonaPausedApi;
    return {
      snapshotUrl: snapshotApi.url.as<string>(),
      pausedUrl: pausedApi.url.as<string>(),
    };
  }),
);
const refusedStack = Core.scratchStack({ providers }, "AIDaytonaSnapshotSandboxesRefused");

describe.skipIf(!!process.env.FAST).sequential("AIDaytonaSnapshotSandboxes", { tags }, () => {
  const stack = beforeAll(deploy(Stack), { timeout: 900_000 });
  afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 900_000 });

  const snapshotUrl = Effect.map(stack, ({ snapshotUrl }) => snapshotUrl);
  const pausedUrl = Effect.map(stack, ({ pausedUrl }) => pausedUrl);

  conformance({
    test,
    url: snapshotUrl,
    lasting: true,
    tags,
    timeout,
  });

  test(
    "chained SnapshotWorkspaces suspend/open cycles preserve files and live processes across slot rotation and slot reuse",
    Effect.gen(function* () {
      const key = "snapshot-chain";
      yield* post(snapshotUrl, `/${key}/remove`);

      // Turn 1: write a file and launch a background sleep capturing its exact PID ($!), then suspend (captures slot 0)
      const t1 = yield* post(snapshotUrl, `/${key}/exec`, {
        command:
          "printf 'turn-1\\n' > /tmp/chain.txt; nohup sleep 300 >/dev/null 2>&1 </dev/null & echo $!",
      });
      expect(t1.exitCode).toBe(0);
      const pid = t1.stdout.trim();
      expect(pid).toMatch(/^\d+$/);

      yield* post(snapshotUrl, `/${key}/suspend`);

      // Turn 2: restored from slot 0 — verify file + exact PID, append turn 2, suspend again (rotates to slot 1)
      const t2 = yield* post(snapshotUrl, `/${key}/exec`, {
        command: `cat /tmp/chain.txt && kill -0 ${pid} && ps -p ${pid} -o comm= && printf 'turn-2\\n' >> /tmp/chain.txt`,
      });
      expect(t2.exitCode).toBe(0);
      expect(t2.stdout).toContain("turn-1");
      expect(t2.stdout).toContain("sleep");

      yield* post(snapshotUrl, `/${key}/suspend`);

      // Turn 3: restored from slot 1 — verify turns 1+2 + exact PID, append turn 3, suspend again (reuses slot 0!)
      const t3 = yield* post(snapshotUrl, `/${key}/exec`, {
        command: `cat /tmp/chain.txt && kill -0 ${pid} && ps -p ${pid} -o comm= && printf 'turn-3\\n' >> /tmp/chain.txt`,
      });
      expect(t3.exitCode).toBe(0);
      expect(t3.stdout).toContain("turn-1");
      expect(t3.stdout).toContain("turn-2");
      expect(t3.stdout).toContain("sleep");

      yield* post(snapshotUrl, `/${key}/suspend`);

      // Turn 4: restored from reused slot 0 — verify all 3 turns + original PID survived 3 full snapshot cycles
      const t4 = yield* post(snapshotUrl, `/${key}/exec`, {
        command: `cat /tmp/chain.txt && kill -0 ${pid} && ps -p ${pid} -o comm=`,
      });
      expect(t4.exitCode).toBe(0);
      expect(t4.stdout).toContain("turn-1");
      expect(t4.stdout).toContain("turn-2");
      expect(t4.stdout).toContain("turn-3");
      expect(t4.stdout).toContain("sleep");
    }).pipe(Effect.ensuring(post(snapshotUrl, "/snapshot-chain/remove").pipe(Effect.ignore))),
    { timeout, tags },
  );

  test(
    'a Daytona.Snapshot base with suspend: "pause" restores warm and preserves running processes across suspend/open',
    Effect.gen(function* () {
      const key = "paused-base";
      yield* post(pausedUrl, `/${key}/remove`);

      const started = yield* post(pausedUrl, `/${key}/exec`, {
        command:
          "printf 'warm\\n' > /tmp/paused.txt; nohup sleep 300 >/dev/null 2>&1 </dev/null & echo $!",
      });
      expect(started.exitCode).toBe(0);
      const pid = started.stdout.trim();
      expect(pid).toMatch(/^\d+$/);

      // Pause and double-pause (idempotent)
      yield* post(pausedUrl, `/${key}/suspend`);
      yield* post(pausedUrl, `/${key}/suspend`);

      // Resume and verify file + exact PID survived
      const resumed = yield* post(pausedUrl, `/${key}/exec`, {
        command: `cat /tmp/paused.txt && kill -0 ${pid} && ps -p ${pid} -o comm=`,
      });
      expect(resumed.exitCode).toBe(0);
      expect(resumed.stdout).toContain("warm");
      expect(resumed.stdout).toContain("sleep");
    }).pipe(Effect.ensuring(post(pausedUrl, "/paused-base/remove").pipe(Effect.ignore))),
    { timeout, tags },
  );

  refuses({
    test,
    pairing:
      "snapshots of a Daytona sandbox's memory and disk on sandboxes that are the program's own machine",
    deploy: refusedStack.deploy(DaytonaSnapshotRefused),
    message: "AI.LocalSandboxes cannot use workspaces that only AIDaytona.Sandboxes keeps",
    tags,
    timeout: 120_000,
  });
});
