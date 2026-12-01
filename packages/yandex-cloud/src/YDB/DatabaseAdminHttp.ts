import * as Layer from "effect/Layer";
import { makeDatabaseRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { DatabaseAdmin } from "./DatabaseAdmin.ts";

/**
 * DatabaseAdmin over the Document API: assigns `ydb.admin` on the bound database to
 * the host's service account.
 *
 * @layer
 * @provides YandexCloud.YDB.DatabaseAdmin
 */
export const DatabaseAdminHttp = Layer.effect(
  DatabaseAdmin,
  makeDatabaseRoleBinding({
    tag: "YandexCloud.YDB.DatabaseAdmin",
    roleId: "ydb.admin",
    operations: ROLE_OPERATIONS.admin,
  }),
);
