import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketViewer } from "./BucketViewer.ts";

/**
 * BucketViewer over Object Storage's S3 API: assigns `storage.viewer` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketViewer
 */
export const BucketViewerHttp = Layer.effect(
  BucketViewer,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketViewer",
    roleId: "storage.viewer",
    operations: ROLE_OPERATIONS.viewer,
  }),
);
