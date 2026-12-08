import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

const { test } = Test.make({ providers: Daytona.providers() });

interface StackRef {
  readonly name: string;
  readonly stage: string;
  readonly state: Layer.Layer<State.State>;
}

const base = (fqn: string, resourceType: string) => ({
  kind: "resource" as const,
  resourceType,
  namespace: undefined,
  fqn,
  logicalId: fqn,
  instanceId: "0123456789abcdef0123456789abcdef",
  providerVersion: 0,
  downstream: [],
  bindings: [],
});

/** A `Daytona.Sandbox` row the provider for Daytona's v0 API wrote, with attributes. */
const v0Sandbox = (fqn: string): State.ResourceState => ({
  ...base(fqn, "Daytona.Sandbox"),
  status: "created",
  props: { snapshot: "daytona-small" },
  attr: {
    sandboxId: "3f2a1c5e-8b7d-4e6f-9a0b-1c2d3e4f5a6b",
    name: "v0-box",
    organizationId: "6c1b9f0e-2d3a-4b5c-8d7e-9f0a1b2c3d4e",
    snapshot: "daytona-small",
    state: "started",
    target: "us",
    cpu: 1,
    memory: 1,
    disk: 3,
    gpu: 0,
    labels: {},
    public: false,
    toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox",
  },
});

/** A v0 `Daytona.Snapshot` row whose create was interrupted: props, no attributes. */
const v0InterruptedSnapshot = (fqn: string): State.ResourceState => ({
  ...base(fqn, "Daytona.Snapshot"),
  status: "creating",
  props: { image: "node:22-bookworm", cpu: 1, memory: 1, disk: 3 },
});

const withState = <A, E>(
  stack: StackRef,
  f: (state: State.StateService, at: { stack: string; stage: string }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    return yield* f(state, { stack: stack.name, stage: stack.stage });
  }).pipe(Effect.provide(stack.state));

// The v0 provider's rows keep its type ids (`Daytona.Sandbox`), which no current
// resource uses (`Daytona.Sandboxes.Sandbox`). Whether or not a row has
// attributes, and whether or not the program declares the same logical id,
// deploy and destroy refuse it before any API call and leave it in the state
// for the version that wrote it.
test.provider(
  "state the v0 provider wrote is refused, with or without attributes, and left in place",
  (stack) =>
    Effect.gen(function* () {
      // A run that crashed midway leaves its v0 rows, which destroy refuses.
      yield* withState(stack, (state, at) =>
        Effect.all([state.delete({ ...at, fqn: "Box" }), state.delete({ ...at, fqn: "Snap" })]),
      );
      yield* stack.destroy();
      yield* withState(stack, (state, at) =>
        Effect.all([
          state.set({ ...at, fqn: "Box", value: v0Sandbox("Box") }),
          state.set({ ...at, fqn: "Snap", value: v0InterruptedSnapshot("Snap") }),
        ]),
      );

      const emptied = yield* stack.deploy(Effect.void).pipe(Effect.flip);
      expect(String(emptied)).toContain("Daytona.V0StateFound");

      // Declared again at the same logical id: the engine won't hand the v0 row
      // to the current provider, nor write over it.
      const redeclared = yield* stack.deploy(Daytona.Sandbox("Box", {})).pipe(Effect.flip);
      expect(String(redeclared)).toContain("StateRowTypeMismatch");
      expect(String(redeclared)).toContain("Daytona.Sandbox there");

      const destroyed = yield* stack.destroy().pipe(Effect.flip);
      expect(String(destroyed)).toContain("Daytona.V0StateFound");

      const kept = yield* withState(stack, (state, at) =>
        Effect.all([state.get({ ...at, fqn: "Box" }), state.get({ ...at, fqn: "Snap" })]),
      );
      const rows = kept as ReadonlyArray<State.ResourceState | undefined>;
      expect(rows.map((row) => row?.resourceType)).toEqual(["Daytona.Sandbox", "Daytona.Snapshot"]);
      expect(rows[0]?.attr).toMatchObject({ sandboxId: "3f2a1c5e-8b7d-4e6f-9a0b-1c2d3e4f5a6b" });
      expect(rows[1]?.status).toBe("creating");

      yield* withState(stack, (state, at) =>
        Effect.all([state.delete({ ...at, fqn: "Box" }), state.delete({ ...at, fqn: "Snap" })]),
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 60_000 },
);
