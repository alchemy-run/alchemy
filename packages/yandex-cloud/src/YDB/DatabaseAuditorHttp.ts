import * as Layer from "effect/Layer";
import { makeDatabaseRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { DatabaseAuditor } from "./DatabaseAuditor.ts";

/**
 * DatabaseAuditor over the Document API: assigns `ydb.auditor` on the bound database to
 * the host's service account.
 *
 * @layer
 * @provides YandexCloud.YDB.DatabaseAuditor
 */
export const DatabaseAuditorHttp = Layer.effect(
  DatabaseAuditor,
  makeDatabaseRoleBinding({
    tag: "YandexCloud.YDB.DatabaseAuditor",
    roleId: "ydb.auditor",
    operations: ROLE_OPERATIONS.auditor,
  }),
);
