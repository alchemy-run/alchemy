import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { GetNode } from "./GetNode.ts";

export const GetNodeHttp = Layer.effect(
  GetNode,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.GetNode",
    operation: external.getNode,
    actions: ["backup-external:GetNode"],
    // Node actions authorize on both the appliance and the node.
    nodes: true,
  }),
);
