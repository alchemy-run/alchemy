import {
  declaredSecurityGroupRuleIds,
  SecurityGroupRule,
} from "@alchemy.run/aws/EC2/SecurityGroupRule";
import { Providers } from "@alchemy.run/aws/Providers";
import { expect, test } from "@alchemy.run/test";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Stack } from "alchemy/Stack";
import { InMemoryService, State } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const Other = Resource<Resource<"Test.Other", {}, {}>>("Test.Other");
const lifecycle = {
  reconcile: () => Effect.die("unexpected apply"),
  delete: () => Effect.die("unexpected delete"),
};

/** The rule ids a stack owns on `sg-example`, and the state rows read to find them. */
const ownership = (options: { standaloneRule: boolean }) =>
  Effect.gen(function* () {
    yield* Other("Unrelated", {});
    const rule = { groupId: "sg-example", type: "ingress", ipProtocol: "-1" } as const;
    if (options.standaloneRule) yield* SecurityGroupRule("Rule", rule);
    const state = yield* InMemoryService({
      test: {
        unit: {
          Rule: {
            resourceType: "AWS.EC2.SecurityGroupRule",
            namespace: undefined,
            fqn: "Rule",
            logicalId: "Rule",
            instanceId: "rule",
            providerVersion: 0,
            status: "created",
            downstream: [],
            bindings: [],
            props: rule,
            attr: { groupId: "sg-example", securityGroupRuleId: "sgr-example" },
          },
        },
      },
    });
    const reads: string[] = [];
    const ids = yield* declaredSecurityGroupRuleIds("sg-example").pipe(
      Effect.provideService(
        State,
        Effect.succeed({
          ...state,
          get: (request) => {
            reads.push(request.fqn);
            return state.get(request);
          },
        }),
      ),
    );
    return { ids: [...ids], reads };
  }).pipe(
    Effect.provideService(Stack, {
      name: "test",
      stage: "unit",
      resources: {},
      bindings: {},
      actions: {},
    }),
    Effect.provide(Provider.succeed(Other, lifecycle)),
    Effect.provide(
      Layer.effect(Providers, Provider.collection([SecurityGroupRule])).pipe(
        Layer.provide(Provider.succeed(SecurityGroupRule, lifecycle)),
      ),
    ),
  );

test(
  "a stack without standalone security group rules reads no state for ownership",
  async () => {
    const { ids, reads } = await Effect.runPromise(ownership({ standaloneRule: false }));
    expect(ids).toEqual([]);
    expect(reads).toEqual([]);
  },
  { tags: ["provider:aws", "provider:aws:ec2", "unit"] },
);

test(
  "a declared standalone security group rule stays owned",
  async () => {
    const { ids } = await Effect.runPromise(ownership({ standaloneRule: true }));
    expect(ids).toEqual(["sgr-example"]);
  },
  { tags: ["provider:aws", "provider:aws:ec2", "unit"] },
);
