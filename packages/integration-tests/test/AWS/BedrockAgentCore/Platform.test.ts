import * as AWS from "@alchemy.run/aws";
import {
  CapacityProvider,
  ConfigurationBundle,
  ConsentPortal,
  Gateway,
  OAuth2CredentialProvider,
  PaymentConnector,
  PaymentCredentialProvider,
  PaymentManager,
} from "@alchemy.run/aws/BedrockAgentCore";
import { UserPool, UserPoolClient } from "@alchemy.run/aws/Cognito";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { getDefaultVpcNetwork } from "../DefaultVpc.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

// Two payment managers created at the same moment conflict: every suite
// that creates one takes this lock.
const paymentManagerLock = "aws:agentcore-payment-manager";

const serviceRole = (id: string, actions: ReadonlyArray<string>) =>
  Role(id, {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "bedrock-agentcore.amazonaws.com" },
          Action: ["sts:AssumeRole"],
        },
      ],
    },
    inlinePolicies: {
      service: {
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Action: [...actions], Resource: ["*"] }],
      },
    },
  });

// Ungated probes: the typed tags the read and delete paths depend on.
test.provider(
  "the get of each resource on a nonexistent id fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const missing = "alchemynonexistentprobe-0000000000";
      const bundle = yield* Effect.flip(control.getConfigurationBundle({ bundleId: missing }));
      expect(bundle._tag).toBe("ResourceNotFoundException");
      const portal = yield* Effect.flip(
        control.getConsentPortal({ consentPortalIdentifier: missing }),
      );
      expect(portal._tag).toBe("ResourceNotFoundException");
      const provider = yield* Effect.flip(control.getPaymentCredentialProvider({ name: missing }));
      expect(provider._tag).toBe("ResourceNotFoundException");
      const capacity = yield* Effect.flip(
        control.getCapacityProvider({ capacityProviderId: missing }),
      );
      expect(capacity._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "a configuration bundle is declared, a change commits a new version, and it is deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (temperature: number) =>
        ConfigurationBundle("Settings", {
          description: `Temperature ${temperature}`,
          components: { agent: { configuration: { temperature } } },
          tags: { fixture: "agentcore-bundle" },
        });

      const first = yield* stack.deploy(program(0.2));
      expect(first.bundleArn).toContain(":configuration-bundle/");
      const stored = yield* control.getConfigurationBundle({ bundleId: first.bundleId });
      expect(stored.components.agent?.configuration).toEqual({ temperature: 0.2 });

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program(0.2));
      expect(unchanged.resources.Settings?.action).toBe("noop");

      // Another setting is a new version of the same bundle.
      const second = yield* stack.deploy(program(0.7));
      expect(second.bundleId).toBe(first.bundleId);
      expect(second.versionId).not.toBe(first.versionId);
      const changed = yield* control.getConfigurationBundle({ bundleId: first.bundleId });
      expect(changed.components.agent?.configuration).toEqual({ temperature: 0.7 });

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getConfigurationBundle({ bundleId: first.bundleId }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 300_000, tags },
);

test.provider(
  "a payment vendor's credentials are kept: stored, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Fixed, fake keys: the service keeps them, and nothing here pays with them.
      const program = (key: string) =>
        PaymentCredentialProvider("StripeKeys", {
          credentialProviderVendor: "Stripe",
          providerConfigurationInput: {
            stripeConfiguration: {
              restrictedKey: Redacted.make(key),
              publishableKey: "pk_test_alchemy0000000000000000",
            },
          },
        });

      const first = yield* stack.deploy(program("rk_test_alchemyFirst00000000000000"));
      expect(first.credentialProviderArn).toContain("paymentcredentialprovider");
      expect(first.credentialProviderVendor).toBe("Stripe");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("rk_test_alchemyFirst00000000000000"));
      expect(unchanged.resources.StripeKeys?.action).toBe("noop");

      // Another key is stored on the same provider.
      const second = yield* stack.deploy(program("rk_test_alchemySecond0000000000000"));
      expect(second.credentialProviderArn).toBe(first.credentialProviderArn);
      expect(second.configHash).not.toBe(first.configHash);

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getPaymentCredentialProvider({ name: first.name }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 300_000, tags },
);

