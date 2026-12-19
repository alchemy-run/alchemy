import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * A resource of the stack: creating it writes an audit log entry the test
 * looks for, and its settings are what the host's key must not read.
 */
export const Zone = Bunny.Storage.StorageZone("AuditBindingsZone", {});

/**
 * A Cloudflare Worker using the `Bunny.Account` binding. One route per
 * behaviour; each answers `{ ok, result }` or `{ ok, tag, error }` so the
 * test sees the typed error a failure carries.
 */
export default class AccountBindingsWorker extends Cloudflare.Worker<AccountBindingsWorker>()(
  "BunnyAccountBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const readAuditLog = yield* Bunny.Account.ReadAuditLog();

    // Other account reads with the host's key.
    const rawGetZone = yield* Bunny.BunnyBindings.withCredentials(core.getStorageZone);
    const rawBilling = yield* Bunny.BunnyBindings.withCredentials(core.getBillingDetails);
    const zoneId = yield* zone.storageZoneId;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const date = url.searchParams.get("date") ?? "";
        const resourceId = url.searchParams.get("resourceId");
        const limit = url.searchParams.get("limit");
        switch (url.pathname) {
          case "/audit-log":
            return yield* respond(
              readAuditLog({
                date,
                ResourceId: resourceId === null ? undefined : [resourceId],
                Limit: limit === null ? undefined : Number(limit),
                ContinuationToken: url.searchParams.get("token") ?? undefined,
              }),
            );
          case "/zone/read":
            // A resource's settings: outside the key's one permission.
            return yield* respond(
              Effect.flatMap(zoneId, (id) =>
                Effect.map(rawGetZone({ id }), (found) => ({ name: found.Name })),
              ),
            );
          case "/billing":
            return yield* respond(Effect.map(rawBilling({}), (billing) => Object.keys(billing)));
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(Effect.provide(Bunny.Account.ReadAuditLogHttp)),
) {}
