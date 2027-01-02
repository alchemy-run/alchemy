import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link UnblockIp}. */
export type UnblockIpClient = OperationClient<typeof auth0.deleteIpsById, never>;

/**
 * Remove the blocked IP address. Remove a block imposed by <a
 * href="https://auth0.com/docs/configure/attack-protection/suspicious-ip-throttling">Suspicious
 * IP Throttling</a> for the given IP address.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:anomaly_blocks` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `DELETE /anomaly/blocks/ips/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteIpsByIdRequest`).
 *
 * ### Unblock ip
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const unblockIp = yield* Auth0.UnblockIp();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* unblockIp({ id: "203.0.113.7" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.UnblockIpHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface UnblockIp extends Binding.Service<
  UnblockIp,
  "Auth0.UnblockIp",
  () => Effect.Effect<UnblockIpClient>
> {}

export const UnblockIp = Binding.Service<UnblockIp>("Auth0.UnblockIp");