test.provider(
  "a payment connector is declared on a payment manager, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Effect.gen(function* () {
          const role = yield* serviceRole("ConnectorPaymentsRole", [
            "bedrock-agentcore:CreateWorkloadIdentity",
            "bedrock-agentcore:GetWorkloadIdentity",
            "bedrock-agentcore:DeleteWorkloadIdentity",
            "bedrock-agentcore:TagResource",
            "bedrock-agentcore:UntagResource",
          ]);
          const payments = yield* PaymentManager("ConnectorPayments", { roleArn: role.roleArn });
          // Fixed, fake keys: the connector is declared, and nothing pays with them.
          const keys = yield* PaymentCredentialProvider("ConnectorKeys", {
            credentialProviderVendor: "Stripe",
            providerConfigurationInput: {
              stripeConfiguration: {
                restrictedKey: Redacted.make("rk_test_alchemyConnector000000000000"),
                publishableKey: "pk_test_alchemy0000000000000000",
              },
            },
          });
          const connector = yield* PaymentConnector("Billing", {
            paymentManagerId: payments.paymentManagerId,
            description,
            type: "Stripe",
            credentialProviderConfigurations: [
              { stripe: { credentialProviderArn: keys.credentialProviderArn } },
            ],
          });
          // AWS Billing takes no credentials: it pays as the account's AWS
          // Marketplace service-linked role. Only the connector is declared.
          // Nothing here starts a payment, so nothing is bought.
          const billing = yield* PaymentConnector("AwsBilling", {
            paymentManagerId: payments.paymentManagerId,
            description,
            type: "AwsBilling",
          });
          return { payments, connector, billing };
        });

      const first = yield* stack.deploy(program("first"));
      const stored = yield* control.getPaymentConnector({
        paymentManagerId: first.payments.paymentManagerId,
        paymentConnectorId: first.connector.paymentConnectorId,
      });
      expect(stored.type).toBe("Stripe");
      expect(stored.description).toBe("first");

      const billed = yield* control.getPaymentConnector({
        paymentManagerId: first.payments.paymentManagerId,
        paymentConnectorId: first.billing.paymentConnectorId,
      });
      expect(billed.type).toBe("AwsBilling");
      // The service names the role it pays as on the connector.
      expect(JSON.stringify(billed.credentialProviderConfigurations)).toContain(
        "AWSServiceRoleForMarketplaceAgenticCommerce",
      );

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("first"));
      expect(unchanged.resources.Billing?.action).toBe("noop");
      expect(unchanged.resources.AwsBilling?.action).toBe("noop");

      // Another description is stored on the same connector.
      const second = yield* stack.deploy(program("second"));
      expect(second.connector.paymentConnectorId).toBe(first.connector.paymentConnectorId);
      const changed = yield* control.getPaymentConnector({
        paymentManagerId: first.payments.paymentManagerId,
        paymentConnectorId: first.connector.paymentConnectorId,
      });
      expect(changed.description).toBe("second");
      expect(second.billing.paymentConnectorId).toBe(first.billing.paymentConnectorId);
      expect(
        (yield* control.getPaymentConnector({
          paymentManagerId: first.payments.paymentManagerId,
          paymentConnectorId: first.billing.paymentConnectorId,
        })).description,
      ).toBe("second");

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getPaymentManager({ paymentManagerId: first.payments.paymentManagerId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags, exclusive: paymentManagerLock },
);

