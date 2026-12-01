import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketAdmin } from "./BucketAdmin.ts";

/**
 * BucketAdmin over Object Storage's S3 API: assigns `storage.admin` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketAdmin
 */
export const BucketAdminHttp = Layer.effect(
  BucketAdmin,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketAdmin",
    roleId: "storage.admin",
    operations: ROLE_OPERATIONS.admin,
  }),
);
