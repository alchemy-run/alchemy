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

/** A `Daytona.Sandbox` row as the provider for Daytona's v0 API wrote it. */
const v0SandboxRow = (fqn: string): State.ResourceState => ({
  kind: "resource",
  status: "created",
  resourceType: "Daytona.Sandbox",
  namespace: undefined,
  fqn,
  logicalId: fqn,
  instanceId: "0123456789abcdef0123456789abcdef",
  providerVersion: 0,
  downstream: [],
  bindings: [],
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

const withState = <A, E>(
  stack: StackRef,
  f: (state: State.StateService, at: { stack: string; stage: string }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    return yield* f(state, { stack: stack.name, stage: stack.stage });
  }).pipe(Effect.provide(stack.state));

// The v0 provider used the same type ids. A row it wrote must never be read as
// this provider's: deploy and destroy both refuse it before any API call, and
// the row stays in state for the version that wrote it.
test.provider(
  "a Daytona.Sandbox row written by the v0 provider is refused, not misread",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* withState(stack, (state, at) =>
        state.set({ ...at, fqn: "Box", value: v0SandboxRow("Box") }),
      );

      const deployed = yield* stack.deploy(Daytona.Sandbox("Box", {})).pipe(Effect.flip);
      expect(String(deployed)).toContain("Daytona.V0StateFound");
      expect(String(deployed)).toContain("Daytona.Sandbox");

      const destroyed = yield* stack.destroy().pipe(Effect.flip);
      expect(String(destroyed)).toContain("Daytona.V0StateFound");

      const kept = yield* withState(stack, (state, at) => state.get({ ...at, fqn: "Box" }));
      expect((kept as { attr?: { sandboxId?: string } } | undefined)?.attr?.sandboxId).toBe(
        "3f2a1c5e-8b7d-4e6f-9a0b-1c2d3e4f5a6b",
      );

      yield* withState(stack, (state, at) => state.delete({ ...at, fqn: "Box" }));
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 60_000 },
);
