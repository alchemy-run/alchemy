import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePublicRegistryHttpBinding } from "./BindingHttp.ts";
import { DescribeEntitledRepositories } from "./DescribeEntitledRepositories.ts";

export const DescribeEntitledRepositoriesHttp = Layer.effect(
  DescribeEntitledRepositories,
  makePublicRegistryHttpBinding({
    capability: "DescribeEntitledRepositories",
    // Amazon ECR reads the account's Marketplace purchases with the caller's
    // own permissions. Its docs name only SearchAgreements; without
    // ViewSubscriptions the call is refused with AccessDeniedException.
    iamActions: [
      "ecr-public:DescribeEntitledRepositories",
      "aws-marketplace:SearchAgreements",
      "aws-marketplace:ViewSubscriptions",
    ],
    operation: ecrpublic.describeEntitledRepositories,
  }),
);
