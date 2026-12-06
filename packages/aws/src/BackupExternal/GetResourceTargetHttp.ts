import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { GetResourceTarget } from "./GetResourceTarget.ts";

export const GetResourceTargetHttp = Layer.effect(
  GetResourceTarget,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.GetResourceTarget",
    operation: external.getResourceTarget,
    actions: ["backup-external:GetResourceTarget"],
  }),
);
