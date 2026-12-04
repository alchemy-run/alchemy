import * as external from "@distilled.cloud/aws/backup-external";
import * as Layer from "effect/Layer";
import { makeBackupExternalAccountHttpBinding } from "./BindingHttp.ts";
import { ListResourceProviders } from "./ListResourceProviders.ts";

export const ListResourceProvidersHttp = Layer.effect(
  ListResourceProviders,
  makeBackupExternalAccountHttpBinding({
    tag: "AWS.BackupExternal.ListResourceProviders",
    operation: external.listResourceProviders,
    actions: ["backup-external:ListResourceProviders"],
  }),
);
