import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePublicRegistryHttpBinding } from "./BindingHttp.ts";
import { GetDownloadUrlForPublisherReport } from "./GetDownloadUrlForPublisherReport.ts";

export const GetDownloadUrlForPublisherReportHttp = Layer.effect(
  GetDownloadUrlForPublisherReport,
  makePublicRegistryHttpBinding({
    capability: "GetDownloadUrlForPublisherReport",
    iamActions: ["ecr-public:GetDownloadUrlForPublisherReport"],
    operation: ecrpublic.getDownloadUrlForPublisherReport,
  }),
);
