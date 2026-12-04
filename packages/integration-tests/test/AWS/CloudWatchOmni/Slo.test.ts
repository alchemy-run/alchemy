import * as AWS from "@alchemy.run/aws";
import { Domain, Slo, Space } from "@alchemy.run/aws/CloudWatchOmni";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudwatch from "@distilled.cloud/aws/cloudwatch";
import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import SloFunctionLive, { CloudWatchOmniSloTestFunction } from "./fixtures/slo-handler.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:cloudwatchomni", "live"];

const readTags = (resourceArn: string) =>
  cloudwatch
    .listTagsForResource({ ResourceARN: resourceArn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

class StillExists extends Data.TaggedError("StillExists")<{ readonly what: string }> {}

const query = (expression: string): omni.AlertRuleQuery => ({ language: "PROMQL", expression });

const program = (props: {
  description: string;
  target: number;
  tags: Record<string, string>;
  withoutSlo?: boolean;
}) =>
  Effect.gen(function* () {
    const { accountId } = yield* AWSEnvironment.current;
    // The space operator role, with the trust policy the service documents.
    const role = yield* AWS.IAM.Role("SpaceOperator", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "cloudwatch.amazonaws.com" },
            Action: ["sts:AssumeRole", "sts:TagSession", "sts:SetSourceIdentity", "sts:SetContext"],
            Condition: { StringEquals: { "aws:SourceAccount": accountId } },
          },
        ],
      },
      managedPolicyArns: ["arn:aws:iam::aws:policy/CloudWatchOmniSpaceAccessPolicy"],
    });
    const domain = yield* Domain("Domain", { tags: props.tags });
    const space = yield* Space("Space", {
      domainId: domain.domainId,
      dataAccessRoleArn: role.roleArn,
      tags: props.tags,
    });
    if (props.withoutSlo) return { domain, space, slo: undefined };
    const slo = yield* Slo("Availability", {
      spaceId: space.spaceId,
      description: props.description,
      serviceAttributes: {
        serviceName: "alchemy-test-checkout",
        deploymentEnvironmentName: "test",
      },
      sli: {
        events: {
          good: query('sum(rate(http_server_requests_total{status!~"5.."}[$__interval]))'),
          total: query("sum(rate(http_server_requests_total[$__interval]))"),
        },
      },
      objective: {
        target: props.target,
        timeWindow: { rolling: { days: 7 } },
      },
      tags: props.tags,
    });
    return { domain, space, slo };
  });

