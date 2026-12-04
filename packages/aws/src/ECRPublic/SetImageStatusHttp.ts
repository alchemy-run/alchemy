import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePremiumRepositoryHttpBinding } from "./BindingHttp.ts";
import { SetImageStatus } from "./SetImageStatus.ts";

export const SetImageStatusHttp = Layer.effect(
  SetImageStatus,
  makePremiumRepositoryHttpBinding({
    capability: "SetImageStatus",
    iamActions: ["ecr-public:SetImageStatus"],
    operation: ecrpublic.setImageStatus,
    inject: { repositoryType: "PREMIUM" },
  }),
);
