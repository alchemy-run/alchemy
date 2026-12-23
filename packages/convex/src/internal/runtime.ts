import {
  type BaseRuntimeContext,
  readEnvValue,
  RuntimeContext,
  sanitizeKey,
  unwrapRedactedMarker,
} from "alchemy/RuntimeContext";
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  ActionCtx,
  Auth,
  MutationRunner,
  QueryRunner,
  Runner,
  Scheduler,
  type ServicesOf,
} from "../Function.ts";

/**
 * The deployment's environment variables, raw. Effect's default provider
 * reads `import.meta`, which Convex's runtime lacks, and lists
 * `process.env`, which Convex only answers by name. So each name is read on
 * its own.
 */
const deploymentEnvironment = ConfigProvider.make((path) => {
  // oxlint-disable-next-line node/no-process-env -- the ConfigProvider over Convex's environment, which can only be read by name
  const value = process.env[path.map(String).join("_")];
  return Effect.succeed(
    value === undefined || value === "" ? undefined : ConfigProvider.makeValue(value),
  );
});

/**
 * `Config` over the deployment's environment variables:
 * `Config.String("API_URL")` reads `API_URL`, with a value
 * `Convex.Server` bound from a constructor's `Config` unwrapped.
 */
export const deploymentVariables = ConfigProvider.make((path) =>
  deploymentEnvironment
    .load([sanitizeKey(path.map(String).join("_"))])
    .pipe(
      Effect.map((node) =>
        node?.value === undefined
          ? node
          : ConfigProvider.makeValue(unwrapRedactedMarker(node.value)),
      ),
    ),
);

/**
 * What Alchemy bindings read at runtime: the variables `Convex.Server`
 * set on the deployment when it ran the constructors at deploy.
 */
export const runtimeContext: BaseRuntimeContext = {
  Type: "Convex.Server",
  id: "Convex.Server",
  env: {},
  get: <T>(key: string) => readEnvValue<T>(key, deploymentEnvironment),
  // `yield* output` sets, then gets. The value was set at deploy, so setting
  // here only names the key.
  set: (key) => Effect.succeed(key),
};

/** HTTP actions and ordinary actions run with the same Convex services. */
export const actionServices = (
  ctx: GenericActionCtx<GenericDataModel>,
): Context.Context<ServicesOf<"action">> =>
  Context.make(Auth, ctx.auth).pipe(
    Context.add(ActionCtx, ctx),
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
