import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Action } from "alchemy/Action";
import * as State from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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

/** A v0 `Daytona.Volume` checkpoint whose props couldn't be persisted resolved. */
const v0IncompleteVolume = (fqn: string): State.ResourceState => ({
  ...base(fqn, "Daytona.Volume"),
  status: "creating",
  props: {},
  propsIncomplete: true,
});

const FQNS = ["Box", "Snap", "Vol"] as const;

const withState = <A, E>(
  stack: StackRef,
  f: (state: State.StateService, at: { stack: string; stage: string }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    return yield* f(state, { stack: stack.name, stage: stack.stage });
  }).pipe(Effect.provide(stack.state));

// The v0 provider's rows keep its type ids (`Daytona.Sandbox`), which no current
// resource uses (`Daytona.Sandboxes.Sandbox`) and no provider is registered for.
// While the state holds one, every deploy and destroy fails at plan, before any
// provider, Action or orphan delete runs, and the rows stay exactly as they
// were: a row no resource declares fails with `MissingProviderError`, and one
// at a declared resource's ID with `ResourceTypeChangedError`.
test.provider(
  "state the v0 provider wrote stops every deploy and destroy and is left untouched",
  (stack) =>
    Effect.gen(function* () {
      // A run that crashed midway leaves its v0 rows, which every plan refuses.
      yield* withState(stack, (state, at) =>
        Effect.all(FQNS.map((fqn) => state.delete({ ...at, fqn }))),
      );
      yield* stack.destroy();
      yield* withState(stack, (state, at) =>
        Effect.all([
          state.set({ ...at, fqn: "Box", value: v0Sandbox("Box") }),
          state.set({ ...at, fqn: "Snap", value: v0InterruptedSnapshot("Snap") }),
          state.set({ ...at, fqn: "Vol", value: v0IncompleteVolume("Vol") }),
        ]),
      );
      const persisted = withState(stack, (state, at) =>
        Effect.all(FQNS.map((fqn) => state.get({ ...at, fqn }))).pipe(
          Effect.map((rows) => JSON.stringify(rows)),
        ),
      );
      const before = yield* persisted;

      const refused = Effect.fn(function* (
        exit: Exit.Exit<unknown, unknown>,
        tag: "MissingProviderError" | "ResourceTypeChangedError",
      ) {
        expect(Exit.isFailure(exit)).toBe(true);
        const cause = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
        expect(cause).toContain(tag);
        // The plan dies on the first v0 row it meets, of whichever type.
        expect(cause).toMatch(/Daytona\.(Sandbox|Snapshot|Volume)/);
        expect(yield* persisted).toBe(before);
      });
      // (d) only orphans: one with attributes, one without, one with incomplete props
      yield* refused(yield* stack.deploy(Effect.void).pipe(Effect.exit), "MissingProviderError");
      // (a) a current resource at a v0 row's id
      yield* refused(
        yield* stack.deploy(Daytona.Sandbox("Box", {})).pipe(Effect.exit),
        "ResourceTypeChangedError",
      );
      // (b) a current resource depending on a declared name whose row is v0's
      yield* refused(
        yield* stack
          .deploy(
            Effect.gen(function* () {
              const box = yield* Daytona.Sandbox("Box", {});
              return yield* Daytona.Sandbox("Next", { labels: { after: box.sandboxId } });
            }),
          )
          .pipe(Effect.exit),
        "ResourceTypeChangedError",
      );
      // (c) an Action at a v0 row's id
      yield* refused(
        yield* stack
          .deploy(Action("Box", (_: {}) => Effect.die("the Action ran"))({}))
          .pipe(Effect.exit),
        "MissingProviderError",
      );
      // (e) destroy
      yield* refused(yield* stack.destroy().pipe(Effect.exit), "MissingProviderError");

      yield* withState(stack, (state, at) =>
        Effect.all(FQNS.map((fqn) => state.delete({ ...at, fqn }))),
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 60_000 },
);
