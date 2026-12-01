import * as Layer from "effect/Layer";
import { makeDatabaseRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { DatabaseViewer } from "./DatabaseViewer.ts";

/**
 * DatabaseViewer over the Document API: assigns `ydb.viewer` on the bound database to
 * the host's service account.
 *
 * @layer
 * @provides YandexCloud.YDB.DatabaseViewer
 */
export const DatabaseViewerHttp = Layer.effect(
  DatabaseViewer,
  makeDatabaseRoleBinding({
    tag: "YandexCloud.YDB.DatabaseViewer",
    roleId: "ydb.viewer",
    operations: ROLE_OPERATIONS.viewer,
  }),
);
