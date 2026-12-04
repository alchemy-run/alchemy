import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { DeleteResourceTarget } from "./DeleteResourceTarget.ts";

export const DeleteResourceTargetHttp = Layer.effect(
  DeleteResourceTarget,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.DeleteResourceTarget",
    operation: external.deleteResourceTarget,
    actions: ["backup-external:DeleteResourceTarget"],
  }),
);
