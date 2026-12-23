import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "provider:anthropic:workspace", "live"];

// A workspace can be archived but never deleted, and an archived one stays
// in the organization for good. So this suite owns one standing workspace
// that every run adopts and retains, instead of archiving a new one per
// run. It is this suite's alone: the tests change its tags and settings.
const STANDING = "alchemy-test-workspace";

const Standing = (props: Omit<Anthropic.WorkspaceProps, "name"> = {}) =>
  Anthropic.Workspace("Standing", { name: STANDING, ...props }).pipe(
    adopt(true),
    RemovalPolicy.retain(),
  );

const getWorkspace = (workspaceId: string) =>
  organizations.getWorkspace({ workspace_id: workspaceId }).pipe(Anthropic.asAdmin);

/** A read just after a write can still show the old workspace: wait for the new one. */
const settledWorkspace = (
  workspaceId: string,
  settled: (workspace: organizations.Workspace) => boolean,
) =>
  getWorkspace(workspaceId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: settled, times: 20 }),
  );

const standingWorkspaces = organizations.listWorkspaces.items({ include_default: false }).pipe(
  Stream.filter((workspace) => workspace.name === STANDING && workspace.archived_at === null),
  Stream.runCollect,
  Effect.map((all) => Array.from(all)),
  Anthropic.asAdmin,
);

test.provider(
  "create or adopt, retag, recolour and restrict a workspace, and keep it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* standingWorkspaces;

      const workspace = yield* stack.deploy(Standing({ tags: { team: "agents", tier: "test" } }));
      expect(workspace.workspaceId).toMatch(/^wrkspc_/);
      expect(workspace.name).toBe(STANDING);
      expect(workspace.tags).toEqual({ team: "agents", tier: "test" });
      // A run after the first adopts the standing workspace.
      if (before.length > 0) expect(workspace.workspaceId).toBe(before[0].id);
      const created = yield* settledWorkspace(
        workspace.workspaceId,
        (observed) => observed.tags.team === "agents",
      );
      expect(created.tags["alchemy::id"]).toBe("Standing");
      expect(created.tags.team).toBe("agents");

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(Standing({ tags: { team: "agents", tier: "test" } }));
      expect(plan.resources.Standing?.action).toBe("noop");

      // Tags, colour and inference geos update the same workspace in place.
      const updated = yield* stack.deploy(
        Standing({
          displayColor: "#0F9D58",
          tags: { team: "platform" },
          dataResidency: { defaultInferenceGeo: "us", allowedInferenceGeos: ["us"] },
        }),
      );
      expect(updated.workspaceId).toBe(workspace.workspaceId);
      expect(updated.displayColor.toUpperCase()).toBe("#0F9D58");
      expect(updated.defaultInferenceGeo).toBe("us");
      expect(updated.tags).toEqual({ team: "platform" });
      const observed = yield* settledWorkspace(
        workspace.workspaceId,
        (current) =>
          current.tags.team === "platform" &&
          current.data_residency.allowed_inference_geos !== "unrestricted",
      );
      expect(observed.tags.tier).toBeUndefined();
      expect(observed.tags["alchemy::id"]).toBe("Standing");
      expect(observed.data_residency.allowed_inference_geos).toEqual(["us"]);

      // Back to the defaults, so the next run starts from the same place.
      const reset = yield* stack.deploy(
        Standing({
          dataResidency: { defaultInferenceGeo: "global", allowedInferenceGeos: "unrestricted" },
        }),
      );
      expect(reset.defaultInferenceGeo).toBe("global");
      expect(reset.tags).toEqual({});

      // Retained: destroying the stack leaves the workspace active.
      yield* stack.destroy();
      const after = yield* getWorkspace(workspace.workspaceId);
      expect(after.archived_at).toBeNull();
      expect((yield* standingWorkspaces).length).toBe(1);
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:workspace-suite" },
);

test.provider(
  "looks a workspace up by name and by id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const found = yield* stack.deploy(
        Effect.gen(function* () {
          const standing = yield* Standing();
          const byName = Anthropic.Workspace.lookup({ name: STANDING });
          const byId = Anthropic.Workspace.lookup({ workspaceId: standing.workspaceId });
          return { id: standing.workspaceId, byName: byName.workspaceId, byIdName: byId.name };
        }),
      );
      expect(found.byName).toBe(found.id);
      expect(found.byIdName).toBe(STANDING);
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:workspace-suite" },
);

// Archiving cannot be undone and the archived workspace stays listed in the
// organization, so this runs only when asked: each run leaves one behind.
test.provider.skipIf(!process.env.ANTHROPIC_TEST_WORKSPACE_ARCHIVE)(
  "archives a workspace it created when the stack is destroyed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const workspace = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Anthropic.Workspace("Archived", {});
        }),
      );
      expect((yield* getWorkspace(workspace.workspaceId)).archived_at).toBeNull();
      yield* stack.destroy();
      expect((yield* getWorkspace(workspace.workspaceId)).archived_at).not.toBeNull();
    }),
  { tags, timeout: 120_000 },
);
