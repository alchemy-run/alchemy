import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as compute from "@distilled.cloud/gcp/compute_v1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Metadata keys are project-wide: derive them from the stage so two users
// (or worktrees) running this suite never write the same key.
const keyOf = (stage: string, name: string) =>
  `alchemy-${stage}-${name}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-");

const itemsOf = (project: string) =>
  compute
    .getProjects({ project })
    .pipe(
      Effect.map(
        (current) =>
          new Map(
            (current.commonInstanceMetadata?.items ?? []).map((item) => [item.key, item.value]),
          ),
      ),
    );

test.provider(
  "set, update, and remove project metadata keys, leaving other keys alone",
  (stack) =>
    Effect.gen(function* () {
      const { project } = yield* GcpEnvironment.current;
      const first = keyOf(stack.stage, "first");
      const second = keyOf(stack.stage, "second");
      yield* stack.destroy();

      // Both items write the same project metadata concurrently, so one of
      // them loses the fingerprint race and has to observe again.
      const deploy = (firstValue: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const a = yield* GCP.Compute.ProjectMetadataItem("First", {
              key: first,
              value: firstValue,
            });
            const b = yield* GCP.Compute.ProjectMetadataItem("Second", {
              key: second,
              value: "kept",
            });
            return { a, b };
          }),
        );

      const created = yield* deploy("one");
      expect(created.a).toEqual({ project, key: first, value: "one" });
      expect(created.b).toEqual({ project, key: second, value: "kept" });
      const afterCreate = yield* itemsOf(project);
      expect(afterCreate.get(first)).toEqual("one");
      expect(afterCreate.get(second)).toEqual("kept");

      const updated = yield* deploy("two");
      expect(updated.a.value).toEqual("two");
      const afterUpdate = yield* itemsOf(project);
      expect(afterUpdate.get(first)).toEqual("two");
      expect(afterUpdate.get(second)).toEqual("kept");
      // Keys this stack doesn't own are untouched by its writes.
      for (const [key, value] of afterCreate) {
        if (key !== first && key !== second) expect(afterUpdate.get(key)).toEqual(value);
      }

      yield* stack.destroy();
      const afterDestroy = yield* itemsOf(project);
      expect(afterDestroy.has(first)).toBe(false);
      expect(afterDestroy.has(second)).toBe(false);
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:compute", "live"], timeout: 180_000 },
);
