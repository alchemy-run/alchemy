import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) =>
      s.status === "deleted" || s.status === "deleting" || s.status === "lost" ? undefined : s,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider(
  "create a v2 sandbox, update labels and network policy in place, stop and destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Sandbox("Box", {
          persistent: true,
          labels: { env: "test" },
          networkPolicy: {
            blockAll: true,
            allowDomains: ["example.com"],
          },
          state: "running",
        }),
      );
      expect(created.status).toBe("running");
      expect(created.labels).toMatchObject({ env: "test" });

      const observedPolicy1 = yield* sandboxes.getSandboxNetworkPolicy({
        sandbox_id: created.sandboxId,
      });
      expect(observedPolicy1.desired?.block_all).toBe(true);
      expect(observedPolicy1.desired?.allow_domains).toEqual(["example.com"]);

      const updated = yield* stack.deploy(
        DaytonaV2.Sandbox("Box", {
          persistent: true,
          labels: { env: "updated" },
          networkPolicy: {
            blockAll: true,
            allowDomains: ["example.com", "api.github.com"],
          },
          state: "stopped",
        }),
      );
      expect(updated.sandboxId).toBe(created.sandboxId);
      expect(updated.status).toBe("stopped");
      expect(updated.labels).toMatchObject({ env: "updated" });

      const observedBox = yield* find(created.sandboxId);
      expect(observedBox?.status).toBe("stopped");
      expect(observedBox?.labels?.env).toBe("updated");
      const observedPolicy2 = yield* sandboxes.getSandboxNetworkPolicy({
        sandbox_id: created.sandboxId,
      });
      expect(observedPolicy2.desired?.allow_domains).toEqual(["example.com", "api.github.com"]);

      yield* stack.destroy();
      expect(yield* find(created.sandboxId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "provider:daytona-v2:sandbox", "live"], timeout: 300_000 },
);

test.provider(
  "rebuilding the sandbox's image replaces the sandbox onto the new image, then deletes the old one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const app = (source: string) =>
        Effect.gen(function* () {
          const base = yield* DaytonaV2.Image("Base", { image: source });
          const box = yield* DaytonaV2.Sandbox("Box", { image: base });
          return { base, box };
        });

      const first = yield* stack.deploy(app("node:22-bookworm-slim"));
      expect(first.box.imageId).toBe(first.base.imageId);

      // New source: the Image is rebuilt (created first under a fresh generated
      // name), and the sandbox must move to it rather than keep booting the old
      // one, which Daytona then lets us delete.
      const second = yield* stack.deploy(app("node:20-bookworm-slim"));
      expect(second.base.imageId).not.toBe(first.base.imageId);
      expect(second.box.sandboxId).not.toBe(first.box.sandboxId);
      expect(second.box.imageId).toBe(second.base.imageId);
      expect(yield* find(first.box.sandboxId)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* find(second.box.sandboxId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 300_000 },
);
