/**
 * What sandbox gateway Layers decide about a host (see `Gateway.ts`).
 *
 * A gateway Layer is provided to a host's binding Layers, but the bindings
 * are called, and bind their values, in the host's program, outside that
 * Layer. So the Layer writes what it decides to the host's {@link Host},
 * which `Platform` provides to the whole program beside its
 * `RuntimeContext`. The host's `set` reads it to decide where a bound value
 * goes, and `Binding.Service` reads it to decide where a binding is built.
 */
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Output from "../Output.ts";
import type { BaseRuntimeContext } from "../RuntimeContext.ts";

/** A gateway a host Layer deployed. */
export interface Deployed {
  /** The gateway resource, as the host bindings attach to. */
  readonly self: { readonly Type: string; readonly LogicalId: string };
  readonly url: Output.Output<string, never>;
  readonly token: Output.Output<Redacted.Redacted<string>, never>;
  /** Store a bound value in the gateway's environment. */
  readonly set: (key: string, output: Output.Output) => Effect.Effect<void>;
}

/**
 * A host's gateway, as installed where the program's Construction is
 * running: at deploy, inside the gateway, or inside the sandbox.
 */
export type Installed =
  | {
      /** At deploy: bindings attach to the gateway, and their values are stored on it. */
      readonly in: "deploy";
      readonly self: Deployed["self"];
      readonly set: Deployed["set"];
    }
  | {
      /** Inside the gateway: bindings are built for real, and their clients kept. */
      readonly in: "gateway";
      /**
       * The gateway's identity, as at deploy: bindings name what they
       * created after their host, and read it back under that name.
       */
      readonly self: Deployed["self"];
      /** Keep a binding's client for the sandbox to call. */
      readonly keep: (key: string, client: unknown) => Effect.Effect<void>;
    }
  | {
      /** Inside the sandbox: bindings are not built; calls go to the gateway. */
      readonly in: "sandbox";
      /** Call `path` on the client the gateway holds under `key`. */
      readonly call: (
        key: string,
        path: ReadonlyArray<string>,
        args: ReadonlyArray<unknown> | undefined,
      ) => Effect.Effect<unknown, unknown>;
    };

/** A value the program bound, and what bound it. */
interface Bound {
  readonly output: Output.Output;
  /** The binding that bound it, if one was being built. */
  readonly by: string | undefined;
  /** Whether it stays on the host whatever the host's gateway. */
  readonly onHost: boolean;
  /** The program's own `Config`: its host keeps it, and its gateway reads it too. */
  readonly config: boolean;
  /** Not checked for secrets: a mount, which configures the sandbox itself. */
  readonly trusted: boolean;
}

/** What gateway Layers have decided about a host. */
export interface HostState {
  /** The host's gateway, once a gateway Layer installed it. */
  readonly gateway: Installed | undefined;
  /** Set by `Gateway.Unprotected`: bindings may keep their secrets on this host. */
  readonly unprotected: boolean;
  /** Set by `Gateway.only`: the bindings (by id) that run in the gateway. */
  readonly scope: ReadonlySet<string> | undefined;
  /**
   * Bindings that are built in the sandbox after all, by id: the Layer
   * returned is provided around each of their calls. Set by a Layer that
   * lets the sandbox send a request itself with something the gateway
   * hands it (a signature), such as `AWS.SandboxSigner`.
   */
  readonly direct: ((id: string) => Layer.Layer<any> | undefined) | undefined;
  /** Every value the program bound at deploy, by key. */
  readonly bound: ReadonlyMap<string, Bound>;
}

/** What a platform says about the sandboxes it runs. */
export interface SandboxOptions {
  /**
   * The platform's network policy can add a header to requests leaving the
   * sandbox. Its gateway is then bound onto it (`{ gateway: { url, token } }`):
   * the platform allows the gateway's host and sets the token at the
   * boundary, so the token never enters the sandbox.
   */
  readonly egress?: boolean;
}

/** A host's gateway state. `Platform` provides one to each host's program. */
export class Host extends Context.Service<
  Host,
  {
    readonly state: Ref.Ref<HostState>;
    /**
     * Set when the host's platform runs code that is not trusted (an agent's
     * sandbox). A binding may not put a secret in such a host: its deploy
     * fails unless the host has a gateway, or opts in with
     * `Gateway.Unprotected`.
     */
    readonly sandbox: SandboxOptions | undefined;
    /**
     * Store the value bound under `key` where the state now says it goes. A
     * Layer that changes the state calls it for what was bound before it
     * was built, so the order Layers are built in never decides where a
     * secret ends up.
     */
    readonly place: (key: string) => Effect.Effect<string>;
  }
>()("Alchemy.Gateway.Host") {}

/**
 * The binding whose Construction is running. `onHost` keeps what it binds on
 * the host itself (a mount, or a binding `Gateway.only` leaves out);
 * `trusted` leaves it unchecked for secrets.
 */
