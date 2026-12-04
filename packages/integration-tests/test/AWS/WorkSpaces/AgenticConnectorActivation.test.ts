import * as AWS from "@alchemy.run/aws";
import { AgenticAccountSetup, AgenticConnectorActivation } from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// Account setup and its IAM role are one per account, so the suites that
// declare them take turns (the `exclusive` label on each test).

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

const activationStatus = (agenticConnectorId: string) =>
  workspaces.batchGetAgenticConnector({ AgenticConnectorIds: [agenticConnectorId] }).pipe(
    Effect.map((r) => r.Connectors[0]?.ActivationStatus),
    inRegion,
  );

// A connector no other WorkSpaces suite activates.
const connectorId = "wsacn-asana";

describe(
  "AWS.WorkSpaces.AgenticConnectorActivation",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "activates a connector after setup and deactivates it on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = Effect.gen(function* () {
            const setup = yield* AgenticAccountSetup("Setup", { region });
            const connector = yield* AgenticConnectorActivation("Connector", {
              agenticConnectorId: connectorId,
              region: setup.region,
            });
            return {
              agenticConnectorId: connector.agenticConnectorId,
              connectorName: connector.connectorName,
              serverType: connector.serverType,
              authType: connector.authType,
            };
          });

          const created = yield* stack.deploy(program);
          expect(created).toEqual({
            agenticConnectorId: connectorId,
            connectorName: "asana",
            serverType: "HOSTED",
            authType: "OAUTH",
          });

          // Out-of-band verification via distilled.
          expect(yield* activationStatus(connectorId)).toEqual("ACTIVATED");

          // An unchanged program plans nothing.
          expect((yield* stack.plan(program)).resources.Connector).toMatchObject({
            action: "noop",
          });

          yield* stack.destroy();
          expect(yield* activationStatus(connectorId)).toEqual("DEACTIVATED");
        }),
      { timeout: 240_000, exclusive: "aws:workspaces-agentic-setup" },
    );
  },
);
