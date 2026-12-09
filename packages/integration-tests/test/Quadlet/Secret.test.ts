import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import { expectFound } from "./lookup.ts";
import { activeState, LONG_RUNNING, podmanSecret, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

test.provider(
  "stores a secret out of the unit file, rotates it, repairs drift, finds it by lookup and removes it",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const container = `alchemy-test-quadlet-secret-${stack.stage}`.toLowerCase();
      const secretName = `${container}-pw`;
      const unit = `${container}.service`;

      const deploy = (value: string) =>
        Effect.gen(function* () {
          const password = yield* Quadlet.Secret("pw", {
            name: secretName,
            value: Redacted.make(value),
          });
          const app = yield* Quadlet.Container("app", {
            name: container,
            image: "docker.io/library/alpine:3",
            container: {
              Exec: LONG_RUNNING,
              ContainerName: container,
              Secret: [Output.interpolate`${password.secretName},type=env,target=DB_PASSWORD`],
            },
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          return { password, app };
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("hunter2"));
      const stored = yield* podmanSecret(secretName);
      expect(stored?.data).toBe("hunter2");
      expect(stored?.labels["alchemy::instance"]).toMatch(/^[0-9a-f]{32}$/);
      expect(first.password.secretName).toBe(secretName);
      expect(first.password.secretId).toBe(stored?.id);

      // The container gets the value; the file and the generated unit never contain it.
      expect(yield* activeState(unit)).toBe("active");
      expect((yield* run(["podman", "exec", container, "printenv", "DB_PASSWORD"])).stdout).toBe(
        "hunter2",
      );
      expect(yield* fs.readFileString(first.app.path)).not.toContain("hunter2");
      expect((yield* run(["systemctl", "--user", "cat", unit])).stdout).not.toContain("hunter2");

      // Nothing changed, nothing is rewritten: the secret keeps its id.
      expect((yield* stack.plan(deploy("hunter2"))).resources.pw?.action).toBe("noop");
      expect((yield* podmanSecret(secretName))?.id).toBe(stored?.id);

      // A value changed out of band is drift the plan sees, and deploy puts it back.
      yield* run(["sh", "-c", `printf tampered | podman secret create --replace ${secretName} -`]);
      expect((yield* podmanSecret(secretName))?.data).toBe("tampered");
      expect((yield* stack.plan(deploy("hunter2"))).resources.pw?.action).toBe("update");
      yield* stack.deploy(deploy("hunter2"));
      expect((yield* podmanSecret(secretName))?.data).toBe("hunter2");

      // A new value is an update in place under the same name.
      const rotated = yield* stack.deploy(deploy("correct-horse"));
      expect(rotated.password.secretName).toBe(secretName);
      expect((yield* podmanSecret(secretName))?.data).toBe("correct-horse");
      expect(rotated.password.secretId).toBe((yield* podmanSecret(secretName))?.id);

      yield* expectFound(Quadlet.Secret.lookup({ name: secretName }), rotated.password);

      yield* stack.destroy();
      expect(yield* podmanSecret(secretName)).toBeUndefined();
    }),
  { tags: tags("secret"), timeout: 180_000 },
);

test.provider(
  "generates the name of a secret declared without one",
  (stack) =>
    Effect.gen(function* () {
      const declare = () => Quadlet.Secret("bare", { value: Redacted.make("v1") });

      yield* stack.destroy();
      const secret = yield* stack.deploy(declare());
      expect(secret.secretName).toMatch(/^[a-z][a-z0-9-]{0,62}$/);
      expect((yield* podmanSecret(secret.secretName))?.data).toBe("v1");
      expect((yield* stack.plan(declare())).resources.bare?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* podmanSecret(secret.secretName)).toBeUndefined();
    }),
  { tags: tags("secret"), timeout: 60_000 },
);
