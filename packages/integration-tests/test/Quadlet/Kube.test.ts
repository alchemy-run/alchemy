import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expectFound } from "./lookup.ts";
import { activeState, loadState, podmanExists, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const manifest = (pod: string, message: string) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: pod },
  spec: {
    // No bridge: the test checks the unit, not Podman's networking.
    hostNetwork: true,
    containers: [
      {
        name: "main",
        image: "docker.io/library/alpine:3",
        command: ["sh", "-c", `trap 'exit 0' TERM; echo ${message} > /message; sleep 300 & wait`],
      },
    ],
  },
});

const message = (pod: string) =>
  run(["podman", "exec", `${pod}-main`, "cat", "/message"]).pipe(
    Effect.map((result) => result.stdout),
  );

test.provider(
  "plays a manifest, restarts the play when the manifest changes, and tears the pod down",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const pod = `alchemy-test-quadlet-kube-${stack.stage}`.toLowerCase();

      const deploy = (text: string) =>
        Effect.gen(function* () {
          return yield* Quadlet.Kube("play", {
            yaml: manifest(pod, text),
            scope: "user",
            service: { TimeoutStartSec: "300" },
          });
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("one"));
      expect(first.ref).toMatch(/\.kube$/);
      expect(first.unitName).toMatch(/\.service$/);
      expect(first.stagePath).toBeDefined();
      expect(yield* activeState(first.unitName)).toBe("active");
      expect(yield* podmanExists("pod", pod)).toBe(true);
      expect(yield* message(pod)).toBe("one");
      expect(yield* fs.readFileString(first.path)).toContain(`Yaml=${first.stagePath}/play.yaml`);
      expect(yield* fs.exists(`${first.stagePath}/play.yaml`)).toBe(true);
      expect((yield* stack.plan(deploy("one"))).resources.play?.action).toBe("noop");

      // A changed manifest rewrites the unit and replays it.
      expect((yield* stack.plan(deploy("two"))).resources.play?.action).toBe("update");
      const second = yield* stack.deploy(deploy("two"));
      expect(yield* activeState(second.unitName)).toBe("active");
      expect(yield* message(pod)).toBe("two");

      const { stagePath: _stagePath, ...attributes } = second;
      yield* expectFound(Quadlet.Kube.lookup({ name: second.name, scope: "user" }), attributes);

      yield* stack.destroy();
      expect(yield* fs.exists(first.path)).toBe(false);
      expect(yield* fs.exists(first.stagePath!)).toBe(false);
      expect(yield* loadState(first.unitName)).toBe("not-found");
      expect(yield* podmanExists("pod", pod)).toBe(false);
    }),
  { tags: tags("kube"), timeout: 300_000 },
);
