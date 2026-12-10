import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expectFound, planLookup } from "./lookup.ts";
import {
  activeState,
  LONG_RUNNING,
  loadState,
  podmanExists,
  tags,
  userDirectory,
} from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

test.provider(
  "writes the container, reloads systemd, detects out-of-band edits, replaces on rename and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const name = `alchemy-test-quadlet-${stack.stage}`.toLowerCase();
      const file = path.join(directory, `${name}.container`);

      const deploy = (unitName: string, environment: string) =>
        Quadlet.Container("web", {
          name: unitName,
          image: "docker.io/library/alpine:3",
          container: { Exec: "sleep 300", Environment: [environment] },
          scope: "user",
          running: false,
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy(name, "MODE=one"));
      expect(first.unitName).toBe(`${name}.service`);
      expect(first.ref).toBe(`${name}.container`);
      expect(first.path).toBe(file);
      const written = yield* fs.readFileString(file);
      expect(written).toContain("Image=docker.io/library/alpine:3");
      expect(written).toContain("Environment=MODE=one");
      expect(written).toContain("# alchemy::stack=");
      expect(written).toContain("WantedBy=default.target");
      expect(yield* loadState(`${name}.service`)).toBe("loaded");

      // Unchanged props plan no change.
      expect((yield* stack.plan(deploy(name, "MODE=one"))).resources.web?.action).toBe("noop");

      // A prop change rewrites the file in place.
      yield* stack.deploy(deploy(name, "MODE=two"));
      expect(yield* fs.readFileString(file)).toContain("Environment=MODE=two");

      // An out-of-band edit is a change the props cannot show: the plan still sees it, and deploy reverts it.
      yield* fs.writeFileString(file, `${written}\n# edited by hand\n`);
      expect((yield* stack.plan(deploy(name, "MODE=two"))).resources.web?.action).toBe("update");
      yield* stack.deploy(deploy(name, "MODE=two"));
      expect(yield* fs.readFileString(file)).not.toContain("edited by hand");

      // The name is the physical identity: renaming replaces, and the old file goes.
      const renamed = `${name}-renamed`;
      expect((yield* stack.plan(deploy(renamed, "MODE=two"))).resources.web?.action).toBe(
        "replace",
      );
      yield* stack.deploy(deploy(renamed, "MODE=two"));
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* fs.exists(path.join(directory, `${renamed}.container`))).toBe(true);

      yield* stack.destroy();
      expect(yield* fs.exists(path.join(directory, `${renamed}.container`))).toBe(false);
      expect(yield* loadState(`${renamed}.service`)).toBe("not-found");
    }),
  { tags: tags("container"), timeout: 120_000 },
);

test.provider(
  "runs the container while running is true and stops it when it is turned off",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-run-${stack.stage}`.toLowerCase();
      const unit = `${name}.service`;

      const deploy = (running: boolean) =>
        Quadlet.Container("job", {
          name,
          image: "docker.io/library/alpine:3",
          container: { Exec: LONG_RUNNING, ContainerName: name },
          service: { TimeoutStartSec: "120" },
          scope: "user",
          running,
        });

      yield* stack.destroy();

      const started = yield* stack.deploy(deploy(true));
      expect(started.objectName).toBe(name);
      expect(yield* activeState(unit)).toBe("active");
      expect(yield* podmanExists("container", name)).toBe(true);
      expect((yield* stack.plan(deploy(true))).resources.job?.action).toBe("noop");

      // A unit stopped out of band is drift the plan sees.
      expect((yield* stack.plan(deploy(false))).resources.job?.action).toBe("update");
      yield* stack.deploy(deploy(false));
      expect(yield* activeState(unit)).toBe("inactive");
      expect(yield* podmanExists("container", name)).toBe(false);

      yield* stack.destroy();
      expect(yield* loadState(unit)).toBe("not-found");
    }),
  { tags: tags("container"), timeout: 180_000 },
);

test.provider(
  "refuses to take over a container file it did not write",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const name = `alchemy-test-quadlet-foreign-${stack.stage}`.toLowerCase();
      const file = path.join(directory, `${name}.container`);
      const foreign = "[Container]\nImage=docker.io/library/alpine:3\n";

      yield* stack.destroy();
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(file, foreign);
      yield* Effect.addFinalizer(() => fs.remove(file, { force: true }).pipe(Effect.ignore));

      const refusal = yield* stack
        .deploy(
          Quadlet.Container("foreign", {
            name,
            image: "docker.io/library/alpine:3",
            scope: "user",
            running: false,
          }),
        )
        .pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
        );

      // Refused for the right reason, not for some unrelated failure.
      expect(refusal).toContain("OwnedBySomeoneElse");
      expect(yield* fs.readFileString(file)).toBe(foreign);
    }),
  { tags: tags("container"), timeout: 60_000 },
);

test.provider(
  "generates the name of a container declared without one, and finds it by lookup",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;

      const deploy = () =>
        Quadlet.Container("bare", {
          image: "docker.io/library/alpine:3",
          container: { Exec: LONG_RUNNING },
          scope: "user",
          running: false,
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy());
      // A legal systemd unit and Podman object name: lowercase, within 63 characters,
      // and starting with a letter. A long stack name truncates the readable prefix.
      expect(first.name).toMatch(/^[a-z][a-z0-9-]{0,62}$/);
      expect(first.unitName).toBe(`${first.name}.service`);
      expect(first.path).toBe(path.join(directory, `${first.name}.container`));
      expect(yield* fs.exists(first.path)).toBe(true);
      expect(yield* loadState(first.unitName)).toBe("loaded");

      // The generated name is stable: redeploying plans nothing, and keeps the file.
      expect((yield* stack.plan(deploy())).resources.bare?.action).toBe("noop");
      const second = yield* stack.deploy(deploy());
      expect(second.name).toBe(first.name);

      // A lookup reads the same file without owning it.
      yield* expectFound(Quadlet.Container.lookup({ name: first.name, scope: "user" }), second);

      yield* stack.destroy();
      expect(yield* fs.exists(first.path)).toBe(false);
      expect(yield* loadState(first.unitName)).toBe("not-found");
    }),
  { tags: tags("container"), timeout: 120_000 },
);

test.provider(
  "fails the plan when a looked-up container does not exist",
  () =>
    Effect.gen(function* () {
      const cause = yield* planLookup(
        Quadlet.Container.lookup({ name: "alchemy-lookup-missing", scope: "user" }),
      ).pipe(
        Effect.as(undefined),
        Effect.catchCause((failure) => Effect.succeed(Cause.pretty(failure))),
      );
      expect(cause).toContain("LookupNotFoundError");
    }),
  { tags: tags("container"), timeout: 60_000 },
);
