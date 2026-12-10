import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Nuke from "alchemy/Nuke";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import { activeState, loadState, podmanExists, podmanSecret, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const dockerfile = `FROM docker.io/library/alpine:3
CMD ["sh", "-c", "trap 'exit 0' TERM; sleep 300 & wait"]
`;

test.provider(
  "lets pnpm nuke find and remove what a stack left behind: units, builds, staged files and secrets",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = `alchemy-test-quadlet-list-${stack.stage}`.toLowerCase();
      const names = {
        container: base,
        volume: `${base}-vol`,
        secret: `${base}-sec`,
        envSecret: `${base}-env-TOKEN`,
      };
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* Quadlet.Container("App", {
            name: names.container,
            dockerfile: { content: dockerfile },
            env: { TOKEN: Redacted.make("hunter2") },
            scope: "user",
          });
          const volume = yield* Quadlet.Volume("Data", { name: names.volume, scope: "user" });
          const secret = yield* Quadlet.Secret("Credential", {
            name: names.secret,
            value: Redacted.make("s3cret"),
          });
          return { container, volume, secret };
        }),
      );
      const { container, volume } = deployed;
      const companion = container.companion!;
      expect(yield* activeState(container.unitName)).toBe("active");
      expect(yield* fs.exists(container.stagePath ?? companion.stagePath!)).toBe(true);
      expect((yield* podmanSecret(names.envSecret))?.data).toBe("hunter2");
      expect((yield* podmanSecret(names.secret))?.data).toBe("s3cret");

      // What the nuke command does first: ask every provider what exists on this machine.
      const context = yield* Effect.context<never>();
      const scan = yield* Nuke.list({ mode: "live", context, include: ["Quadlet.*"] });
      expect(scan.failures).toEqual([]);
      const named = (name: string) =>
        scan.resources.filter((resource) => resource.attributes.name === name);
      const secretNamed = (name: string) =>
        scan.resources.filter((resource) => resource.attributes.secretName === name);

      // The container is found once, with its build and staged files; the build is not a target of its own.
      expect(named(names.container)).toHaveLength(1);
      expect(named(`${names.container}-container`)).toHaveLength(0);
      const found = named(names.container)[0]!.attributes as unknown as typeof container;
      expect(found.path).toBe(container.path);
      expect(found.companion?.path).toBe(companion.path);
      expect(found.companion?.stagePath ?? found.stagePath).toBe(
        companion.stagePath ?? container.stagePath,
      );
      expect(named(names.volume)).toHaveLength(1);
      expect(secretNamed(names.secret)).toHaveLength(1);
      expect(secretNamed(names.envSecret)).toHaveLength(1);

      // Machine-wide, so only what this test deployed is destroyed: the user's own units are also listed.
      const mine = new Set([names.container, names.volume]);
      const mySecrets = new Set([names.secret, names.envSecret]);
      const targets = scan.resources.filter(
        (resource) =>
          mine.has(String(resource.attributes.name)) ||
          mySecrets.has(String(resource.attributes.secretName)),
      );
      expect(targets).toHaveLength(4);

      // Nuke has no state: it deletes from what `list` returned and an empty instance id.
      const result = yield* Nuke.destroy({
        targets,
        context,
        strategy: { type: "independent", retries: 0 },
      });
      expect(result.failed).toEqual([]);
      expect(result.deleted).toHaveLength(4);

      expect(yield* loadState(container.unitName)).toBe("not-found");
      expect(yield* loadState(companion.unitName)).toBe("not-found");
      expect(yield* fs.exists(container.path)).toBe(false);
      expect(yield* fs.exists(companion.path)).toBe(false);
      expect(yield* fs.exists(companion.stagePath ?? container.stagePath!)).toBe(false);
      expect(yield* fs.exists(volume.path)).toBe(false);
      expect(yield* podmanExists("volume", volume.objectName)).toBe(false);
      expect(yield* podmanSecret(names.envSecret)).toBeUndefined();
      expect(yield* podmanSecret(names.secret)).toBeUndefined();

      // The stack's rows now name what is gone: destroy is idempotent.
      yield* stack.destroy();
      yield* run(["podman", "rmi", "-f", companion.objectName]);
    }),
  { tags: tags("container"), timeout: 300_000 },
);
