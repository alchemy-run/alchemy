import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Layer from "effect/Layer";
import { BatchGetIntentForProfile } from "./BatchGetIntentForProfile.ts";
import { makeDomainIntentsHttpBinding } from "./BindingHttp.ts";

export const BatchGetIntentForProfileHttp = Layer.effect(
  BatchGetIntentForProfile,
  makeDomainIntentsHttpBinding({
    tag: "AWS.CustomerProfiles.BatchGetIntentForProfile",
    operation: customerProfiles.batchGetIntentForProfile,
    actions: ["profile:BatchGetIntentForProfile"],
  }),
);
