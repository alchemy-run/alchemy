import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const findPort = (sandboxId: string, port: number) =>
  previews
    .getSandboxPort({ sandbox_id: sandboxId, port })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const sandboxGone = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) => s.status === "deleted" || s.status === "deleting"),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

const app = (port: number, isPublic: boolean) =>
  Effect.gen(function* () {
    const box = yield* DaytonaV2.Sandbox("Box", {});
    const exposed = yield* DaytonaV2.SandboxPort("Metrics", {
      sandbox: box,
      port,
      public: isPublic,
    });
    return { box, exposed };
  });

test.provider(
  "expose a sandbox port, flip public in place, move it to another port, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(app(9090, false));
      expect(created.exposed.sandboxId).toBe(created.box.sandboxId);
      expect(created.exposed.port).toBe(9090);
      expect(created.exposed.public).toBe(false);
      expect((yield* findPort(created.box.sandboxId, 9090))?.public).toBe(false);

      // `public` updates the same exposure in place.
      const opened = yield* stack.deploy(app(9090, true));
      expect(opened.exposed.public).toBe(true);
      expect(opened.exposed.createdAt).toBe(created.exposed.createdAt);
      expect((yield* findPort(created.box.sandboxId, 9090))?.public).toBe(true);

      // A new port is a new exposure; the old one is removed.
      const moved = yield* stack.deploy(app(9091, true));
      expect(moved.exposed.port).toBe(9091);
      expect(moved.box.sandboxId).toBe(created.box.sandboxId);
      const exposed9091 = yield* findPort(created.box.sandboxId, 9091);
      expect(exposed9091?.port).toBe(9091);
      expect(exposed9091?.public).toBe(true);
      expect(exposed9091?.url).toBe(moved.exposed.url);
      expect(yield* findPort(created.box.sandboxId, 9090)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* sandboxGone(created.box.sandboxId)).toBe(true);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider(
  "refuse a port its Sandbox claims, so neither resource removes the other's",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { box } = yield* stack.deploy(
        Effect.gen(function* () {
          return { box: yield* DaytonaV2.Sandbox("Box", {}) };
        }),
      );
      // A Sandbox reconcile that claimed 9094 and failed before exposing it.
      const current = yield* sandboxes.getSandbox({ sandbox_id: box.sandboxId });
      yield* sandboxes.setSandboxLabels({
        sandbox_id: box.sandboxId,
        labels: { ...current.labels, "alchemy.ports": "9094" },
      });

      const refused = yield* stack.deploy(app(9094, false)).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(DaytonaV2.PortClaimedBySandbox);
      expect(yield* findPort(box.sandboxId, 9094)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* sandboxGone(box.sandboxId)).toBe(true);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
