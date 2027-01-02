import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: Daytona.providers() });

const find = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) =>
      s.status === "deleted" || s.status === "deleting" || s.status === "lost" ? undefined : s,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider(
  "create a sandbox, update labels and network policy in place, stop and destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Daytona.Sandbox("Box", {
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
        Daytona.Sandbox("Box", {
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
  { tags: ["provider:daytona", "provider:daytona:sandbox", "live"], timeout: 300_000 },
);

test.provider(
  "rebuilding the sandbox's image replaces the sandbox onto the new image, then deletes the old one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const app = (source: string) =>
        Effect.gen(function* () {
          const base = yield* Daytona.Image("Base", { image: source });
          const box = yield* Daytona.Sandbox("Box", { image: base });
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
  { tags: ["provider:daytona", "live"], timeout: 300_000 },
);

// A kvm sandbox needs the organization's kvm sandboxes. Without them Daytona
// refuses with FeatureNotEnabled; with them the sandbox reports `/dev/kvm`.
test.provider(
  "a kvm sandbox boots with nested virtualization, or is refused with FeatureNotEnabled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const result = yield* stack
        .deploy(Daytona.Sandbox("VmHost", { kvm: true }))
        .pipe(Effect.result);
      if (Result.isFailure(result)) {
        expect(result.failure).toBeInstanceOf(sandboxes.FeatureNotEnabled);
      } else {
        expect(result.success.kvm).toBe(true);
        expect((yield* find(result.success.sandboxId))?.kvm).toBe(true);
      }
      yield* stack.destroy();
      if (Result.isSuccess(result)) {
        expect(yield* find(result.success.sandboxId)).toBeUndefined();
      }
    }),
  { tags: ["provider:daytona", "live"], timeout: 180_000 },
);

test.provider(
  "a GPU sandbox without an image is refused before anything is created",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const refused = yield* stack
        .deploy(Daytona.Sandbox("Trainer", { class: "gpu", gpu: 1 }))
        .pipe(Effect.flip);
      expect(refused).toBeInstanceOf(Daytona.GpuSandboxImageRequired);
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);

// A GPU sandbox is a paid H100 or DGX Spark; set DAYTONA_TEST_GPU=1 on an
// organization with GPU access to run it.
test.provider.skipIf(!process.env.DAYTONA_TEST_GPU)(
  "create a GPU sandbox on an H100 and destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cuda = yield* Daytona.Image("Cuda", {
            image: "nvidia/cuda:12.6.2-base-ubuntu24.04",
          });
          return yield* Daytona.Sandbox("Trainer", {
            class: "gpu",
            image: cuda,
            gpu: 1,
            gpuType: "h100",
            lifecyclePolicy: { timeout: "10 minutes", onTimeout: "delete" },
          });
        }),
      );
      expect(created.class).toBe("gpu");
      expect(created.gpuCount).toBe(1);
      expect((yield* find(created.sandboxId))?.gpu_type).toBe("h100");
      yield* stack.destroy();
      expect(yield* find(created.sandboxId)).toBeUndefined();
    }),
  { tags: ["provider:daytona", "live"], timeout: 600_000 },
);
