import * as Depot from "@alchemy.run/depot";
import * as Test from "@alchemy.run/test/Alchemy";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const token = process.env.DEPOT_TEST_TOKEN;
const organizationId = process.env.DEPOT_TEST_ORG_ID;

export const enabled = Boolean(token && organizationId);
export const runtime = Layer.succeed(RuntimeContext, {
  Type: "Test",
  id: "DepotBindings",
  env: {},
  get: () => Effect.undefined,
  set: (key) => Effect.succeed(key),
});
export const { test } = Test.make({
  providers: Depot.providers().pipe(
    Layer.provide(Depot.fromToken(Redacted.make(token ?? ""), organizationId)),
  ),
});
