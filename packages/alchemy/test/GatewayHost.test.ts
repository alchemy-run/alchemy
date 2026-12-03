import { describe, expect, it } from "@alchemy.run/test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { Building, makeHost, ProgramConfig, type SandboxOptions } from "@/Gateway/Host.ts";
import * as Output from "@/Output.ts";
import type { BaseRuntimeContext } from "@/RuntimeContext.ts";

// ---------------------------------------------------------------------------
// Where a value a program binds at deploy goes: onto its host, or onto the
// host's gateway with the host given the value without its secrets.
// ---------------------------------------------------------------------------

const SECRET = Redacted.make("the-credential");

/** A host at deploy, and what was stored on it and on its gateway. */
const deploying = (sandbox?: SandboxOptions) =>
  Effect.gen(function* () {
    const onHost: Record<string, Output.Output> = {};
    const onGateway: Record<string, Output.Output> = {};
    const ctx: BaseRuntimeContext = {
      Type: "Test.Host",
      id: "Sandbox",
      env: onHost,
      get: () => Effect.succeed(undefined),
      set: (key, output) => Effect.sync(() => ((onHost[key] = output), key)),
    };
    const host = yield* makeHost(ctx, sandbox);
    const value = (stored: Record<string, Output.Output>, key: string) =>
      Effect.exit(Output.evaluate(stored[key], {}) as Effect.Effect<unknown>);
    return {
      ctx,
      host,
      /** Install a gateway, as a gateway Layer does. */
      install: Effect.gen(function* () {
        yield* Ref.update(host.state, (was) => ({
          ...was,
          gateway: {
            in: "deploy" as const,
            self: { Type: "Test.Gateway", LogicalId: "SandboxGateway" },
            set: (key: string, output: Output.Output) =>
              Effect.sync(() => void (onGateway[key] = output)),
          },
        }));
        for (const key of (yield* Ref.get(host.state)).bound.keys()) yield* host.place(key);
      }),
      host_: (key: string) => value(onHost, key),
      gateway: (key: string) => value(onGateway, key),
      held: () => Object.keys(onGateway),
    };
  });

/** Bind as the binding `id` does while it is built. */
const as = (id: string, options?: { readonly onHost?: boolean; readonly trusted?: boolean }) =>
  Effect.provideService(Building, {
    id,
    onHost: options?.onHost === true,
    trusted: options?.trusted === true,
  });

const refusal = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (Cause.squash(exit.cause) as { _tag?: string; message?: string }) : {};

describe("where a host's bound values go", { tags: ["unit"] }, () => {
  it.effect("a host that is no sandbox keeps a secret", () =>
    Effect.gen(function* () {
      const { ctx, host_ } = yield* deploying();
      yield* ctx.set("TOKEN", Output.literal(SECRET)).pipe(as("GitHub.ListIssues"));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(SECRET));
    }),
  );

  it.effect("a sandbox with no gateway refuses a binding's secret, however it is bound", () =>
    Effect.gen(function* () {
      const { ctx, host, host_ } = yield* deploying({});
      yield* ctx.set("TOKEN", Output.literal(SECRET)).pipe(as("GitHub.ListIssues"));
      yield* ctx.set("PLAIN", Output.literal("a-name")).pipe(as("GitHub.ListIssues"));
      // Bound while a Layer is built, outside any binding's call.
      yield* ctx.set("EARLY", Output.literal(SECRET));
      const refused = refusal(yield* host_("TOKEN"));
      expect(refused._tag).toBe("SecretInSandbox");
      expect(refused.message).toContain("GitHub.ListIssues would put a credential (TOKEN)");
      expect(refusal(yield* host_("EARLY"))._tag).toBe("SecretInSandbox");
      expect(yield* host_("PLAIN")).toEqual(Exit.succeed("a-name"));

      // Opted in, however late: the check runs when the value resolves.
      yield* Ref.update(host.state, (was) => ({ ...was, unprotected: true }));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(SECRET));
    }),
  );

  it.effect("a sandbox keeps a mount's values and its program's own Config", () =>
    Effect.gen(function* () {
      const { ctx, host_ } = yield* deploying({});
      yield* ctx
        .set("MOUNT", Output.literal(SECRET))
        .pipe(as("E2B.MountVolume", { trusted: true }));
      yield* ctx
        .set("API_KEY", Output.literal(SECRET))
        .pipe(Effect.provideService(ProgramConfig, true));
      expect(yield* host_("MOUNT")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("API_KEY")).toEqual(Exit.succeed(SECRET));
    }),
  );

  it.effect("under a gateway, the gateway gets a value and the sandbox gets no secret", () =>
    Effect.gen(function* () {
      const { ctx, install, host_, gateway } = yield* deploying({});
      yield* install;
      yield* ctx.set("TOKEN", Output.literal(SECRET)).pipe(as("GitHub.ListIssues"));
      yield* ctx.set("REPO", Output.literal("acme/app")).pipe(as("GitHub.ListIssues"));
      expect(yield* gateway("TOKEN")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(""));
      expect(yield* gateway("REPO")).toEqual(Exit.succeed("acme/app"));
      expect(yield* host_("REPO")).toEqual(Exit.succeed("acme/app"));
    }),
  );

  it.effect("a value bound before the gateway was installed moves to it", () =>
    Effect.gen(function* () {
      const { ctx, install, host_, gateway } = yield* deploying({});
      yield* ctx.set("TOKEN", Output.literal(SECRET)).pipe(as("GitHub.ListIssues"));
      yield* install;
      expect(yield* gateway("TOKEN")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(""));
    }),
  );

  it.effect("under a gateway, the program's own Config goes to both", () =>
    Effect.gen(function* () {
      const { ctx, install, host_, gateway } = yield* deploying({});
      yield* install;
      yield* ctx
        .set("API_KEY", Output.literal(SECRET))
        .pipe(Effect.provideService(ProgramConfig, true));
      // What a binding reads from Config is the binding's, not the program's.
      yield* ctx
        .set("TOKEN", Output.literal(SECRET))
        .pipe(Effect.provideService(ProgramConfig, true), as("GitHub.ListIssues"));
      expect(yield* gateway("API_KEY")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("API_KEY")).toEqual(Exit.succeed(SECRET));
      expect(yield* gateway("TOKEN")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(""));
    }),
  );

  it.effect("a binding built on the host keeps what it binds there", () =>
    Effect.gen(function* () {
      const { ctx, install, host_, held } = yield* deploying({});
      yield* install;
      yield* ctx.set("KEY", Output.literal(SECRET)).pipe(as("E2B.CreateSandbox", { onHost: true }));
      expect(yield* host_("KEY")).toEqual(Exit.succeed(SECRET));
      expect(held()).toEqual([]);
    }),
  );

  it.effect("a scope set later gives back what a binding outside it bound", () =>
    Effect.gen(function* () {
      const { ctx, host, install, host_ } = yield* deploying({});
      yield* ctx.set("KEY", Output.literal(SECRET)).pipe(as("E2B.CreateSandbox"));
      yield* ctx.set("TOKEN", Output.literal(SECRET)).pipe(as("GitHub.PushRepository"));
      yield* install;
      expect(yield* host_("KEY")).toEqual(Exit.succeed(""));
      // As `Gateway.only(GitHub.PushRepository)` does.
      yield* Ref.update(host.state, (was) => ({
        ...was,
        scope: new Set(["GitHub.PushRepository"]),
      }));
      yield* host.place("KEY");
      expect(yield* host_("KEY")).toEqual(Exit.succeed(SECRET));
      expect(yield* host_("TOKEN")).toEqual(Exit.succeed(""));
    }),
  );
});
