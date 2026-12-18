import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/credentialbroker-control";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expectDeployFails, missingName } from "../../lookup.ts";
import { expectLookupConsumers } from "../lookup.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: AWS.providers(),
});

const tags = ["provider:aws", "provider:aws:credentialbroker", "live"];

// The targets belong to another stack, as a lookup's target always should.
const TargetStack = Alchemy.Stack(
  "CredentialBrokerLookupTarget",
  { providers: AWS.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const pool = yield* AWS.CredentialBroker.CredentialProviderPool("lookup-target-pool");
    const provider = yield* AWS.CredentialBroker.CredentialProvider("lookup-target-provider", {
      credentialProviderPoolId: pool.credentialProviderPoolId,
      apiKey: Redacted.make("alchemy-cb-lookup-key"),
    });
    return {
      poolId: pool.credentialProviderPoolId.as<string>(),
      poolArn: pool.credentialProviderPoolArn.as<string>(),
      poolName: pool.name.as<string>(),
      providerId: provider.credentialProviderId.as<string>(),
      providerArn: provider.credentialProviderArn.as<string>(),
      providerName: provider.name.as<string>(),
    };
  }),
);

const target = beforeAll(deploy(TargetStack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TargetStack));

test.provider(
  "a looked-up pool and provider resolve by id and by name, and survive destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { poolId, poolArn, poolName, providerId, providerArn, providerName } = yield* target;
      yield* expectLookupConsumers(
        stack,
        () => {
          const poolById = AWS.CredentialBroker.CredentialProviderPool.lookup({
            credentialProviderPoolId: poolId,
          });
          const poolByName = AWS.CredentialBroker.CredentialProviderPool.lookup({
            name: poolName,
          });
          const providerById = AWS.CredentialBroker.CredentialProvider.lookup({
            credentialProviderPoolId: poolId,
            credentialProviderId: providerId,
          });
          const providerByName = AWS.CredentialBroker.CredentialProvider.lookup({
            credentialProviderPoolId: poolByName.credentialProviderPoolId,
            name: providerName,
          });
          return {
            poolName: poolById.name,
            poolArn: poolByName.credentialProviderPoolArn,
            providerName: providerById.name,
            providerArn: providerByName.credentialProviderArn,
          };
        },
        { poolName, poolArn, providerName, providerArn },
      );
      const survivor = yield* control.getCredentialProvider({
        credentialProviderPoolIdentifier: poolId,
        credentialProviderIdentifier: providerId,
      });
      expect(survivor.status).toBe("READY");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a lookup of a missing pool or provider fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { poolId } = yield* target;
      const name = missingName(stack.stage);
      yield* expectDeployFails(
        stack.deploy(
          AWS.SSM.Parameter("missing-pool", {
            value: AWS.CredentialBroker.CredentialProviderPool.lookup({
              name,
            }).credentialProviderPoolArn.pipe(Output.map(Redacted.make)),
          }),
        ),
        ["LookupNotFoundError", name],
      );
      yield* expectDeployFails(
        stack.deploy(
          AWS.SSM.Parameter("missing-provider", {
            value: Redacted.make(
              AWS.CredentialBroker.CredentialProvider.lookup({
                credentialProviderPoolId: poolId,
                name,
              }).credentialProviderArn,
            ),
          }),
        ),
        ["LookupNotFoundError", name],
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
