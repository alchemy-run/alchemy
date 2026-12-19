import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeResourceProviderHttpBinding } from "./BindingHttp.ts";
import { GetResourceProvider } from "./GetResourceProvider.ts";

export const GetResourceProviderHttp = Layer.effect(
  GetResourceProvider,
  makeResourceProviderHttpBinding({
    tag: "AWS.BackupExternal.GetResourceProvider",
    operation: external.getResourceProvider,
    actions: ["backup-external:GetResourceProvider"],
  }),
);
