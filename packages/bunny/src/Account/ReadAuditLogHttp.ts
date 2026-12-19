import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as BunnyBindings from "../BunnyBindings.ts";
import { ReadAuditLog } from "./ReadAuditLog.ts";

/**
 * Runtime layer for {@link ReadAuditLog} over `GET /user/audit/{date}`. The
 * host's scoped API key holds `AuditLog.Read` on `*`: the permission is
 * wildcard-only (`GET /apikey/scoped/permissions`, 2026-12-19).
 *
 * @layer
 * @provides Bunny.Account.ReadAuditLog
 * @product Account
 */
export const ReadAuditLogHttp = Layer.effect(
  ReadAuditLog,
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const getUserAuditLog = yield* BunnyBindings.withCredentials(core.getUserAuditLog);

    return Effect.fn(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Bunny.Account.ReadAuditLog()`({
          permissions: ["AuditLog.Read"],
          resources: { auditlog: ["*"] },
        });
      }
      return getUserAuditLog;
    });
  }),
);
