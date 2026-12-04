import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { GetActivationCredentials } from "./GetActivationCredentials.ts";

export const GetActivationCredentialsHttp = Layer.effect(
  GetActivationCredentials,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.GetActivationCredentials",
    operation: external.getActivationCredentials,
    actions: ["backup-external:GetActivationCredentials"],
  }),
);
