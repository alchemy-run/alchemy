import * as AWS from "@alchemy.run/aws";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import { missingName } from "../../lookup.ts";
import { expectAllMissing } from "../lookup.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:cloudwatchomni", "live"];

// A lookup of a resource that doesn't exist fails the deploy with
// LookupNotFoundError (domain, space, SLO, lookup table, experiment).
test.provider(
  "a lookup of a missing resource fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = missingName(stack.stage);
      yield* expectAllMissing(stack, {
        "missing-domain": AWS.CloudWatchOmni.Domain.lookup({
          domainId: "d-0000000000000000000000000",
        }).domainId,
        "missing-space": AWS.CloudWatchOmni.Space.lookup({ spaceName: name }).spaceId,
        // An SLO in a space that doesn't exist.
        "missing-slo": AWS.CloudWatchOmni.Slo.lookup({
          spaceId: "00000000-0000-4000-8000-000000000000",
          sloName: name,
        }).sloId,
        "missing-lookup": AWS.CloudWatchOmni.Lookup.lookup({ lookupName: name }).lookupArn,
        "missing-experiment": AWS.CloudWatchOmni.Experiment.lookup({
          experimentId: "exp-00000000000000000000000000",
        }).experimentArn,
      });
    }),
  { tags, timeout: 180_000 },
);
