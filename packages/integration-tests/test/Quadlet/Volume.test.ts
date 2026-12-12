import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { podmanExists, podmanVolume, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const refusedWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
  );

test.provider(
  "creates a volume from typed props, and refuses a change that would delete its data",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-vol-${stack.stage}`.toLowerCase();

      const deploy = (label: string) =>
        Quadlet.Volume("Data", {
          name,
          driver: "local",
          device: "tmpfs",
          type: "tmpfs",
          mountOptions: "size=64m",
          labels: { stage: label },
          scope: "user",
        });

      yield* stack.destroy();

      const data = yield* stack.deploy(deploy("one"));
      const created = yield* podmanVolume(data.objectName);
      expect(created?.Driver).toBe("local");
      expect(created?.Labels?.stage).toBe("one");
      expect(created?.Options).toMatchObject({ device: "tmpfs", type: "tmpfs", o: "size=64m" });
      expect((yield* stack.plan(deploy("one"))).resources.Data?.action).toBe("noop");

      // A typed prop is held to the same rule as a raw key: the volume that exists keeps its options.
      const refusal = yield* refusedWith(stack.plan(deploy("two")));
      expect(refusal).toContain("a replacement would delete its data");

      yield* stack.destroy();
      expect(yield* podmanExists("volume", data.objectName)).toBe(false);
    }),
  { tags: tags("volume"), timeout: 120_000 },
);

test.provider(
  "refuses a volume image that is a build, which Quadlet does not resolve",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-vol-build-${stack.stage}`.toLowerCase();
      yield* stack.destroy();

      const refusal = yield* refusedWith(
        stack.deploy(
          Quadlet.Volume("FromBuild", {
            name,
            driver: "image",
            image: "app.build",
            scope: "user",
          }),
        ),
      );
      expect(refusal).toContain("QuadletPropsError");
      expect(refusal).toContain("cannot be a Quadlet.Build");
      expect(yield* podmanExists("volume", `systemd-${name}`)).toBe(false);

      yield* stack.destroy();
    }),
  { tags: tags("volume"), timeout: 60_000 },
);
