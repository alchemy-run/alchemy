import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import * as Layer from "effect/Layer";
import { makePublicRegistryHttpBinding } from "./BindingHttp.ts";
import { ListPublisherReports } from "./ListPublisherReports.ts";

export const ListPublisherReportsHttp = Layer.effect(
  ListPublisherReports,
  makePublicRegistryHttpBinding({
    capability: "ListPublisherReports",
    iamActions: ["ecr-public:ListPublisherReports"],
    operation: ecrpublic.listPublisherReports,
  }),
);
