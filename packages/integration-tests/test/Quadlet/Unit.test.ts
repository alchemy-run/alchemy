import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const tags = ["provider:quadlet", "provider:quadlet:unit", "local"];

/** The user's Quadlet directory: these tests drive `systemctl --user`, never the machine's units. */
const userDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  return path.join(home, ".config", "containers", "systemd");
});

/** What systemd itself reports for a user unit, read out of band. */
const loadState = (unit: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner
      .spawn(
        ChildProcess.make(
          "systemctl",
          ["--user", "show", unit, "--property=LoadState", "--value"],
          {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      )
      .pipe(
        Effect.flatMap((child) => child.stdout.pipe(Stream.decodeText, Stream.mkString)),
        Effect.scoped,
      );
    return output.trim();
  });

test.provider(
  "writes the unit, reloads systemd, detects out-of-band edits, replaces on rename and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const name = `alchemy-test-quadlet-${stack.stage}`.toLowerCase();
      const file = path.join(directory, `${name}.container`);

      const deploy = (unitName: string, environment: string) =>
        Quadlet.Unit("web", {
          name: unitName,
          image: "docker.io/library/alpine:3",
          container: { Exec: "sleep 300", Environment: [environment] },
          scope: "user",
          running: false,
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy(name, "MODE=one"));
      expect(first.unitName).toBe(`${name}.service`);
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
  { tags, timeout: 120_000 },
);

test.provider(
  "refuses to take over a unit file it did not write",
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
          Quadlet.Unit("foreign", {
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
  { tags, timeout: 60_000 },
);