test.provider(
  "a consent portal is declared for a gateway, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Effect.gen(function* () {
          const gatewayRole = yield* serviceRole("PortalGatewayRole", ["lambda:InvokeFunction"]);
          // A portal's gateway signs its callers in with a public identity
          // provider, and the portal signs people in with the same one.
          const pool = yield* UserPool("PortalPool", {});
          const client = yield* UserPoolClient("PortalClient", {
            userPoolId: pool.userPoolId,
            generateSecret: true,
          });
          // The pool's region is the first part of its id.
          const discoveryUrl = Output.map(
            pool.userPoolId,
            (id) =>
              `https://cognito-idp.${id.split("_")[0]}.amazonaws.com/${id}/.well-known/openid-configuration`,
          );
          const gateway = yield* Gateway("PortalGateway", {
            roleArn: gatewayRole.roleArn,
            authorizerType: "CUSTOM_JWT",
            authorizerConfiguration: {
              customJWTAuthorizer: {
                discoveryUrl,
                allowedClients: [Output.map(client.clientId, Redacted.value)],
              },
            },
          });
          const login = yield* OAuth2CredentialProvider("PortalLogin", {
            credentialProviderVendor: "CustomOauth2",
            oauth2ProviderConfigInput: {
              customOauth2ProviderConfig: {
                oauthDiscovery: { discoveryUrl },
                clientId: Output.map(client.clientId, Redacted.value),
                clientSecret: client.clientSecret,
              },
            },
          });
          const role = yield* serviceRole("PortalRole", ["bedrock-agentcore:*"]);
          const portal = yield* ConsentPortal("Connect", {
            description,
            executionRoleArn: role.roleArn,
            idpConfig: { credentialProviderArn: login.credentialProviderArn, scopes: ["openid"] },
            sources: [{ type: "agentcore-gateway", identifier: gateway.gatewayId }],
          });
          return { portal };
        });

      const first = yield* stack.deploy(program("first"));
      expect(first.portal.consentPortalArn).toContain(first.portal.consentPortalId);
      expect(first.portal.status).toBe("ACTIVE");
      expect(
        (yield* control.getConsentPortal({ consentPortalIdentifier: first.portal.consentPortalId }))
          .description,
      ).toBe("first");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("first"));
      expect(unchanged.resources.Connect?.action).toBe("noop");

      // Another description is stored on the same portal.
      const second = yield* stack.deploy(program("second"));
      expect(second.portal.consentPortalId).toBe(first.portal.consentPortalId);
      expect(
        (yield* control.getConsentPortal({ consentPortalIdentifier: first.portal.consentPortalId }))
          .description,
      ).toBe("second");

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getConsentPortal({ consentPortalIdentifier: first.portal.consentPortalId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags },
);

test.provider(
  "a capacity provider is declared, its description changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // The account's default VPC: no network is made for this.
      const network = yield* getDefaultVpcNetwork;

      const program = (description: string) =>
        Effect.gen(function* () {
          const operator = yield* serviceRole("CapacityOperatorRole", [
            "ec2:*",
            "autoscaling:*",
            "events:*",
            "sqs:*",
            "logs:*",
            "iam:PassRole",
            "iam:CreateServiceLinkedRole",
            "ssm:GetParameters",
          ]);
          return yield* CapacityProvider("Capacity", {
            description,
            permissionsConfiguration: { capacityProviderOperatorRoleArn: operator.roleArn },
            computeConfiguration: {
              ec2Configuration: {
                launchTemplateSource: {
                  launchParameters: {
                    operatingSystem: "LINUX_ARM64",
                    instanceRequirements: { allowedInstanceTypes: ["m7g.large"] },
                  },
                },
                vpcConfiguration: {
                  subnets: [...network.subnetIds],
                  securityGroups: [network.defaultSecurityGroupId],
                },
              },
            },
          });
        });

      const first = yield* stack.deploy(program("first"));
      expect(first.capacityProviderArn).toContain(first.capacityProviderId);
      expect(first.status).toBe("READY");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("first"));
      expect(unchanged.resources.Capacity?.action).toBe("noop");

      // Another description is stored on the same capacity provider.
      const second = yield* stack.deploy(program("second"));
      expect(second.capacityProviderId).toBe(first.capacityProviderId);
      const stored = yield* control.getCapacityProvider({
        capacityProviderId: first.capacityProviderId,
      });
      const description = stored.description;
      expect(Redacted.isRedacted(description) ? Redacted.value(description) : description).toBe(
        "second",
      );

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getCapacityProvider({ capacityProviderId: first.capacityProviderId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 900_000, tags },
);
