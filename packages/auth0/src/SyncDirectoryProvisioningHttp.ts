import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { ConnectionDirectoryProvisioning } from "./ConnectionDirectoryProvisioning.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { SyncDirectoryProvisioning } from "./SyncDirectoryProvisioning.ts";

/**
 * {@link SyncDirectoryProvisioning} over the Management API (`POST /connections/{id}/directory-provisioning/synchronizations`), with
 * the host's own Machine to Machine application.
 */
export const SyncDirectoryProvisioningHttp = Layer.effect(
  SyncDirectoryProvisioning,
  makeOperationHttpBinding({
    tag: "Auth0.SyncDirectoryProvisioning",
    operation: auth0.postSynchronizations,
    scopes: ["create:directory_provisionings"],
    inject: [
      {
        field: "id",
        value: (provisioning: ConnectionDirectoryProvisioning) => provisioning.connectionId,
      },
    ],
  }),
);
