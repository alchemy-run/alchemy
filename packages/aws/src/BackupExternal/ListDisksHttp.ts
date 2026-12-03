import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { ListDisks } from "./ListDisks.ts";

export const ListDisksHttp = Layer.effect(
  ListDisks,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.ListDisks",
    operation: external.listDisks,
    actions: ["backup-external:ListDisks"],
    // Node actions authorize on both the appliance and the node.
    nodes: true,
  }),
);
