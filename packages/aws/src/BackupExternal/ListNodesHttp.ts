import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { ListNodes } from "./ListNodes.ts";

export const ListNodesHttp = Layer.effect(
  ListNodes,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.ListNodes",
    operation: external.listNodes,
    actions: ["backup-external:ListNodes"],
  }),
);
