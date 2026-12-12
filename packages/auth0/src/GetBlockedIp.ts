import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetBlockedIp}. */
export type GetBlockedIpClient = OperationClient<typeof auth0.getIpsById, never>;

/**
 * Check if an IP address is blocked. Check if the given IP address is
 * blocked via the <a
 * href="https://auth0.com/docs/configure/attack-protection/suspicious-ip-throttling">Suspicious
 * IP Throttling</a> due to multiple suspicious attempts.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:anomaly_blocks` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /anomaly/blocks/ips/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetIpsByIdRequest`).
 *
 * ### Get blocked ip
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getBlockedIp = yield* Auth0.GetBlockedIp();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getBlockedIp({ id: "203.0.113.7" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetBlockedIpHttp));
 * ```
 *
 * @binding
 * @product Attack Protection
 */
export interface GetBlockedIp extends Binding.Service<
  GetBlockedIp,
  "Auth0.GetBlockedIp",
  () => Effect.Effect<GetBlockedIpClient>
> {}

export const GetBlockedIp = Binding.Service<GetBlockedIp>("Auth0.GetBlockedIp");
