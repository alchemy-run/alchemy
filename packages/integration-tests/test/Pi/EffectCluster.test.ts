import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { exec } from "alchemy/Util/exec";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { ChildProcess } from "effect/process";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm, publishedUrl } from "../Docker/Runtime.ts";
import PiClusterFront from "./fixtures/effect-cluster/front.ts";
import { SLOW, SLOW_MILLIS } from "./fixtures/effect-cluster/processes.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "ClusterPi", import.meta.url);

let url = "";

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

/** GET a route of the front, retried while the runners come back. */
const get = <T>(path: string, times = 40) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${url}${path}`);
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return (yield* response.json) as T;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times }));

class DockerError extends Data.TaggedError("DockerError")<{ readonly message: string }> {}

const docker = Effect.fn(function* (args: ReadonlyArray<string>) {
  const result = yield* exec(ChildProcess.make("docker", args, { stdout: "pipe", stderr: "pipe" }));
  if (result.exitCode !== 0) {
    return yield* new DockerError({ message: `docker ${args.join(" ")}: ${result.stderr}` });
  }
  return result.stdout;
});

/**
 * Restart every runner of the pool at once: each replica's container is
 * replaced, so whatever a runner held in memory is gone. The pool is this
 * stack's and this stage's, so the suite runs beside itself in other worktrees.
 */
const restartRunners = Effect.gen(function* () {
  const services = (yield* docker([
    "service",
    "ls",
    "--filter",
    "label=alchemy::id=PiPoolPool",
    "--filter",
    `label=alchemy::stack=${stack.name}`,
    "--filter",
    `label=alchemy::stage=${stack.stage}`,
    "--format",
    "{{.Name}}",
  ]))
    .split("\n")
    .filter((name) => name !== "");
  expect(services).toHaveLength(1);
  for (const service of services) {
    yield* docker([
      "service",
      "update",
      "--force",
      "--update-parallelism",
      "0",
      "--detach=false",
      "--quiet",
      service,
    ]);
  }
});

interface Session {
  readonly status: "idle" | "working";
  readonly items: ReadonlyArray<{
    readonly item: { readonly type: string; readonly text?: string };
  }>;
}

describe.skipIf(!!process.env.FAST)(
  "Pi on Effect Cluster",
  { tags: ["provider:cluster", "provider:cluster:ai", "provider:pi", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const { ports } = yield* stack.deploy(
          Effect.gen(function* () {
            const front = yield* PiClusterFront;
            return { ports: front.ports };
          }),
        );
        url = publishedUrl(ports);
        yield* get("/ready");
      }),
      { timeout: 900_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

    test(
      "a conversation in the entity's storage outlives its runner; one in memory doesn't",
      Effect.gen(function* () {
        const key = fresh("restart");
        const before = yield* get<{ answer: string }>(`/ask/Recorder/${key}?text=first`);
        expect(before.answer).toBe('heard: ["first"]');
        const control = yield* get<{ answer: string }>(`/ask/Forgetful/${key}?text=first`);
        expect(control.answer).toBe('heard: ["first"]');

        yield* restartRunners;

        const after = yield* get<{ answer: string }>(`/ask/Recorder/${key}?text=second`);
        expect(after.answer).toBe('heard: ["first","second"]');
        // The control lost its conversation with its runner: the case tells them apart.
        const forgot = yield* get<{ answer: string }>(`/ask/Forgetful/${key}?text=second`);
        expect(forgot.answer).toBe('heard: ["second"]');

        const session = yield* get<Session>(`/session/Recorder/${key}`);
        const texts = session.items.map(({ item }) => item.text);
        expect(texts).toContain('heard: ["first"]');
        expect(texts).toContain('heard: ["first","second"]');
      }),
      { timeout: 600_000 },
    );

    test(
      "a turn cut off by its runner stopping finishes once the entity's alarm wakes it",
      Effect.gen(function* () {
        const key = fresh("wake");
        const sent = Date.now();
        yield* get(`/send/Recorder/${key}?text=${SLOW}`);
        // The model is still on it when every runner goes.
        const working = yield* get<Session>(`/session/Recorder/${key}`);
        expect(working.status).toBe("working");

        yield* restartRunners;
        // Every runner went before the first call to the model could answer.
        expect(Date.now() - sent).toBeLessThan(SLOW_MILLIS);

        // Reading the session doesn't resume its work (an instance that starts
        // only registers its callbacks): only its persisted wake-up can.
        const restarted = Date.now();
        const session = yield* get<Session>(`/session/Recorder/${key}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (session) => session.status === "idle",
            times: 60,
          }),
        );
        yield* Effect.log(
          `The turn finished ${Math.round((Date.now() - restarted) / 1000)}s after the restart`,
        );
        expect(session.status).toBe("idle");
        expect(session.items.map(({ item }) => item.text)).toContain(`heard: ["${SLOW}"]`);
      }),
      { timeout: 600_000 },
    );
  },
);
