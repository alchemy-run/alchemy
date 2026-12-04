import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePremiumRepositoryHttpBinding } from "./BindingHttp.ts";
import { GetPremiumRepositoryCatalogData } from "./GetPremiumRepositoryCatalogData.ts";

export const GetPremiumRepositoryCatalogDataHttp = Layer.effect(
  GetPremiumRepositoryCatalogData,
  makePremiumRepositoryHttpBinding({
    capability: "GetPremiumRepositoryCatalogData",
    iamActions: ["ecr-public:GetPremiumRepositoryCatalogData"],
    operation: ecrpublic.getPremiumRepositoryCatalogData,
  }),
);
