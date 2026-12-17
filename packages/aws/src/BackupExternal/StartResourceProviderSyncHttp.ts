import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeResourceProviderHttpBinding } from "./BindingHttp.ts";
import { StartResourceProviderSync } from "./StartResourceProviderSync.ts";

export const StartResourceProviderSyncHttp = Layer.effect(
  StartResourceProviderSync,
  makeResourceProviderHttpBinding({
    tag: "AWS.BackupExternal.StartResourceProviderSync",
    operation: external.startResourceProviderSync,
    actions: ["backup-external:StartResourceProviderSync"],
  }),
);
