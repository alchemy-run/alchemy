import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
import * as IAM from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "slo-handler.ts");

const query = (expression: string): omni.AlertRuleQuery => ({ language: "PROMQL", expression });

export class CloudWatchOmniSloTestFunction extends Lambda.Function<Lambda.Function>()(
  "CloudWatchOmniSloTestFunction",
) {}

export default CloudWatchOmniSloTestFunction.make(
  {
    main,
    functionUrl: true,
  },
  Effect.gen(function* () {
    const domain = yield* CloudWatchOmni.Domain("BindingsDomain", {});
    // The space operator role, with the trust policy the service documents.
    // The account is read from the domain's ARN because the deploy's AWS
    // environment is not available when this effect re-runs at Lambda init.
    const role = yield* IAM.Role("BindingsSpaceOperator", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "cloudwatch.amazonaws.com" },
            Action: ["sts:AssumeRole", "sts:TagSession", "sts:SetSourceIdentity", "sts:SetContext"],
            Condition: {
              StringEquals: {
                "aws:SourceAccount": Output.map(domain.domainArn, (arn) => arn.split(":")[4]!),
              },
            },
          },
        ],
      },
      managedPolicyArns: ["arn:aws:iam::aws:policy/CloudWatchOmniSpaceAccessPolicy"],
    });
    const space = yield* CloudWatchOmni.Space("BindingsSpace", {
      domainId: domain.domainId,
      dataAccessRoleArn: role.roleArn,
    });
    const slo = yield* CloudWatchOmni.Slo("BindingsSlo", {
      spaceId: space.spaceId,
      description: "alchemy cloudwatch omni bindings fixture",
      serviceAttributes: { serviceName: "alchemy-test-bindings" },
      sli: {
        events: {
          good: query('sum(rate(http_server_requests_total{status!~"5.."}[$__interval]))'),
          total: query("sum(rate(http_server_requests_total[$__interval]))"),
        },
      },
      objective: { target: 99, timeWindow: { rolling: { days: 7 } } },
    });

    const getSlo = yield* CloudWatchOmni.GetOmniSlo(slo);
    const getReport = yield* CloudWatchOmni.BatchGetOmniSloReport(slo);
    const listSlos = yield* CloudWatchOmni.ListOmniSlos(space);

    const bound = { getSlo, getReport, listSlos };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const pathname = new URL(request.originalUrl).pathname;

        if (request.method === "GET" && pathname === "/bindings") {
          return yield* HttpServerResponse.json({ bound: Object.keys(bound) });
        }

        if (request.method === "GET" && pathname === "/slo") {
          const result = yield* getSlo();
          return yield* HttpServerResponse.json({
            sloId: result.slo.sloId,
            name: result.slo.name,
            target: result.slo.objective.target,
          });
        }

        if (request.method === "GET" && pathname === "/report") {
          const result = yield* getReport({ burnRate: { windowMinutes: 60 } });
          return yield* HttpServerResponse.json({
            sloIds: result.reports.map((report) => report.sloId),
            states: result.reports.map((report) => report.state.value),
            errors: result.errors.length,
          });
        }

        if (request.method === "GET" && pathname === "/slos") {
          const result = yield* listSlos({});
          return yield* HttpServerResponse.json({
            sloIds: result.items.map((item) => item.sloId),
          });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(
        // A grant that is still propagating answers 503, which the test
        // retries; any other failure answers 400 with the error.
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: error._tag, message: "message" in error ? error.message : undefined },
            { status: error._tag === "AccessDeniedException" ? 503 : 400 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        CloudWatchOmni.GetOmniSloHttp,
        CloudWatchOmni.BatchGetOmniSloReportHttp,
        CloudWatchOmni.ListOmniSlosHttp,
      ),
    ),
  ),
);
