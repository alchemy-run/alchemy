import * as AWS from "@alchemy.run/aws";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expectDeployFails, missingName } from "../../lookup.ts";

const { test } = Test.make({
  providers: AWS.providers(),
});

const tags = ["provider:aws", "provider:aws:kafka", "live"];

test.provider(
  "a lookup of a missing serverless cluster fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = missingName(stack.stage);
      const lookups = {
        "missing-cluster": AWS.Kafka.ServerlessCluster.lookup({ clusterName: name }).clusterArn,
      };
      for (const [id, value] of Object.entries(lookups)) {
        yield* expectDeployFails(
          stack.deploy(
            AWS.SSM.Parameter(id, {
              value: Output.interpolate`${value}`.pipe(Output.map(Redacted.make)),
            }),
          ),
          ["LookupNotFoundError"],
        );
      }
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
