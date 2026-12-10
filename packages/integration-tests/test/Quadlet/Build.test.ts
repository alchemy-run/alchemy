import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expectFound } from "./lookup.ts";
import { activeState, loadState, podmanExists, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const dockerfile = `FROM docker.io/library/alpine:3
ARG GREETING=none
COPY version.txt /version.txt
RUN echo "$GREETING" > /greeting.txt
CMD ["sh", "-c", "trap 'exit 0' TERM; sleep 300 & wait"]
`;

const inContainer = (container: string, file: string) =>
  run(["podman", "exec", container, "cat", file]).pipe(Effect.map((result) => result.stdout));

test.provider(
  "builds a context on the host, rebuilds it when a file changes, and runs it",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const context = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-quadlet-build-" });
      const name = `alchemy-test-quadlet-build-${stack.stage}`.toLowerCase();
      yield* fs.writeFileString(path.join(context, "Dockerfile"), dockerfile);
      yield* fs.writeFileString(path.join(context, "version.txt"), "v1\n");
      yield* fs.writeFileString(path.join(context, "ignored.txt"), "never sent\n");
      yield* fs.writeFileString(path.join(context, ".dockerignore"), "ignored.txt\n");

      const deploy = (greeting: string) =>
        Effect.gen(function* () {
          const build = yield* Quadlet.Build("img", {
            context,
            buildArgs: { GREETING: greeting },
            scope: "user",
            service: { TimeoutStartSec: "300" },
          });
          const app = yield* Quadlet.Container("app", {
            image: build,
            container: { ContainerName: name },
            service: { TimeoutStartSec: "300" },
            scope: "user",
          });
          return { build, app };
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("hello"));
      expect(first.build.unitName).toMatch(/-build\.service$/);
      expect(first.build.ref).toMatch(/\.build$/);
      expect(first.build.stagePath).toBeDefined();
      expect(yield* podmanExists("image", first.build.objectName)).toBe(true);
      expect(yield* activeState(first.app.unitName)).toBe("active");
      expect(yield* inContainer(name, "/version.txt")).toBe("v1");
      expect(yield* inContainer(name, "/greeting.txt")).toBe("hello");

      // The file names the staged files, never their content or any credential.
      const unit = yield* fs.readFileString(first.build.path);
      expect(unit).toContain(`File=${first.build.stagePath}/Dockerfile`);
      expect(unit).toContain(`SetWorkingDirectory=${first.build.stagePath}/context`);
      expect(unit).toMatch(/# alchemy::inputs=[0-9a-f]{64}/);
      // .dockerignore keeps a file out of the context.
      expect(yield* fs.exists(`${first.build.stagePath}/context/ignored.txt`)).toBe(false);
      expect(yield* fs.exists(`${first.build.stagePath}/context/version.txt`)).toBe(true);

      expect((yield* stack.plan(deploy("hello"))).resources.img?.action).toBe("noop");
      expect((yield* stack.plan(deploy("hello"))).resources.app?.action).toBe("noop");

      // An ignored file does not rebuild.
      yield* fs.writeFileString(path.join(context, "ignored.txt"), "still never sent\n");
      expect((yield* stack.plan(deploy("hello"))).resources.img?.action).toBe("noop");

      // A changed context file rebuilds the image and restarts the container on it.
      const before = (yield* run(["podman", "inspect", name, "--format", "{{.Id}}"])).stdout;
      yield* fs.writeFileString(path.join(context, "version.txt"), "v2\n");
      expect((yield* stack.plan(deploy("hello"))).resources.img?.action).toBe("update");
      const second = yield* stack.deploy(deploy("hello"));
      expect(second.build.contentHash).not.toBe(first.build.contentHash);
      expect(yield* activeState(second.app.unitName)).toBe("active");
      expect(yield* inContainer(name, "/version.txt")).toBe("v2");
      expect((yield* run(["podman", "inspect", name, "--format", "{{.Id}}"])).stdout).not.toBe(
        before,
      );

      // A changed build argument rebuilds too.
      const third = yield* stack.deploy(deploy("goodbye"));
      expect(yield* inContainer(name, "/greeting.txt")).toBe("goodbye");

      // A lookup never writes or removes anything, so it reports no staged directory.
      const { stagePath: _stagePath, ...attributes } = third.build;
      yield* expectFound(
        Quadlet.Build.lookup({ name: third.build.name, scope: "user" }),
        attributes,
      );

      // The unit, file and staged context go; the built image stays in the store.
      yield* stack.destroy();
      expect(yield* fs.exists(first.build.path)).toBe(false);
      expect(yield* fs.exists(first.build.stagePath!)).toBe(false);
      expect(yield* loadState(first.build.unitName)).toBe("not-found");
    }).pipe(Effect.scoped),
  { tags: tags("build"), timeout: 600_000 },
);

test.provider(
  "builds an inline Dockerfile in an empty context",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* stack.destroy();
      const build = yield* stack.deploy(
        Quadlet.Build("inline", {
          dockerfile: { content: "FROM docker.io/library/alpine:3\nRUN echo inline > /who\n" },
          scope: "user",
          service: { TimeoutStartSec: "300" },
        }),
      );
      expect(yield* podmanExists("image", build.objectName)).toBe(true);
      expect((yield* run(["podman", "run", "--rm", build.objectName, "cat", "/who"])).stdout).toBe(
        "inline",
      );
      yield* stack.destroy();
      expect(yield* fs.exists(build.path)).toBe(false);
    }),
  { tags: tags("build"), timeout: 300_000 },
);
