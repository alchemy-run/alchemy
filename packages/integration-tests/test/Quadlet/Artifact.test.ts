import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { expectFound } from "./lookup.ts";
import { activeState, loadState, run, tags, userDirectory } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

// A registry nothing listens on: the pull fails, and the failure names the pull.
const UNREACHABLE = "localhost:1/alchemy-test/artifact:1";

test.provider(
  "generates a unit for an artifact file, and runs its pull",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      yield* stack.destroy();

      const failure = yield* stack
        .deploy(
          Quadlet.Artifact("Config", {
            name: `alchemy-test-quadlet-artifact-${stack.stage}`.toLowerCase(),
            artifact: UNREACHABLE,
            retry: 0,
            tlsVerify: false,
            quiet: true,
            scope: "user",
          }),
        )
        .pipe(Effect.flip);

      // The generator accepted the file's keys and systemd ran the unit: the pull is what failed.
      expect(String(failure)).toMatch(/-artifact\.service/);
      const file = path.join(
        directory,
        `alchemy-test-quadlet-artifact-${stack.stage}.artifact`.toLowerCase(),
      );
      const content = yield* fs.readFileString(file);
      expect(content).toContain(`Artifact=${UNREACHABLE}`);
      expect(content).toContain("TLSVerify=false");
      expect(content).toContain("Retry=0");
      expect(
        yield* loadState(
          `alchemy-test-quadlet-artifact-${stack.stage}-artifact.service`.toLowerCase(),
        ),
      ).toBe("loaded");

      yield* stack.destroy();
      expect(yield* fs.exists(file)).toBe(false);
      // The pull failed, so the unit ended `failed`: destroy clears that, not just the file.
      expect(
        yield* activeState(
          `alchemy-test-quadlet-artifact-${stack.stage}-artifact.service`.toLowerCase(),
        ),
      ).toBe("inactive");
    }),
  { tags: tags("artifact"), timeout: 120_000 },
);

test.provider(
  "pulls an artifact from a registry it can reach and leaves it in the store on destroy",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = `alchemy-test-quadlet-artifact-real-${stack.stage}`.toLowerCase();
      yield* stack.destroy();

      // A registry of our own, on the port Podman picks, so the test needs nothing from the machine.
      const registryProps: Quadlet.ContainerProps = {
        name: `${base}-registry`,
        image: "docker.io/library/registry:2",
        ports: [{ internal: 5000 }],
        scope: "user",
      };
      const registry = yield* stack.deploy(Quadlet.Container("Registry", registryProps));
      const port = yield* run(["podman", "port", registry.objectName, "5000"]).pipe(
        Effect.flatMap((result) => {
          const found = /:(\d+)\s*$/m.exec(result.stdout)?.[1];
          return found === undefined
            ? Effect.fail(new Error(`podman port printed '${result.stdout}'`))
            : Effect.succeed(found);
        }),
      );
      const reference = `localhost:${port}/alchemy-test/config:1`;

      // Push a file to it, then drop the local copy, so the unit's pull is the only way it gets back.
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "quadlet-artifact-" });
      const file = path.join(directory, "config.txt");
      yield* fs.writeFileString(file, "from the registry");
      expect((yield* run(["podman", "artifact", "add", reference, file])).exitCode).toBe(0);
      yield* run(["podman", "artifact", "push", "--tls-verify=false", reference]).pipe(
        Effect.flatMap((result) =>
          result.exitCode === 0 ? Effect.void : Effect.fail(new Error(result.stdout)),
        ),
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
      );
      expect((yield* run(["podman", "artifact", "rm", reference])).exitCode).toBe(0);
      expect((yield* run(["podman", "artifact", "inspect", reference])).exitCode).not.toBe(0);

      const artifact = yield* stack.deploy(
        Effect.gen(function* () {
          yield* Quadlet.Container("Registry", registryProps);
          return yield* Quadlet.Artifact("Config", {
            name: base,
            artifact: reference,
            tlsVerify: false,
            scope: "user",
          });
        }),
      );
      expect(artifact.unitName).toMatch(/-artifact\.service$/);
      expect((yield* run(["podman", "artifact", "inspect", reference])).exitCode).toBe(0);
      yield* expectFound(Quadlet.Artifact.lookup({ name: artifact.name, scope: "user" }), artifact);

      yield* stack.destroy();
      expect(yield* loadState(artifact.unitName)).toBe("not-found");
      // The unit only pulls, and removing it keeps what it pulled, as it does for an image.
      expect((yield* run(["podman", "artifact", "inspect", reference])).exitCode).toBe(0);
      yield* run(["podman", "artifact", "rm", reference]);
    }).pipe(Effect.scoped),
  { tags: tags("artifact"), timeout: 300_000 },
);
