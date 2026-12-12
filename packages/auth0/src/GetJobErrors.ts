import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetJobErrors}. */
export type GetJobErrorsClient = OperationClient<typeof auth0.getErrors, never>;

/**
 * Get job error details. Retrieve error details of a failed job.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `GET /jobs/{id}/errors`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetErrorsRequest`).
 *
 * ### Get job errors
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getJobErrors = yield* Auth0.GetJobErrors();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getJobErrors({ id: "job_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetJobErrorsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface GetJobErrors extends Binding.Service<
  GetJobErrors,
  "Auth0.GetJobErrors",
  () => Effect.Effect<GetJobErrorsClient>
> {}

export const GetJobErrors = Binding.Service<GetJobErrors>("Auth0.GetJobErrors");
