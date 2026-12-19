import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePublicRegistryHttpBinding } from "./BindingHttp.ts";
import { DescribeEntitledImageTags } from "./DescribeEntitledImageTags.ts";

export const DescribeEntitledImageTagsHttp = Layer.effect(
  DescribeEntitledImageTags,
  makePublicRegistryHttpBinding({
    capability: "DescribeEntitledImageTags",
    iamActions: ["ecr-public:DescribeEntitledImageTags"],
    operation: ecrpublic.describeEntitledImageTags,
  }),
);
