import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Daytona.providers() });

const findPort = (sandboxId: string, port: number) =>
  previews
    .getSandboxPort({ sandbox_id: sandboxId, port })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const sandboxGone = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) => s.status === "deleted" || s.status === "deleting"),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

const app = (ports: Daytona.SandboxPortExposure[]) => Daytona.Sandbox("Box", { ports });

test.provider(
  "expose a sandbox's ports, flip public in place, move one to another port, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(app([{ port: 9090 }]));
      expect(created.managedPorts).toEqual([9090]);
      expect((yield* findPort(created.sandboxId, 9090))?.public).toBe(false);
      expect(created.previewUrls[9090]).toBeTypeOf("string");

      // `public` updates the same exposure in place, on the same sandbox.
      const opened = yield* stack.deploy(app([{ port: 9090, public: true }]));
      expect(opened.sandboxId).toBe(created.sandboxId);
      expect((yield* findPort(created.sandboxId, 9090))?.public).toBe(true);

      // A port dropped from the list is closed; a new one is exposed.
      const moved = yield* stack.deploy(app([{ port: 9091, public: true }]));
      expect(moved.sandboxId).toBe(created.sandboxId);
      expect(moved.managedPorts).toEqual([9091]);
      const exposed9091 = yield* findPort(created.sandboxId, 9091);
      expect(exposed9091?.public).toBe(true);
      expect(exposed9091?.url).toBe(moved.previewUrls[9091]);
      expect(yield* findPort(created.sandboxId, 9090)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* sandboxGone(created.sandboxId)).toBe(true);
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);
