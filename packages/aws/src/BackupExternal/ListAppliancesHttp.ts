import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { ListAppliances } from "./ListAppliances.ts";

export const ListAppliancesHttp = Layer.effect(
  ListAppliances,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.ListAppliances",
    operation: external.listAppliances,
    actions: ["backup-external:ListAppliances"],
  }),
);
