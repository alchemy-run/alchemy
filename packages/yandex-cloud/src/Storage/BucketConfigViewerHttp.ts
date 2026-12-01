import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketConfigViewer } from "./BucketConfigViewer.ts";

/**
 * BucketConfigViewer over Object Storage's S3 API: assigns `storage.configViewer` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketConfigViewer
 */
export const BucketConfigViewerHttp = Layer.effect(
  BucketConfigViewer,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketConfigViewer",
    roleId: "storage.configViewer",
    operations: ROLE_OPERATIONS.configViewer,
  }),
);
