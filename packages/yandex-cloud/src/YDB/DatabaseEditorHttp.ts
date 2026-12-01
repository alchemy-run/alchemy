import * as Layer from "effect/Layer";
import { makeDatabaseRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { DatabaseEditor } from "./DatabaseEditor.ts";

/**
 * DatabaseEditor over the Document API: assigns `ydb.editor` on the bound database to
 * the host's service account.
 *
 * @layer
 * @provides YandexCloud.YDB.DatabaseEditor
 */
export const DatabaseEditorHttp = Layer.effect(
  DatabaseEditor,
  makeDatabaseRoleBinding({
    tag: "YandexCloud.YDB.DatabaseEditor",
    roleId: "ydb.editor",
    operations: ROLE_OPERATIONS.editor,
  }),
);
