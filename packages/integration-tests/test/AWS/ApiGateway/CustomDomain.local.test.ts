/**
 * `AWS.ApiGateway.CustomDomain` under `alchemy dev`: the composite only
 * declares resources, so every one of them lands in the emulator and nothing
 * resolves the AWS environment while the stack program is built.
 */
import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers(), dev: true });

const ZONE = "rest-domain.test";
const NAME = `api.${ZONE}`;

test.provider(
  "declares the domain, mapping, certificate and alias in the emulator",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const zone = yield* AWS.Route53.HostedZone("Zone", { name: ZONE, forceDestroy: true });
          const api = yield* AWS.ApiGateway.RestApi("Api", {
            endpointConfiguration: { types: ["REGIONAL"] },
          });
          yield* AWS.ApiGateway.Method("RootGet", {
            restApi: api,
            httpMethod: "GET",
            authorizationType: "NONE",
            integration: {
              type: "MOCK",
              requestTemplates: { "application/json": '{"statusCode": 200}' },
            },
          });
          const deployment = yield* AWS.ApiGateway.Deployment("Deployment", { restApi: api });
          const stage = yield* AWS.ApiGateway.Stage("Stage", {
            restApi: api,
            stageName: "test",
            deploymentId: deployment.deploymentId,
          });
          const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
            stage,
            name: NAME,
            hostedZoneId: zone.hostedZoneId,
            basePath: "v1",
          });
          return {
            url: domain.url,
            target: domain.target,
            certificateArn: domain.certificateArn,
            restApiId: api.restApiId,
            mappedApi: domain.mapping.restApiId,
          };
        }),
      );

      expect(deployed.url).toBe(`https://${NAME}/v1`);
      expect(deployed.mappedApi).toBe(deployed.restApiId);
      // The emulator's dummy account: no cloud call ran.
      expect(deployed.certificateArn).toContain(":000000000000:");
      expect(deployed.target).toBeTruthy();

      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:apigateway", "provider:aws:acm", "local"],
    timeout: 300_000,
  },
);
