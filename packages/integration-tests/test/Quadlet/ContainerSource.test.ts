import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  activeState,
  LONG_RUNNING,
  loadState,
  podmanExists,
  run,
  tags,
  userDirectory,
} from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const dockerfile = `FROM docker.io/library/alpine:3
ARG GREETING=none
COPY version.txt /version.txt
RUN echo "$GREETING" > /greeting.txt
CMD ["sh", "-c", "trap 'exit 0' TERM; sleep 300 & wait"]
`;

const inContainer = (container: string, file: string) =>
  run(["podman", "exec", container, "cat", file]).pipe(Effect.map((result) => result.stdout));

/** A failing plan's cause as text: the error's tag and message. */
const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
  );

test.provider(
  "builds the image from a context beside the unit, rebuilds it on a change, and drops the build for a registry image",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const context = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-quadlet-source-" });
      const name = `alchemy-test-quadlet-source-${stack.stage}`.toLowerCase();
      yield* fs.writeFileString(path.join(context, "Dockerfile"), dockerfile);
      yield* fs.writeFileString(path.join(context, "version.txt"), "v1\n");

      const deploy = (greeting: string) =>
        Quadlet.Container("app", {
          name,
          context,
          build: { args: { GREETING: greeting } },
          container: { ContainerName: name },
          service: { TimeoutStartSec: "300" },
          scope: "user",
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("hello"));
      const companion = first.companion!;
      expect(companion.path).toBe(path.join(directory, `${name}-container.build`));
      expect(companion.unitName).toBe(`${name}-container-build.service`);
      expect(companion.stagePath).toContain(`container-${name}`);
      expect(yield* podmanExists("image", companion.objectName)).toBe(true);
      expect(yield* activeState(first.unitName)).toBe("active");
      expect(yield* inContainer(name, "/version.txt")).toBe("v1");
      expect(yield* inContainer(name, "/greeting.txt")).toBe("hello");

      // The container names the build; the build names the staged files, never their content.
      const unit = yield* fs.readFileString(first.path);
      expect(unit).toContain(`Image=${name}-container.build`);
      expect(unit).toMatch(/# alchemy::inputs=[0-9a-f]{64}/);
      const build = yield* fs.readFileString(companion.path);
      expect(build).toContain(`# alchemy::companion-of=${name}.container`);
      expect(build).toContain(`File=${companion.stagePath}/Dockerfile`);

      expect((yield* stack.plan(deploy("hello"))).resources.app?.action).toBe("noop");

      // A changed context file rebuilds the image and restarts the container on it.
      const before = (yield* run(["podman", "inspect", name, "--format", "{{.Id}}"])).stdout;
      yield* fs.writeFileString(path.join(context, "version.txt"), "v2\n");
      expect((yield* stack.plan(deploy("hello"))).resources.app?.action).toBe("update");
      const second = yield* stack.deploy(deploy("hello"));
      expect(second.companion!.contentHash).not.toBe(companion.contentHash);
      expect(yield* activeState(second.unitName)).toBe("active");
      expect(yield* inContainer(name, "/version.txt")).toBe("v2");
      expect((yield* run(["podman", "inspect", name, "--format", "{{.Id}}"])).stdout).not.toBe(
        before,
      );

      // The image can go missing out of band: the plan sees it, and deploy builds it again.
      yield* run(["systemctl", "--user", "stop", `${name}.service`]);
      yield* run(["podman", "rmi", "-f", companion.objectName]);
      expect((yield* stack.plan(deploy("hello"))).resources.app?.action).toBe("update");
      yield* stack.deploy(deploy("hello"));
      expect(yield* podmanExists("image", companion.objectName)).toBe(true);
      expect(yield* activeState(`${name}.service`)).toBe("active");

      // A registry image needs no build: the previous generation's file and staged directory go.
      const swapped = yield* stack.deploy(
        Quadlet.Container("app", {
          name,
          image: "docker.io/library/alpine:3",
          container: { ContainerName: name, Exec: LONG_RUNNING },
          scope: "user",
        }),
      );
      expect(swapped.companion).toBeUndefined();
      expect(yield* fs.exists(companion.path)).toBe(false);
      expect(yield* fs.exists(companion.stagePath!)).toBe(false);
      expect(yield* loadState(companion.unitName)).toBe("not-found");
      expect(yield* fs.readFileString(swapped.path)).toContain("Image=docker.io/library/alpine:3");
      expect(yield* activeState(swapped.unitName)).toBe("active");

      // Back to a build, then destroy: both files and the staged context go; the image stays in the store.
      const again = yield* stack.deploy(deploy("hello"));
      expect(yield* fs.exists(again.companion!.path)).toBe(true);
      yield* stack.destroy();
      expect(yield* fs.exists(again.path)).toBe(false);
      expect(yield* fs.exists(again.companion!.path)).toBe(false);
      expect(yield* fs.exists(again.companion!.stagePath!)).toBe(false);
      expect(yield* loadState(again.unitName)).toBe("not-found");
      expect(yield* loadState(again.companion!.unitName)).toBe("not-found");
      yield* run(["podman", "rmi", "-f", companion.objectName]);
    }).pipe(Effect.scoped),
  { tags: tags("container"), timeout: 600_000 },
);

