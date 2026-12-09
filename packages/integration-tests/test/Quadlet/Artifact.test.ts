import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expectFound } from "./lookup.ts";
import { loadState, podmanExists, run, tags, userDirectory } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

// A registry nothing listens on: the pull fails, and the failure names the pull.
const UNREACHABLE = "localhost:1/alchemy-test/artifact:1";

// An artifact on a registry the machine can reach, such as one pushed to a local
// registry with `podman artifact push`. Set it to run the pull end to end.
const REAL = process.env.QUADLET_TEST_ARTIFACT;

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
    }),
  { tags: tags("artifact"), timeout: 120_000 },
);

test.provider.skipIf(REAL === undefined)(
  "pulls an artifact and leaves it in the store on destroy",
  (stack) =>
    Effect.gen(function* () {
      const reference = REAL!;
      yield* stack.destroy();
      const artifact = yield* stack.deploy(
        Quadlet.Artifact("Config", { artifact: reference, tlsVerify: false, scope: "user" }),
      );
      expect(artifact.unitName).toMatch(/-artifact\.service$/);
      expect((yield* run(["podman", "artifact", "inspect", reference])).exitCode).toBe(0);
      yield* expectFound(Quadlet.Artifact.lookup({ name: artifact.name, scope: "user" }), artifact);
      yield* stack.destroy();
      expect(yield* podmanExists("image", reference)).toBe(false);
      expect((yield* run(["podman", "artifact", "inspect", reference])).exitCode).toBe(0);
    }),
  { tags: tags("artifact"), timeout: 180_000 },
);
