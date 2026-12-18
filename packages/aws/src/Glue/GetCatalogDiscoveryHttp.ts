import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueAccountHttpBinding } from "./BindingHttp.ts";
import { GetCatalogDiscovery } from "./GetCatalogDiscovery.ts";

export const GetCatalogDiscoveryHttp = Layer.effect(
  GetCatalogDiscovery,
  makeGlueAccountHttpBinding({
    tag: "AWS.Glue.GetCatalogDiscovery",
    operation: glue.getCatalogDiscovery,
    actions: ["aws-catalog:GetCatalogDiscovery"],
  }),
);
