import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { VerifyNodes } from "./VerifyNodes.ts";

export const VerifyNodesHttp = Layer.effect(
  VerifyNodes,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.VerifyNodes",
    operation: external.verifyNodes,
    actions: ["backup-external:VerifyNodes"],
    // Node actions authorize on both the appliance and the node.
    nodes: true,
  }),
);
