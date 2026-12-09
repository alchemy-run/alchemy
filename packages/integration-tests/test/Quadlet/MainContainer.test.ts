import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import Server1 from "./fixtures/server-v1.ts";
import Server2 from "./fixtures/server-v2.ts";
import { activeState, loadState, run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

/** The host port Podman published the container's port 3000 on. */
const publishedPort = (container: string) =>
  run(["podman", "port", container, "3000"]).pipe(
    Effect.flatMap((result) => {
      const port = /:(\d+)\s*$/m.exec(result.stdout)?.[1];
      return port === undefined
        ? Effect.fail(new Error(`podman port ${container} printed '${result.stdout}'`))
        : Effect.succeed(Number(port));
    }),
  );

/** What the program answers: retried, since the container is still starting. */
const ask = Effect.fn(function* (container: string) {
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* () {
    const port = yield* publishedPort(container);
    const response = yield* client.get(`http://127.0.0.1:${port}/`);
    if (response.status !== 200) return yield* Effect.fail(new Error(`status ${response.status}`));
    return (yield* response.json) as { version: number; greeting: string };
  }).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }));
});

test.provider(
  "bundles an Effect program into the image, rebuilds it when the program changes, and removes the build with the container",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Server1;
        }),
      );
      expect(yield* activeState(first.unitName)).toBe("active");
      // The program ran in the image, with the unit's environment and no host port chosen by the test.
      expect(yield* ask(first.objectName)).toEqual({ version: 1, greeting: "hello" });

      // The unit names the build it owns, and carries the platform's environment.
      const unit = yield* fs.readFileString(first.path);
      expect(unit).toContain(`Image=${first.name}-container.build`);
      expect(unit).toContain("Environment=ALCHEMY_PHASE=runtime");
      expect(unit).toContain("Environment=PORT=3000");
      expect(first.companion).toBeDefined();
      expect(yield* fs.exists(first.companion!.path)).toBe(true);

      // The same program plans no change.
      const same = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Server1;
        }),
      );
      expect(same.resources.Server?.action).toBe("noop");

      // Only the program differs: the bundle changes, so the image rebuilds and the container restarts on it.
      const changed = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Server2;
        }),
      );
      expect(changed.resources.Server?.action).toBe("update");
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Server2;
        }),
      );
      expect(second.unitName).toBe(first.unitName);
      expect(yield* ask(second.objectName)).toEqual({ version: 2, greeting: "hello" });

      // Destroy removes the container's unit, its build and the staged bundle.
      yield* stack.destroy();
      expect(yield* loadState(first.unitName)).toBe("not-found");
      expect(yield* fs.exists(first.path)).toBe(false);
      expect(yield* fs.exists(first.companion!.path)).toBe(false);
      expect(yield* fs.exists(first.companion!.stagePath!)).toBe(false);
    }),
  { tags: tags("container"), timeout: 300_000 },
);

test.provider(
  "bundles a plain program that has no Alchemy implementation as it is",
  (stack) =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      yield* stack.destroy();
      const container = yield* stack.deploy(
        Quadlet.Container("Plain", {
          main: new URL("./fixtures/plain-server.ts", import.meta.url).href,
          port: 3000,
          ports: [{ internal: 3000 }],
          scope: "user",
        }),
      );
      const body = yield* Effect.gen(function* () {
        const port = yield* publishedPort(container.objectName);
        const response = yield* client.get(`http://127.0.0.1:${port}/`);
        if (response.status !== 200) {
          return yield* Effect.fail(new Error(`status ${response.status}`));
        }
        return yield* response.text;
      }).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }));
      expect(body).toBe("plain");
      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 300_000 },
);

test.provider(
  "refuses a bundled program on a Quadlet image resource",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            const image = yield* Quadlet.Image("base", {
              image: "docker.io/library/alpine:3",
              scope: "user",
            });
            return yield* Quadlet.Container("Program", {
              main: import.meta.url,
              image,
              scope: "user",
            });
          }),
        )
        .pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
        );
      expect(refused).toContain("QuadletImageSourceError");
      expect(refused).toContain("'main' needs a registry reference");
      yield* stack.destroy();
    }),
  { tags: tags("container"), timeout: 120_000 },
);
