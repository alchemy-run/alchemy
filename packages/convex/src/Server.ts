/**
 * The part of `@alchemy.run/convex` that runs inside Convex: declarations,
 * tables, `serve` and the services handlers use. Import it from files in
 * `convex/` and from the modules they import, so Convex's bundler never
 * reaches the deploy-time code in the package root.
 *
 * ```typescript
 * import * as Convex from "@alchemy.run/convex/Server";
 * ```
 */
export * from "./Action.ts";
export {
  type EnvironmentVariable,
  environmentVariable,
  type AuthValue,
  type AuthProvider,
  type AuthConfig,
} from "./AuthConfig.ts";
export * from "./Component.ts";
export { type CronJob, cronJob } from "./CronJob.ts";
export * from "./Function.ts";
export {
  type HttpServices,
  type HttpRoutes,
  type HttpModuleProps,
  type AnyHttpModule,
  type HttpModuleClass,
  HttpModule,
} from "./HttpModule.ts";
export * from "./Mutation.ts";
export * from "./Query.ts";
export {
  type DeclarationServices,
  type Served,
  type ServedFunction,
  type ServeOptions,
  serve,
} from "./Serve.ts";
export * from "./Table.ts";
export {
  Bytes,
  Id,
  Int64,
  UnsupportedSchema,
  validator,
  type FieldPathsOf,
  type ValidatorOf,
} from "./Value.ts";