export class Building extends Context.Service<
  Building,
  { readonly id: string; readonly onHost: boolean; readonly trusted: boolean }
>()("Alchemy.Gateway.Building") {}

/** Set around a value that is the program's own `Config`. */
export const ProgramConfig: Context.Reference<boolean> = Context.Reference(
  "Alchemy.Gateway.ProgramConfig",
  { defaultValue: () => false },
);

/** The gateway the Construction that is running binds to, if its host has one. */
export const installed: Effect.Effect<Installed | undefined> = Effect.gen(function* () {
  const host = yield* Effect.serviceOption(Host);
  if (Option.isNone(host)) return undefined;
  const building = yield* Effect.serviceOption(Building);
  if (Option.isSome(building) && building.value.onHost) return undefined;
  return (yield* Ref.get(host.value.state)).gateway;
});

/**
 * How the gateway's own host mints OIDC tokens (a Fly Machine), set by its
 * entry. The program the gateway runs is the sandbox's, whose host may mint
 * none, so its runtime context takes this one: bindings built in the
 * gateway sign in as the gateway.
 */
export const Identity: Context.Reference<BaseRuntimeContext["oidcToken"]> = Context.Reference(
  "Alchemy.Gateway.Identity",
  { defaultValue: (): BaseRuntimeContext["oidcToken"] => undefined },
);

/** A secret a binding tried to put in a sandbox that has no gateway. */
export class SecretInSandbox extends Data.TaggedError("SecretInSandbox")<{
  readonly message: string;
}> {}

// Platforms differ on an absent value, so a withheld secret is empty.
const withoutSecrets = (output: Output.Output) =>
  output.pipe(Output.map((value) => (Redacted.isRedacted(value) ? "" : value)));

/**
 * The gateway state of the host `ctx` is the context of. At deploy it takes
 * over the context's `set`: under a gateway a value goes to the gateway, and
 * the host gets it without its secrets; without one, a sandbox refuses a
 * secret.
 */
export const makeHost = (
  ctx: BaseRuntimeContext,
  sandbox?: SandboxOptions,
): Effect.Effect<Host["Service"]> =>
  Effect.gen(function* () {
    const state = yield* Ref.make<HostState>({
      gateway: undefined,
      unprotected: false,
      scope: undefined,
      direct: undefined,
      bound: new Map(),
    });
    const set = ctx.set.bind(ctx);

    /**
     * Checked when the value resolves, after every Layer is built, so a
     * gateway or `Gateway.Unprotected` provided later still counts.
     */
    const refuseSecret = (key: string, by: string | undefined) =>
      Output.mapEffect((value: unknown) =>
        state.pipe(
          Ref.get,
          Effect.flatMap((now) =>
            !Redacted.isRedacted(value) || now.gateway !== undefined || now.unprotected
              ? Effect.succeed(value)
              : Effect.die(
                  new SecretInSandbox({
                    message:
                      `${by ?? "A binding"} would put a credential (${key}) in the sandbox ${ctx.id}, where the code it runs can read it. ` +
                      "Provide a gateway Layer to the sandbox's binding Layers (Cloudflare.Workers.SandboxGateway, AWS.Lambda.SandboxGateway, …), " +
                      "or Gateway.Unprotected if the sandbox only runs your own code.",
                  }),
                ),
          ),
        ),
      );

    const place = Effect.fnUntraced(function* (key: string) {
      const { gateway, scope, bound } = yield* Ref.get(state);
      const value = bound.get(key);
      if (value === undefined) return key;
      const { output, by } = value;
      const inScope = scope === undefined || by === undefined || scope.has(by);
      if (gateway?.in === "deploy" && !value.onHost && inScope) {
        yield* gateway.set(key, output);
        // The sandbox reads plain values where the gateway does. A secret
        // reaches it only as the program's own `Config`.
        return yield* set(key, value.config ? output : withoutSecrets(output));
      }
      const checked = sandbox !== undefined && !value.config && !value.trusted;
      return yield* set(key, checked ? output.pipe(refuseSecret(key, by)) : output);
    });

    // A deployed host only reads what was bound.
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      ctx.set = Effect.fnUntraced(function* (key: string, output: Output.Output) {
        const building = Option.getOrUndefined(yield* Effect.serviceOption(Building));
        const config = yield* ProgramConfig;
        yield* Ref.update(state, (was) => ({
          ...was,
          bound: new Map(was.bound).set(key, {
            output,
            by: building?.id,
            onHost: building?.onHost === true,
            // What a binding reads from `Config` is the binding's.
            config: config && building === undefined,
            trusted: config || building?.trusted === true,
          }),
        }));
        return yield* place(key);
      });
    }
    return { state, sandbox, place };
  });
