import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import FlowsAction, { BindingsFlow } from "./fixtures/flows-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

const Stack = Alchemy.Stack(
  "Auth0FlowBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("Flows", ["flows"]);
    yield* BindingsFlow;
    yield* FlowsAction;
    return {
      domain: apps.flows.domain,
      audience: api.identifier,
      flows: { clientId: apps.flows.clientId, clientSecret: apps.flows.clientSecret },
    };
  }),
);

/** The batch's whole life (see `runBatch`): two applications, the scenario's and the Action's. */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const flows = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.flows.clientId,
          clientSecret: out.flows.clientSecret,
        });
        return { flows };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 180_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

describe("Auth0 flow execution bindings", { tags }, () => {
  test(
    "the flows scenario ran",
    Effect.gen(function* () {
      const { flows } = yield* fixture;
      expect(flows.error).toBeUndefined();
    }),
  );

  describe("ListFlowExecutions", () => {
    test(
      "lists the bound flow's executions (none: no form runs it)",
      Effect.gen(function* () {
        const { flows } = yield* fixture;
        expect(flows.result?.listed).toEqual(0);
      }),
    );
  });

  describe("GetFlowExecution", () => {
    test(
      "reaches Auth0, which refuses an execution ID it doesn't know (BadRequest)",
      Effect.gen(function* () {
        const { flows } = yield* fixture;
        expect(flows.result?.read).toEqual("BadRequest");
      }),
    );
  });

  describe("DeleteFlowExecution", () => {
    test(
      "reaches Auth0, which refuses an execution ID it doesn't know (BadRequest)",
      Effect.gen(function* () {
        const { flows } = yield* fixture;
        expect(flows.result?.deleted).toEqual("BadRequest");
      }),
    );
  });
});
