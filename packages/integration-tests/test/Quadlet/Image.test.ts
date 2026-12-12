import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expectFound } from "./lookup.ts";
import { activeState, LONG_RUNNING, loadState, podmanExists, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const ALPINE = "docker.io/library/alpine:3";

test.provider(
  "pulls an image ahead of the container that runs it, and leaves the image in the store on destroy",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const name = `alchemy-test-quadlet-image-${stack.stage}`.toLowerCase();

      const deploy = (pull: Quadlet.PullPolicy) =>
        Effect.gen(function* () {
          const image = yield* Quadlet.Image("img", { image: ALPINE, pull, scope: "user" });
          const app = yield* Quadlet.Container("app", {
            image: image.ref,
            exec: LONG_RUNNING,
            container: { ContainerName: name },
            service: { TimeoutStartSec: "120" },
            scope: "user",
          });
          return { image, app };
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("missing"));
      expect(first.image.unitName).toMatch(/-image\.service$/);
      expect(first.image.ref).toMatch(/\.image$/);
      expect(first.image.objectName).toBe(ALPINE);
      expect(yield* podmanExists("image", ALPINE)).toBe(true);
      expect(yield* fs.readFileString(first.image.path)).toContain(`Image=${ALPINE}`);

      // The container is wired after the pull, and runs the image it fetched.
      expect(yield* fs.readFileString(first.app.path)).toContain(`Image=${first.image.ref}`);
      expect(
        (yield* run([
          "systemctl",
          "--user",
          "show",
          first.app.unitName,
          "-p",
          "Requires",
          "--value",
        ])).stdout,
      ).toContain(first.image.unitName);
      expect(yield* activeState(first.app.unitName)).toBe("active");
      expect((yield* run(["podman", "inspect", name, "--format", "{{.ImageName}}"])).stdout).toBe(
        ALPINE,
      );
      expect((yield* stack.plan(deploy("missing"))).resources.img?.action).toBe("noop");

      // A changed pull policy rewrites the file in place.
      expect((yield* stack.plan(deploy("newer"))).resources.img?.action).toBe("update");
      const updated = yield* stack.deploy(deploy("newer"));
      expect(yield* fs.readFileString(first.image.path)).toContain("Policy=newer");

      yield* expectFound(
        Quadlet.Image.lookup({ name: updated.image.name, scope: "user" }),
        updated.image,
      );

      // The unit and file go; the pulled image stays for the next user.
      yield* stack.destroy();
      expect(yield* fs.exists(first.image.path)).toBe(false);
      expect(yield* loadState(first.image.unitName)).toBe("not-found");
      expect(yield* podmanExists("image", ALPINE)).toBe(true);
    }),
  { tags: tags("image"), timeout: 180_000 },
);
