import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { UpdateResourceTarget } from "./UpdateResourceTarget.ts";

export const UpdateResourceTargetHttp = Layer.effect(
  UpdateResourceTarget,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.UpdateResourceTarget",
    operation: external.updateResourceTarget,
    actions: ["backup-external:UpdateResourceTarget"],
  }),
);
