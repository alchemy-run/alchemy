import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import SecretDeployment from "./fixtures/deployment/secret.ts";
import DeployedWorkerNext from "./fixtures/deployment/worker-next.ts";
import DeployedWorker from "./fixtures/deployment/worker.ts";

const testOptions = {
  providers: Layer.mergeAll(Docker.providers(), Cloudflare.providers(), Workerd.providers()),
};
const { test } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdDeployment", import.meta.url);

interface Answer {
  readonly version: number;
  readonly greeting: string;
  readonly count: number;
}

const answer = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as unknown as Effect.Effect<Answer, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

/** The image each swarm service of this stack runs, and how often it was updated, by logical id. */
const serviceImages = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = (args: string[]) =>
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make("docker", args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
      );
      return yield* child.stdout.pipe(Stream.decodeText, Stream.mkString);
    }).pipe(Effect.scoped);
  const ids = (yield* run(["service", "ls", "-q"])).split("\n").filter(Boolean);
  const images: Record<string, { image: string; version: string }> = {};
  for (const id of ids) {
    const [stackName = "", logicalId = "", image = "", version = ""] = (yield* run([
      "service",
      "inspect",
      id,
      "--format",
      '{{index .Spec.Labels "alchemy::stack"}}|{{index .Spec.Labels "alchemy::id"}}|{{.Spec.TaskTemplate.ContainerSpec.Image}}|{{.Version.Index}}',
    ]))
      .trim()
      .split("|");
    if (stackName.endsWith("WorkerdDeployment")) images[logicalId] = { image, version };
  }
  return images;
});

// A Worker published to the cluster's bucket as a named deployment, on two
// workerd nodes on the local swarm that share an R2 bucket.
describe.skipIf(!!process.env.FAST)(
  "workerd named deployments",
  { tags: ["provider:workerd", "provider:docker", "provider:cloudflare", "live"] },
  () => {
    test(
      "a deployment's new code reaches the nodes without a new node image",
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        yield* stack.destroy();

        const deploy = (worker: typeof DeployedWorker | typeof DeployedWorkerNext) =>
          stack.deploy(
            Effect.gen(function* () {
              const deployed = yield* worker;
              return { url: deployed.url };
            }),
          );

        const { url } = yield* deploy(DeployedWorker);
        // The nodes read the published Worker as they start.
        const first = yield* answer(url).pipe(
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 40 }),
        );
        expect(first.version).toBe(1);
        expect(first.greeting).toBe("hello");
        const image = (yield* serviceImages).DeploymentPoolPool?.image;
        expect(image).toBeTruthy();

        // The same Worker, with other code.
        expect((yield* deploy(DeployedWorkerNext)).url).toBe(url);
        const next = yield* answer(url).pipe(
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 40 }),
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (body) => body.version === 2,
            times: 40,
          }),
        );
        expect(next.version).toBe(2);
        // Its Durable Object kept counting: the deployment kept its storage.
        expect(next.count).toBeGreaterThan(first.count);
        // The nodes restarted on the image they had: none was built.
        const rolled = (yield* serviceImages).DeploymentPoolPool;
        expect(rolled?.image).toBe(image);

        // Unchanged code publishes nothing, and the nodes are left as they are.
        const plan = yield* stack.plan(
          Effect.gen(function* () {
            const deployed = yield* DeployedWorkerNext;
            return { url: deployed.url };
          }),
        );
        expect(plan.resources.DeployedWorkerDeployment?.action).toBe("noop");
        yield* deploy(DeployedWorkerNext);
        expect((yield* serviceImages).DeploymentPoolPool).toEqual(rolled);

        yield* stack.destroy();
      }),
      { timeout: 900_000 },
    );

    test(
      "a deployment with a secret is refused",
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        const refusedStack = Core.scratchStack(
          testOptions,
          "WorkerdDeploymentRefused",
          import.meta.url,
        );
        yield* refusedStack.destroy();
        const exit = yield* refusedStack
          .deploy(
            Effect.gen(function* () {
              const deployed = yield* SecretDeployment;
              return { url: deployed.url };
            }),
          )
          .pipe(Effect.exit);
        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(Cause.pretty(exit.cause)).toContain(
            "published as a named deployment and has secrets",
          );
        }
        yield* refusedStack.destroy();
      }),
      { timeout: 600_000 },
    );
  },
);
