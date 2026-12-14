import {
  type BaseRuntimeContext,
  RuntimeContext,
  sanitizeKey,
  unpackEnvValue,
  unwrapRedactedMarker,
} from "alchemy/RuntimeContext";
import type { GenericActionCtx } from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  Auth,
  MutationRunner,
  QueryRunner,
  Runner,
  Scheduler,
  type ServicesOf,
} from "../Function.ts";

/**
 * `Config` over the deployment's environment variables. Effect's default
 * provider reads `import.meta`, which Convex's runtime lacks, and lists
 * `process.env`, which Convex only answers by name. So each name is read
 * on its own: `Config.String("API_URL")` reads `process.env.API_URL`, with
 * a value `Convex.Functions` bound from a constructor's `Config` unwrapped.
 */
export const deploymentVariables = ConfigProvider.make((path) => {
  const value = process.env[sanitizeKey(path.map(String).join("_"))];
  // A secret Alchemy set is marker-packed; Config reads the plain value.
  return Effect.succeed(
    value === undefined || value === ""
      ? undefined
      : ConfigProvider.makeValue(unwrapRedactedMarker(value)),
  );
});

/**
 * What Alchemy bindings read at runtime: the variables `Convex.Functions`
 * set on the deployment when it ran the constructors at deploy.
 */
export const runtimeContext: BaseRuntimeContext = {
  Type: "Convex.Functions",
  id: "Convex.Functions",
  env: {},
  get: <T>(key: string) =>
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the raw value: Config would unwrap what unpackEnvValue decodes
    Effect.sync(() => unpackEnvValue<T>(process.env[key])),
  // `yield* output` sets, then gets. The value was set at deploy, so setting
  // here only names the key.
  set: (key) => Effect.succeed(key),
};

/** HTTP actions and ordinary actions run with the same Convex services. */
export const actionServices = (ctx: GenericActionCtx<any>): Context.Context<ServicesOf<"action">> =>
  Context.make(Auth, ctx.auth).pipe(
    Context.add(Scheduler, ctx.scheduler),
    Context.add(Runner, {
      runQuery: (reference, args) => ctx.runQuery(reference, args),
      runMutation: (reference, args) => ctx.runMutation(reference, args),
      runAction: (reference, args) => ctx.runAction(reference, args),
    }),
    Context.add(RuntimeContext, runtimeContext),
    Context.add(QueryRunner, (reference, ...args) => ctx.runQuery(reference, ...args)),
    Context.add(MutationRunner, (reference, ...args) => ctx.runMutation(reference, ...args)),
  );
