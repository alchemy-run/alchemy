import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ClearUserRiskAssessors}. */
export type ClearUserRiskAssessorsClient = OperationClient<typeof auth0.postClearAssessors, never>;

/**
 * Clear risk assessment assessors for a specific user. Clear risk assessment
 * assessors for a specific user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users/{id}/risk-assessments/clear`. The request and response
 * are the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostClearAssessorsRequest`).
 *
 * ### Clear user risk assessors
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const clearUserRiskAssessors = yield* Auth0.ClearUserRiskAssessors();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* clearUserRiskAssessors({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         connection: "Username-Password-Authentication",
 *         assessors: ["new-device"],
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ClearUserRiskAssessorsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ClearUserRiskAssessors extends Binding.Service<
  ClearUserRiskAssessors,
  "Auth0.ClearUserRiskAssessors",
  () => Effect.Effect<ClearUserRiskAssessorsClient>
> {}

export const ClearUserRiskAssessors = Binding.Service<ClearUserRiskAssessors>(
  "Auth0.ClearUserRiskAssessors",
);