// An account has at most one account domain, so every suite that creates
// one takes this label.
test.provider(
  "create, update in place and destroy a domain, a space and an SLO",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // CREATE — engine-generated deterministic names.
      const created = program({
        description: "alchemy cloudwatch omni test slo",
        target: 99,
        tags: { fixture: "cloudwatch-omni-slo" },
      });
      const deployed = yield* stack.deploy(created);
      const { domain, space } = deployed;
      const slo = deployed.slo!;

      // Out-of-band verification via distilled.
      const observedDomain = yield* omni
        .getDomain({ domainId: domain.domainId })
        .pipe(Effect.map((r) => r.domain));
      expect(observedDomain.name).toBe(domain.domainName);
      expect(observedDomain.identityProviders).toEqual(["IAM"]);
      expect((yield* readTags(domain.domainArn))["alchemy::id"]).toBe("Domain");

      const observedSpace = yield* omni
        .getSpace({ spaceId: space.spaceId })
        .pipe(Effect.map((r) => r.space));
      expect(observedSpace.name).toBe(space.spaceName);
      expect(observedSpace.domainArn).toBe(domain.domainArn);
      expect((yield* readTags(space.spaceArn))["alchemy::id"]).toBe("Space");

      const observedSlo = yield* omni
        .getOmniSlo({ spaceId: space.spaceId, sloId: slo.sloId })
        .pipe(Effect.map((r) => r.slo));
      expect(observedSlo.name).toBe(slo.sloName);
      expect(observedSlo.sloArn).toBe(slo.sloArn);
      expect(observedSlo.description).toBe("alchemy cloudwatch omni test slo");
      expect(observedSlo.objective.target).toBe(99);
      expect(observedSlo.serviceAttributes?.serviceName).toBe("alchemy-test-checkout");
      const sloTags = yield* readTags(slo.sloArn);
      expect(sloTags.fixture).toBe("cloudwatch-omni-slo");
      expect(sloTags["alchemy::id"]).toBe("Availability");

      // An unchanged redeploy plans no update.
      const unchanged = yield* stack.plan(created);
      expect(unchanged.resources.Domain?.action).toBe("noop");
      expect(unchanged.resources.Space?.action).toBe("noop");
      expect(unchanged.resources.Availability?.action).toBe("noop");

      // UPDATE IN PLACE — new description, target and tag; the SLI, which
      // would start a new revision, is left alone.
      const { slo: updated } = yield* stack.deploy(
        program({
          description: "alchemy cloudwatch omni test slo (updated)",
          target: 99.5,
          tags: { fixture: "cloudwatch-omni-slo", updated: "true" },
        }),
      );

      expect(updated?.sloId).toBe(slo.sloId);
      const observedUpdated = yield* omni
        .getOmniSlo({ spaceId: space.spaceId, sloId: slo.sloId })
        .pipe(Effect.map((r) => r.slo));
      expect(observedUpdated.description).toBe("alchemy cloudwatch omni test slo (updated)");
      expect(observedUpdated.objective.target).toBe(99.5);
      expect(observedUpdated.name).toBe(slo.sloName);
      expect(observedUpdated.revision).toBe(observedSlo.revision);
      expect((yield* readTags(slo.sloArn)).updated).toBe("true");
      expect((yield* readTags(space.spaceArn)).updated).toBe("true");
      expect((yield* readTags(domain.domainArn)).updated).toBe("true");

      // REMOVE THE SLO — its space stays, so the read can tell it is gone.
      yield* stack.deploy(
        program({
          description: "",
          target: 99.5,
          tags: { fixture: "cloudwatch-omni-slo", updated: "true" },
          withoutSlo: true,
        }),
      );
      yield* omni.getOmniSlo({ spaceId: space.spaceId, sloId: slo.sloId }).pipe(
        Effect.flatMap(() => Effect.fail(new StillExists({ what: "slo" }))),
        Effect.catchTag("ResourceNotFoundException", () => Effect.void),
        Effect.retry({
          while: (e) => e._tag === "StillExists",
          schedule: Schedule.spaced("2 seconds"),
          times: 10,
        }),
      );

      // DESTROY — and verify the space and the domain are gone out-of-band.
      yield* stack.destroy();
      // A space that is gone answers AccessDeniedException to GetSpace, so
      // its absence is read from the account's listing.
      const spaces = yield* omni.listSpaces({});
      expect(spaces.items.map((item) => item.spaceId)).not.toContain(space.spaceId);
      yield* omni.getDomain({ domainId: domain.domainId }).pipe(
        Effect.flatMap(() => Effect.fail(new StillExists({ what: "domain" }))),
        Effect.catchTag("ResourceNotFoundException", () => Effect.void),
        Effect.retry({
          while: (e) => e._tag === "StillExists",
          schedule: Schedule.spaced("2 seconds"),
          times: 10,
        }),
      );
    }),
  { tags, timeout: 180_000, exclusive: "aws:cloudwatchomni-domain" },
);

class NotReady extends Data.TaggedError("NotReady")<{
  readonly status: number;
  readonly body: string;
}> {}

// The function URL takes a few seconds to serve, and the fixture answers 503
// while the fresh role's grants propagate. A 4xx carries the fixture's own
// error and fails at once.
const getJson = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.timeout("20 seconds"),
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : response.text.pipe(
            Effect.flatMap((body) => Effect.fail(new NotReady({ status: response.status, body }))),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag !== "NotReady" || e.status >= 500 || e.status === 403,
      schedule: Schedule.spaced("3 seconds"),
      times: 30,
    }),
    Effect.map((json) => json as any),
  );

test.provider(
  "GetOmniSlo, BatchGetOmniSloReport and ListOmniSlos read the bound SLO from a Lambda function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { functionUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* CloudWatchOmniSloTestFunction;
        }).pipe(Effect.provide(SloFunctionLive)),
      );
      expect(functionUrl).toBeTruthy();
      const baseUrl = functionUrl!.replace(/\/+$/, "");

      const bindings = yield* getJson(`${baseUrl}/bindings`);
      expect(bindings.bound).toEqual(["getSlo", "getReport", "listSlos"]);

      // GetOmniSlo — the bound SLO, with its space and ID injected.
      const slo = yield* getJson(`${baseUrl}/slo`);
      expect(slo.sloId).toMatch(/^[0-9a-f]{32}$/);
      expect(slo.target).toBe(99);

      // BatchGetOmniSloReport — narrowed to the one bound SLO. A new SLO
      // with no telemetry reports NODATA.
      const report = yield* getJson(`${baseUrl}/report`);
      expect(report.sloIds).toEqual([slo.sloId]);
      expect(report.states).toEqual(["NODATA"]);
      expect(report.errors).toBe(0);

      // ListOmniSlos — the bound space holds exactly the fixture's SLO.
      const listed = yield* getJson(`${baseUrl}/slos`);
      expect(listed.sloIds).toEqual([slo.sloId]);

      yield* stack.destroy();
      const domains = yield* omni.listDomains({});
      expect(domains.items).toEqual([]);
    }),
  {
    tags: [...tags, "provider:aws:lambda"],
    timeout: 240_000,
    exclusive: "aws:cloudwatchomni-domain",
  },
);
