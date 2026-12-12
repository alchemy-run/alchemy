import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetJob}. */
export type GetJobClient = OperationClient<typeof auth0.getJob, never>;

/**
 * Get a job. Retrieves a job. Useful to check its status.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /jobs/{id}`. The request and response are the Management API's,
 * as `@distilled.cloud/auth0` types them (`GetJobRequest`).
 *
 * ### Get job
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getJob = yield* Auth0.GetJob();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getJob({ id: "job_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetJobHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetJob extends Binding.Service<
  GetJob,
  "Auth0.GetJob",
  () => Effect.Effect<GetJobClient>
> {}

export const GetJob = Binding.Service<GetJob>("Auth0.GetJob");
