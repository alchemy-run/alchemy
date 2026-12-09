import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import { activeState, LONG_RUNNING, podmanSecret, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const alpine = "docker.io/library/alpine:3";

const printenv = (container: string, key: string) =>
  run(["podman", "exec", container, "printenv", key]).pipe(Effect.map((result) => result.stdout));

const containerId = (container: string) =>
  run(["podman", "inspect", container, "--format", "{{.Id}}"]).pipe(
    Effect.map((result) => result.stdout),
  );

test.provider(
  "keeps a Redacted env value in a Podman secret, not the unit file, and restarts the container when it rotates",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const name = `alchemy-test-quadlet-env-${stack.stage}`.toLowerCase();
      const secretName = `${name}-env-TOKEN`.replaceAll(/[^a-zA-Z0-9_.-]/g, "_");

      const deploy = (env: Record<string, unknown>) =>
        Quadlet.Container("app", {
          name,
          image: alpine,
          container: { ContainerName: name, Exec: LONG_RUNNING },
          env,
          scope: "user",
        });
      const withToken = (token: string) => ({
        PLAIN: "visible",
        COUNT: 3,
        TOKEN: Redacted.make(token),
      });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy(withToken("hunter2")));
      expect(yield* activeState(first.unitName)).toBe("active");

      // Plain values are `Environment=`; the credential is a secret the unit names, never its value.
      const unit = yield* fs.readFileString(first.path);
      expect(unit).not.toContain("hunter2");
      expect(unit).toContain("Environment=PLAIN=visible");
      expect(unit).toContain("Environment=COUNT=3");
      expect(unit).toContain(`Secret=${secretName},type=env,target=TOKEN`);
      expect(unit).toContain(`# alchemy::secrets=${secretName}`);
      expect(yield* printenv(name, "TOKEN")).toBe("hunter2");
      expect(yield* printenv(name, "PLAIN")).toBe("visible");
      expect(yield* printenv(name, "COUNT")).toBe("3");
      const stored = yield* podmanSecret(secretName);
      expect(stored?.data).toBe("hunter2");
      expect(stored?.labels["alchemy::instance"]).toBeDefined();

      // Unchanged props, including the secret's stored value, plan no change.
      expect((yield* stack.plan(deploy(withToken("hunter2")))).resources.app?.action).toBe("noop");

      // A rotated value is a new secret id: the file changes and the container restarts on it.
      const before = yield* containerId(name);
      expect((yield* stack.plan(deploy(withToken("rotated")))).resources.app?.action).toBe(
        "update",
      );
      yield* stack.deploy(deploy(withToken("rotated")));
      expect(yield* printenv(name, "TOKEN")).toBe("rotated");
      expect(yield* containerId(name)).not.toBe(before);
      const rotated = yield* podmanSecret(secretName);
      expect(rotated?.data).toBe("rotated");
      expect(rotated?.id).not.toBe(stored?.id);
      expect(yield* fs.readFileString(first.path)).not.toContain("rotated");

      // A secret changed out of band is drift the props cannot show: the plan sees it, and deploy puts it back.
      yield* run(["sh", "-c", `printf wrong | podman secret create --replace ${secretName} -`]);
      expect((yield* stack.plan(deploy(withToken("rotated")))).resources.app?.action).toBe(
        "update",
      );
      yield* stack.deploy(deploy(withToken("rotated")));
      expect((yield* podmanSecret(secretName))?.data).toBe("rotated");
      expect(yield* printenv(name, "TOKEN")).toBe("rotated");

      // Dropping the credential from `env` removes its secret and its `Secret=` line.
      const without = yield* stack.deploy(deploy({ PLAIN: "visible" }));
      expect(yield* podmanSecret(secretName)).toBeUndefined();
      const rewritten = yield* fs.readFileString(without.path);
      expect(rewritten).not.toContain("Secret=");
      expect(rewritten).not.toContain("alchemy::secrets");

      // Destroy removes the secret along with the unit.
      yield* stack.deploy(deploy(withToken("again")));
      expect((yield* podmanSecret(secretName))?.data).toBe("again");
      yield* stack.destroy();
      expect(yield* podmanSecret(secretName)).toBeUndefined();
      expect(yield* fs.exists(first.path)).toBe(false);
    }),
  { tags: tags("container"), timeout: 180_000 },
);
