import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ingestKeysApi from "@distilled.cloud/braintrust/ingest_keys";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import type { InputProps } from "alchemy/Input";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { testName } from "../names.ts";
import { eventually, expectFound, loseCreateReply } from "./lookup.ts";

const { test } = Test.make({ providers: Braintrust.providers() });

const tags = ["provider:braintrust", "provider:braintrust:ingest-key", "live"];

// There is no get by id; a key exists while its project lists it.
const listedIds = (projectId: string) =>
  Stream.runCollect(ingestKeysApi.listIngestKeys.items({ project_id: projectId })).pipe(
    Effect.map((keys) => keys.map((key) => key.id)),
  );

const listedKey = (projectId: string, ingestKeyId: string) =>
  Stream.runCollect(ingestKeysApi.listIngestKeys.items({ project_id: projectId })).pipe(
    Effect.map((keys) => keys.find((key) => key.id === ingestKeyId)),
  );

const expectKeyGone = (projectId: string, ingestKeyId: string) =>
  Effect.gen(function* () {
    const ids = yield* listedIds(projectId).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (ids) => !ids.includes(ingestKeyId),
        times: 10,
      }),
    );
    expect(ids).not.toContain(ingestKeyId);
  });

const inProject = (props: InputProps<Omit<Braintrust.IngestKeyProps, "projectId">>) =>
  Effect.gen(function* () {
    const project = yield* Braintrust.Project("Project", {});
    return yield* Braintrust.IngestKey("IngestKey", { projectId: project.projectId, ...props });
  });

test.provider(
  "create an ingest key, look it up, and revoke it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const key = yield* stack.deploy(inProject({}));
      expect(key.previewName).toMatch(/^bt-ik-/);
      yield* eventually(listedKey(key.projectId, key.ingestKeyId), (listed) => {
        expect(listed?.name).toBe(key.name);
        expect(listed?.project_id).toBe(key.projectId);
        expect(listed?.org_id).toBe(key.orgId);
        expect(listed?.preview_name).toBe(key.previewName);
      });
      // The URL carries the key, so it is only ever an opaque Redacted.
      expect(Redacted.isRedacted(key.url)).toBe(true);
      const url = key.url ? Redacted.value(key.url) : "";
      // Booleans, so a failure never prints the key the url carries.
      expect(url.startsWith("https://")).toBe(true);
      yield* expectFound(
        Braintrust.IngestKey.lookup({ projectId: key.projectId, ingestKeyId: key.ingestKeyId }),
        key,
      );

      const plan = yield* stack.plan(inProject({}));
      expect(plan.resources.IngestKey.action).toBe("noop");

      // A forced redeploy runs reconcile, which keeps the same key.
      const again = yield* stack.deploy(inProject({}), { force: true });
      expect(again.ingestKeyId).toBe(key.ingestKeyId);
      expect((again.url ? Redacted.value(again.url) : "") === url).toBe(true);

      // Delete it while its project stays: a deleted project hides what was in it.
      yield* stack.deploy(Braintrust.Project("Project", {}));
      yield* expectKeyGone(key.projectId, key.ingestKeyId);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a create whose reply was lost keeps one key under its name",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const lost = yield* stack.deploy(inProject({}));
      // A retried create leaves a second key under the same name.
      const retried = yield* ingestKeysApi.createIngestKey({
        project_id: lost.projectId,
        name: lost.name,
      });
      yield* loseCreateReply(stack, "IngestKey");

      const key = yield* stack.deploy(inProject({}));
      // The oldest key under the name is kept.
      expect(key.ingestKeyId).toBe(lost.ingestKeyId);
      yield* expectKeyGone(key.projectId, retried.id);
      const named = yield* eventually(
        Stream.runCollect(ingestKeysApi.listIngestKeys.items({ project_id: key.projectId })).pipe(
          Effect.map((keys) => keys.filter((k) => k.name === key.name).map((k) => k.id)),
        ),
        (ids) => expect(ids).toEqual([key.ingestKeyId]),
      );
      expect(named).toEqual([key.ingestKeyId]);

      // Delete it while its project stays: a deleted project hides what was in it.
      yield* stack.deploy(Braintrust.Project("Project", {}));
      yield* expectKeyGone(key.projectId, key.ingestKeyId);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "renaming an ingest key or moving it to another project replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both projects stay deployed across the replacements.
      const program = (target: "A" | "B", name: string) =>
        Effect.gen(function* () {
          const a = yield* Braintrust.Project("A", {});
          const b = yield* Braintrust.Project("B", {});
          return yield* Braintrust.IngestKey("Moving", {
            projectId: target === "A" ? a.projectId : b.projectId,
            name,
          });
        });

      const first = yield* stack.deploy(program("A", testName("alchemy-test-bt-ik-a")));
      const renamed = yield* stack.deploy(program("A", testName("alchemy-test-bt-ik-b")));
      expect(renamed.ingestKeyId).not.toBe(first.ingestKeyId);
      expect(renamed.name).toBe(testName("alchemy-test-bt-ik-b"));
      yield* expectKeyGone(first.projectId, first.ingestKeyId);

      const moved = yield* stack.deploy(program("B", testName("alchemy-test-bt-ik-b")));
      expect(moved.ingestKeyId).not.toBe(renamed.ingestKeyId);
      expect(moved.projectId).not.toBe(renamed.projectId);
      yield* eventually(listedKey(moved.projectId, moved.ingestKeyId), (listed) => {
        expect(listed?.name).toBe(testName("alchemy-test-bt-ik-b"));
      });
      yield* expectKeyGone(renamed.projectId, renamed.ingestKeyId);

      // Delete it while its project stays: a deleted project hides what was in it.
      yield* stack.deploy(Effect.all([Braintrust.Project("A", {}), Braintrust.Project("B", {})]));
      yield* expectKeyGone(moved.projectId, moved.ingestKeyId);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an ingest key with an explicit name created elsewhere is refused unless adopted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("alchemy-test-bt-foreign-ik");

      const project = yield* stack.deploy(Braintrust.Project("Project", {}));
      const foreign = yield* ingestKeysApi.createIngestKey({ project_id: project.projectId, name });

      const app = (allow: boolean) => inProject({ name }).pipe(adopt(allow));

      const refused = yield* stack.deploy(app(false)).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(app(true));
      expect(adopted.ingestKeyId).toBe(foreign.id);
      expect(adopted.name).toBe(name);
      expect(adopted.previewName).toBe(foreign.preview_name);

      // Delete it while its project stays: a deleted project hides what was in it.
      yield* stack.deploy(Braintrust.Project("Project", {}));
      yield* expectKeyGone(project.projectId, foreign.id);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
