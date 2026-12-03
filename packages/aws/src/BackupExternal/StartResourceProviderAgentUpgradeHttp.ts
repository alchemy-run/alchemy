import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeResourceProviderHttpBinding } from "./BindingHttp.ts";
import { StartResourceProviderAgentUpgrade } from "./StartResourceProviderAgentUpgrade.ts";

export const StartResourceProviderAgentUpgradeHttp = Layer.effect(
  StartResourceProviderAgentUpgrade,
  makeResourceProviderHttpBinding({
    tag: "AWS.BackupExternal.StartResourceProviderAgentUpgrade",
    operation: external.startResourceProviderAgentUpgrade,
    actions: ["backup-external:StartResourceProviderAgentUpgrade"],
  }),
);
