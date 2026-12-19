import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePublicRegistryHttpBinding } from "./BindingHttp.ts";
import { DescribeEntitledImages } from "./DescribeEntitledImages.ts";

export const DescribeEntitledImagesHttp = Layer.effect(
  DescribeEntitledImages,
  makePublicRegistryHttpBinding({
    capability: "DescribeEntitledImages",
    iamActions: ["ecr-public:DescribeEntitledImages"],
    operation: ecrpublic.describeEntitledImages,
  }),
);
