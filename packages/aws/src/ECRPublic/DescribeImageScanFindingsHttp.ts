import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePremiumRepositoryHttpBinding } from "./BindingHttp.ts";
import { DescribeImageScanFindings } from "./DescribeImageScanFindings.ts";

export const DescribeImageScanFindingsHttp = Layer.effect(
  DescribeImageScanFindings,
  makePremiumRepositoryHttpBinding({
    capability: "DescribeImageScanFindings",
    iamActions: ["ecr-public:DescribeImageScanFindings"],
    operation: ecrpublic.describeImageScanFindings,
    inject: { repositoryType: "PREMIUM" },
  }),
);
