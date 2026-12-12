import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as memoryStores from "@distilled.cloud/anthropic/unstable/beta_memory_stores";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

const readMemory = (memoryStoreId: string, memoryId: string) =>
  memoryStores
    .getMemory({ memory_store_id: memoryStoreId, memory_id: memoryId, view: "full", anthropicBeta })
    .pipe(
      Effect.map((memory) => ({ path: memory.path, content: memory.content })),
      Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
    );

test.provider(
  "create, rewrite, converge after an agent's edit, move and delete a memory",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (path: string, content: string) =>
        Effect.gen(function* () {
          const store = yield* Anthropic.MemoryStore("Notes", {});
          const memory = yield* Anthropic.Memory("Formatting", {
            memoryStore: store.memoryStoreId,
            path,
            content,
          });
          return { store, memory };
        });

      const created = yield* stack.deploy(
        program("/standards/formatting.md", "Dates are ISO-8601."),
      );
      const { memoryStoreId } = created.store;
      expect(created.memory.memoryId).toMatch(/^mem_/);
      expect(created.memory.memoryStoreId).toBe(memoryStoreId);
      expect(yield* readMemory(memoryStoreId, created.memory.memoryId)).toEqual({
        path: "/standards/formatting.md",
        content: "Dates are ISO-8601.",
      });

      const plan = yield* stack.plan(program("/standards/formatting.md", "Dates are ISO-8601."));
      expect(plan.resources.Formatting.action).toBe("noop");

      // New content rewrites the same memory.
      const rewritten = yield* stack.deploy(
        program("/standards/formatting.md", "Dates are RFC 3339."),
      );
      expect(rewritten.memory.memoryId).toBe(created.memory.memoryId);
      expect(rewritten.memory.contentSha256).not.toBe(created.memory.contentSha256);

      // Something else edits the document; the next change to the props
      // writes the declared content over what is observed, and moves it.
      yield* memoryStores.updateMemory({
        memory_store_id: memoryStoreId,
        memory_id: created.memory.memoryId,
        content: "edited elsewhere",
        anthropicBeta,
      });
      const moved = yield* stack.deploy(program("/standards/dates.md", "Dates are RFC 3339."));
      expect(moved.memory.memoryId).toBe(created.memory.memoryId);
      expect(yield* readMemory(memoryStoreId, created.memory.memoryId)).toEqual({
        path: "/standards/dates.md",
        content: "Dates are RFC 3339.",
      });

      yield* stack.destroy();
      expect(yield* readMemory(memoryStoreId, created.memory.memoryId)).toBeUndefined();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:memory", "live"], timeout: 120_000 },
);
