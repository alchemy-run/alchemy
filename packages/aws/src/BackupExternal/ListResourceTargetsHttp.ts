import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { ListResourceTargets } from "./ListResourceTargets.ts";

export const ListResourceTargetsHttp = Layer.effect(
  ListResourceTargets,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.ListResourceTargets",
    operation: external.listResourceTargets,
    actions: ["backup-external:ListResourceTargets"],
  }),
);
