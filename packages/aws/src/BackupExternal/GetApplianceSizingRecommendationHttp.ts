import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { GetApplianceSizingRecommendation } from "./GetApplianceSizingRecommendation.ts";

export const GetApplianceSizingRecommendationHttp = Layer.effect(
  GetApplianceSizingRecommendation,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.GetApplianceSizingRecommendation",
    operation: external.getApplianceSizingRecommendation,
    actions: ["backup-external:GetApplianceSizingRecommendation"],
  }),
);
