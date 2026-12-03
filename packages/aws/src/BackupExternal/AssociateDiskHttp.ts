import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { AssociateDisk } from "./AssociateDisk.ts";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";

export const AssociateDiskHttp = Layer.effect(
  AssociateDisk,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.AssociateDisk",
    operation: external.associateDisk,
    actions: ["backup-external:AssociateDisk"],
    // Node actions authorize on both the appliance and the node.
    nodes: true,
  }),
);
