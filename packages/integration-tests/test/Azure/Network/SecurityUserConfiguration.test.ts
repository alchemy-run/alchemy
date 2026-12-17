import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as network from "@distilled.cloud/azure/network";
import * as Effect from "effect/Effect";
import { ensureFeature } from "../features.ts";
import { runPaidOnly } from "../gates.ts";
import {
  logLevel,
  subscriptionId,
  tags,
  untilGone,
  withNetworkManager,
  networkManagerLimit,
} from "./helpers.ts";

const { test } = Test.make({ limit: networkManagerLimit, providers: Azure.providers() });

// The Microsoft.Network/AllowAVNMPreviewJuly2022 preview feature needs Microsoft
// approval: self-registration stays `Pending` on a pay-as-you-go subscription. The
// lifecycle registers it and runs with AZURE_TEST_PAID=1 and AZURE_TEST_AVNM_SECURITY_USER=1
// once approved; otherwise the probe asserts the typed rejection.
const allowListed = !!process.env.AZURE_TEST_AVNM_SECURITY_USER;

const getRule = (
  resourceGroupName: string,
  networkManagerName: string,
  configurationName: string,
  ruleCollectionName: string,
  ruleName: string,
) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    network.GetSecurityUserRule({
      subscriptionId,
      resourceGroupName,
      networkManagerName,
      configurationName,
      ruleCollectionName,
      ruleName,
    }),
  );
const getConfiguration = (
  resourceGroupName: string,
  networkManagerName: string,
  configurationName: string,
) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    network.GetSecurityUserConfiguration({
      subscriptionId,
      resourceGroupName,
      networkManagerName,
      configurationName,
    }),
  );

// Undeployed security user configurations are free; without the
// AllowAVNMPreviewJuly2022 feature ARM answers
// SubscriptionFeatureNotRegistered.
const program = (props: { description: string; ports: string[] }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: "eastus",
    });
    const manager = yield* Azure.Network.NetworkManager("Manager", {
      resourceGroup: group.resourceGroupName,
      scopeAccesses: ["SecurityUser"],
    });
    const networkGroup = yield* Azure.Network.NetworkGroup("App", {
      resourceGroup: group.resourceGroupName,
      networkManager: manager.networkManagerName,
    });
    const configuration = yield* Azure.Network.SecurityUserConfiguration("Users", {
      resourceGroup: group.resourceGroupName,
      networkManager: manager.networkManagerName,
      description: props.description,
    });
    const collection = yield* Azure.Network.SecurityUserRuleCollection("Rules", {
      resourceGroup: group.resourceGroupName,
      networkManager: manager.networkManagerName,
      securityUserConfiguration: configuration.configurationName,
      description: props.description,
      networkGroupIds: [networkGroup.networkGroupId],
    });
    const rule = yield* Azure.Network.SecurityUserRule("Https", {
      resourceGroup: group.resourceGroupName,
      networkManager: manager.networkManagerName,
      securityUserConfiguration: configuration.configurationName,
      ruleCollection: collection.ruleCollectionName,
      description: props.description,
      protocol: "Tcp",
      direction: "Inbound",
      destinationPortRanges: props.ports,
    });
    return { group, manager, configuration, collection, rule };
  });

// ~$0/run, 3 min. Preview feature: needs AZURE_TEST_PAID=1 and AZURE_TEST_AVNM_SECURITY_USER=1
// on a subscription with security user rules enabled; elsewhere ARM answers
// SubscriptionFeatureNotRegistered (asserted by the ungated probe below).
test.provider.skipIf(!runPaidOnly || !allowListed)(
  "create, update, and delete a security user configuration (with a collection and rule)",
  (stack) =>
    Effect.gen(function* () {
      yield* ensureFeature("Microsoft.Network", "AllowAVNMPreviewJuly2022");
      yield* stack.destroy();

      const { group, manager, configuration, collection, rule } = yield* stack.deploy(
        program({ description: "one", ports: ["443"] }),
      );
      expect(collection.networkGroupIds.length).toEqual(1);
      expect(rule.direction).toEqual("Inbound");
      const observed = yield* getRule(
        group.resourceGroupName,
        manager.networkManagerName,
        configuration.configurationName,
        collection.ruleCollectionName,
        rule.ruleName,
      );
      expect(observed.properties?.destinationPortRanges).toEqual(["443"]);

      const updated = yield* stack.deploy(program({ description: "two", ports: ["443", "8443"] }));
      expect(updated.rule.ruleId).toEqual(rule.ruleId);
      const reobserved = yield* getRule(
        group.resourceGroupName,
        manager.networkManagerName,
        configuration.configurationName,
        collection.ruleCollectionName,
        rule.ruleName,
      );
      expect(reobserved.properties?.destinationPortRanges).toEqual(["443", "8443"]);
      expect(reobserved.properties?.description).toEqual("two");
      expect(
        (yield* getConfiguration(
          group.resourceGroupName,
          manager.networkManagerName,
          configuration.configurationName,
        )).properties?.description,
      ).toEqual("two");

      yield* stack.destroy();
      expect(
        yield* untilGone(
          getConfiguration(
            group.resourceGroupName,
            manager.networkManagerName,
            configuration.configurationName,
          ),
        ),
      ).toEqual("gone");
    }).pipe(withNetworkManager, logLevel),
  { tags, timeout: 600_000 },
);

test.provider.skipIf(allowListed)(
  "security user scope access is rejected with a typed preview-feature error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const sub = yield* subscriptionId;
      const { group } = yield* stack.deploy(
        Effect.gen(function* () {
          const group = yield* Azure.Resources.ResourceGroup("ProbeGroup", {
            location: "eastus",
          });
          return { group };
        }),
      );
      const error = yield* network
        .NetworkManagersCreateOrUpdate({
          subscriptionId: sub,
          resourceGroupName: group.resourceGroupName,
          networkManagerName: "security-user-probe",
          location: "eastus",
          properties: {
            networkManagerScopes: { subscriptions: [`/subscriptions/${sub}`] },
            networkManagerScopeAccesses: ["SecurityUser"],
          },
        })
        .pipe(Effect.flip);
      expect(error._tag).toEqual("SubscriptionFeatureNotRegistered");
      yield* stack.destroy();
    }).pipe(withNetworkManager, logLevel),
  { tags, timeout: 600_000 },
);
