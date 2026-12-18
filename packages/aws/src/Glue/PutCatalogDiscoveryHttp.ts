import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueAccountHttpBinding } from "./BindingHttp.ts";
import { PutCatalogDiscovery } from "./PutCatalogDiscovery.ts";

export const PutCatalogDiscoveryHttp = Layer.effect(
  PutCatalogDiscovery,
  makeGlueAccountHttpBinding({
    tag: "AWS.Glue.PutCatalogDiscovery",
    operation: glue.putCatalogDiscovery,
    actions: ["aws-catalog:PutCatalogDiscovery"],
  }),
);
