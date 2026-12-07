import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/sandboxes";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { enabled, runtime, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "boot a sandbox, stream command output, and stop it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = Depot.Sandboxes.Sandbox("BaseImage", {
        disableTailnet: true,
        timeoutMinutes: 5,
      });
      const sandbox = yield* stack.deploy(program);
      const { expiresAt } = sandbox;
      expect(expiresAt).toBeDefined();
      const clock = yield* Clock.Clock;
      const expiredClock: Clock.Clock = Object.create(clock, {
        currentTimeMillis: { value: Effect.succeed(Date.parse(expiresAt!) + 1) },
      });
      const expiredPlan = yield* stack
        .plan(program)
        .pipe(Effect.provideService(Clock.Clock, expiredClock));
      expect(Object.values(expiredPlan.resources)[0]?.action).toBe("replace");
      const events = yield* Api.runCommand
        .stream({
          sandbox: { id: sandbox.sandboxId },
          cmd: "/bin/sh",
          args: ["-c", "printf alchemy-depot-sandbox"],
        })
        .pipe(Stream.runCollect, Effect.timeout("20 seconds"));
      expect(events.some((event) => event.finished?.exitCode === 0)).toBe(true);
      expect(events.some((event) => event.stdout?.data)).toBe(true);

      const chunks = yield* Effect.gen(function* () {
        const readFile = yield* Depot.Sandboxes.ReadFile(sandbox.sandboxId);
        return yield* readFile({ path: "/etc/os-release" }).pipe(Stream.runCollect);
      }).pipe(
        Effect.provide(Depot.Sandboxes.ReadFileHttp),
        Effect.provide(runtime),
        Effect.timeout("10 seconds"),
      );
      const release = Buffer.concat(chunks.map(({ data }) => Buffer.from(data, "base64")));
      expect(release.toString("utf8")).toContain("PRETTY_NAME=");

      yield* stack.destroy();
      const observe = Api.getSandbox({ id: sandbox.sandboxId }).pipe(
        Effect.map(({ sandbox }) => sandbox?.status),
        Effect.catchTag("DepotNotFound", () => Effect.undefined),
      );
      const terminal = (status: Api.SandboxStatus | undefined) =>
        status === undefined ||
        status === "SANDBOX_STATUS_FINISHED" ||
        status === "SANDBOX_STATUS_CANCELLED" ||
        status === "SANDBOX_STATUS_FAILED";
      const status = yield* observe.pipe(
        Effect.repeat({
          until: terminal,
          times: 5,
          schedule: Schedule.spaced("2 seconds"),
        }),
      );
      expect(terminal(status)).toBe(true);
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
