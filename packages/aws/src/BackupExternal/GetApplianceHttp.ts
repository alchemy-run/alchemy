import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { GetAppliance } from "./GetAppliance.ts";

export const GetApplianceHttp = Layer.effect(
  GetAppliance,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.GetAppliance",
    operation: external.getAppliance,
    actions: ["backup-external:GetAppliance"],
  }),
);
