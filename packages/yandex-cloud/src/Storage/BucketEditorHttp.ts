import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketEditor } from "./BucketEditor.ts";

/**
 * BucketEditor over Object Storage's S3 API: assigns `storage.editor` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketEditor
 */
export const BucketEditorHttp = Layer.effect(
  BucketEditor,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketEditor",
    roleId: "storage.editor",
    operations: ROLE_OPERATIONS.editor,
  }),
);
