import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Layer from "effect/Layer";
import { makeCustomerProfilesHttpBinding } from "./BindingHttp.ts";
import { ListIntentTypes } from "./ListIntentTypes.ts";

export const ListIntentTypesHttp = Layer.effect(
  ListIntentTypes,
  makeCustomerProfilesHttpBinding({
    tag: "AWS.CustomerProfiles.ListIntentTypes",
    operation: customerProfiles.listIntentTypes,
    actions: ["profile:ListIntentTypes"],
  }),
);
