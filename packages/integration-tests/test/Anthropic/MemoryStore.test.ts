import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as memoryStores from "@distilled.cloud/anthropic/unstable/beta_memory_stores";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

const storeExists = (memoryStoreId: string) =>
  memoryStores.getMemoryStore({ memory_store_id: memoryStoreId, anthropicBeta }).pipe(
    Effect.map((store) => store.archived_at === null),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

test.provider(
  "create, update and delete a memory store",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: Anthropic.MemoryStoreProps) =>
        Effect.gen(function* () {
          return yield* Anthropic.MemoryStore("Preferences", props);
        });

      const created = yield* stack.deploy(
        program({ description: "Per-user preferences.", metadata: { team: "agents" } }),
      );
      expect(created.memoryStoreId).toMatch(/^memstore_/);
      const observed = yield* memoryStores.getMemoryStore({
        memory_store_id: created.memoryStoreId,
        anthropicBeta,
      });
      expect(observed.description).toBe("Per-user preferences.");
      expect(observed.metadata["alchemy::id"]).toBe("Preferences");

      const plan = yield* stack.plan(
        program({ description: "Per-user preferences.", metadata: { team: "agents" } }),
      );
      expect(plan.resources.Preferences.action).toBe("noop");

      // Rename, drop the description and swap the metadata, in place.
      const updated = yield* stack.deploy(
        program({ name: `${stack.stage}-preferences`, metadata: { owner: "infra" } }),
      );
      expect(updated.memoryStoreId).toBe(created.memoryStoreId);
      const after = yield* memoryStores.getMemoryStore({
        memory_store_id: created.memoryStoreId,
        anthropicBeta,
      });
      expect(after.name).toBe(`${stack.stage}-preferences`);
      expect(after.description).toBe("");
      expect(after.metadata.owner).toBe("infra");
      expect(after.metadata.team).toBeUndefined();

      yield* stack.destroy();
      expect(yield* storeExists(created.memoryStoreId)).toBe(false);
    }),
  { tags: ["provider:anthropic", "provider:anthropic:memory-store", "live"], timeout: 120_000 },
);
