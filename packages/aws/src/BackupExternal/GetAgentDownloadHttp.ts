import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeApplianceHttpBinding } from "./BindingHttp.ts";
import { GetAgentDownload } from "./GetAgentDownload.ts";

export const GetAgentDownloadHttp = Layer.effect(
  GetAgentDownload,
  makeApplianceHttpBinding({
    tag: "AWS.BackupExternal.GetAgentDownload",
    operation: external.getAgentDownload,
    actions: ["backup-external:GetAgentDownload"],
  }),
);