test.provider(
  "builds an inline Dockerfile in an empty context",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* stack.destroy();
      const container = yield* stack.deploy(
        Quadlet.Container("inline", {
          dockerfile: { content: "FROM docker.io/library/alpine:3\nRUN echo inline > /who\n" },
          running: false,
          scope: "user",
        }),
      );
      const companion = container.companion!;
      expect(companion.unitName).toBe(`${container.name}-container-build.service`);
      expect(
        (yield* run(["podman", "run", "--rm", companion.objectName, "cat", "/who"])).stdout,
      ).toBe("inline");
      yield* stack.destroy();
      expect(yield* fs.exists(container.path)).toBe(false);
      expect(yield* fs.exists(companion.path)).toBe(false);
      yield* run(["podman", "rmi", "-f", companion.objectName]);
    }),
  { tags: tags("container"), timeout: 300_000 },
);

test.provider(
  "refuses a container without exactly one image source: at deploy for a new one, at plan for an existing one",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const name = `alchemy-test-quadlet-source-bad-${stack.stage}`.toLowerCase();
      const file = path.join(directory, `${name}.container`);
      const alpine = "docker.io/library/alpine:3";
      const bad = (props: Partial<Quadlet.ContainerProps>) =>
        Quadlet.Container("bad", { name, running: false, scope: "user", ...props });
      yield* stack.destroy();

      // The engine plans a new resource as a create without asking the provider's diff,
      // so a first deploy is refused by reconcile, before it writes anything.
      const cases: Array<[string, Partial<Quadlet.ContainerProps>, string]> = [
        ["none", {}, "no image source"],
        ["both", { image: alpine, context: "." }, "exactly one image source"],
        [
          "inline",
          { context: ".", dockerfile: { content: `FROM ${alpine}\n` } },
          "inline 'dockerfile'",
        ],
        ["options", { image: alpine, build: { args: { A: "1" } } }, "'build' beside 'image'"],
        ["rootfs", { image: alpine, rootfs: "/srv/rootfs" }, "'rootfs' beside"],
      ];
      for (const [label, props, message] of cases) {
        const failure = yield* refusal(stack.deploy(bad(props)));
        expect(failure, label).toContain("QuadletImageSourceError");
        expect(failure, label).toContain(message);
        expect(yield* fs.exists(file), label).toBe(false);
        yield* stack.destroy();
      }

      // An existing resource goes through diff: the same mistake is refused at plan.
      yield* stack.deploy(bad({ image: alpine, container: { Exec: LONG_RUNNING } }));
      const failure = yield* refusal(stack.plan(bad({ image: alpine, context: "." })));
      expect(failure).toContain("QuadletImageSourceError");
      expect(failure).toContain("exactly one image source");
      yield* stack.destroy();
      expect(yield* fs.exists(file)).toBe(false);
    }),
  { tags: tags("container"), timeout: 120_000 },
);

test.provider(
  "a Quadlet.Build and a Container with the same name keep separate files and staged directories",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const context = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-quadlet-source-" });
      const name = `alchemy-test-quadlet-twin-${stack.stage}`.toLowerCase();
      yield* fs.writeFileString(path.join(context, "Dockerfile"), dockerfile);
      yield* fs.writeFileString(path.join(context, "version.txt"), "twin\n");
      yield* stack.destroy();

      const { build, app } = yield* stack.deploy(
        Effect.gen(function* () {
          const build = yield* Quadlet.Build("img", {
            name,
            context,
            scope: "user",
            service: { TimeoutStartSec: "300" },
          });
          const app = yield* Quadlet.Container("app", {
            name,
            context,
            running: false,
            scope: "user",
            service: { TimeoutStartSec: "300" },
          });
          return { build, app };
        }),
      );
      expect(build.path).toBe(path.join(directory, `${name}.build`));
      expect(app.path).toBe(path.join(directory, `${name}.container`));
      expect(app.companion!.path).toBe(path.join(directory, `${name}-container.build`));
      expect(build.stagePath).not.toBe(app.companion!.stagePath);
      expect(yield* fs.exists(`${build.stagePath}/context/version.txt`)).toBe(true);
      expect(yield* fs.exists(`${app.companion!.stagePath}/context/version.txt`)).toBe(true);

      yield* stack.destroy();
      expect(yield* fs.exists(build.path)).toBe(false);
      expect(yield* fs.exists(app.path)).toBe(false);
      expect(yield* fs.exists(app.companion!.path)).toBe(false);
      expect(yield* fs.exists(build.stagePath!)).toBe(false);
      expect(yield* fs.exists(app.companion!.stagePath!)).toBe(false);
      yield* run(["podman", "rmi", "-f", build.objectName, app.companion!.objectName]);
    }).pipe(Effect.scoped),
  { tags: tags("container"), timeout: 600_000 },
);
