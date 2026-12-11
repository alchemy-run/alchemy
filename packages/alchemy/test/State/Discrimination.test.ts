import { describe, expect, it } from "@alchemy.run/test";
import {
  isActionState,
  isResourceState,
  type ActionState,
  type PersistedState,
  type ResourceState,
} from "@/State";

const running = {
  kind: "action",
  status: "running",
  fqn: "Sync",
  logicalId: "Sync",
  namespace: undefined,
  actionType: "Sync",
  downstream: [],
  inputHash: "hash",
  input: {},
} satisfies ActionState;
const ran = { ...running, status: "ran", output: "done" } satisfies ActionState;

const created = {
  status: "created",
  fqn: "Bucket",
  logicalId: "Bucket",
  namespace: undefined,
  resourceType: "Bucket",
  instanceId: "bucket-instance",
  providerVersion: 1,
  downstream: [],
  bindings: [],
  props: {},
  attr: {},
} satisfies ResourceState;

const resources = [
  { ...created, status: "creating" },
  created,
  { ...created, status: "updating", old: created },
  { ...created, status: "updated" },
  { ...created, status: "deleting" },
  { ...created, status: "replacing", old: created, deleteFirst: false },
  { ...created, status: "replaced", old: created, deleteFirst: false },
] satisfies ResourceState[];

describe("persisted state discrimination", { tags: ["unit", "local"] }, () => {
  for (const action of [running, ran]) {
    it(`recognizes a ${action.status} action only as an action`, () => {
      expect(isActionState(action)).toBe(true);
      expect(isResourceState(action)).toBe(false);
    });
  }

  for (const resource of resources) {
    it(`recognizes explicit and legacy ${resource.status} resources only as resources`, () => {
      for (const state of [resource, { ...resource, kind: "resource" } satisfies ResourceState]) {
        expect(isActionState(state)).toBe(false);
        expect(isResourceState(state)).toBe(true);
      }
    });
  }

  it("does not classify an absent row", () => {
    expect(isActionState(undefined)).toBe(false);
    expect(isResourceState(undefined)).toBe(false);
  });

  it("narrows both sides of the public predicates, including absent rows", () => {
    const rows: (PersistedState | undefined)[] = [ran, created, undefined];
    expect(rows.filter(isActionState).map((row) => row.actionType)).toEqual(["Sync"]);
    expect(rows.filter(isResourceState).map((row) => row.resourceType)).toEqual(["Bucket"]);
    expect(rows.filter((row) => !isActionState(row)).map((row) => row?.resourceType)).toEqual([
      "Bucket",
      undefined,
    ]);
    expect(rows.filter((row) => !isResourceState(row)).map((row) => row?.actionType)).toEqual([
      "Sync",
      undefined,
    ]);
  });
});
