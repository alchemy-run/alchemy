import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketUploader } from "./BucketUploader.ts";

/**
 * BucketUploader over Object Storage's S3 API: assigns `storage.uploader` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketUploader
 */
export const BucketUploaderHttp = Layer.effect(
  BucketUploader,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketUploader",
    roleId: "storage.uploader",
    operations: ROLE_OPERATIONS.uploader,
  }),
);
