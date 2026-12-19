import type { ResourceBinding } from "alchemy/Resource";
import type { PolicyStatement } from "../../IAM/Policy.ts";
import { partitionOf } from "../../Partition.ts";

/**
 * What the function's role needs to deliver async invocation records to a
 * destination: Lambda sends them as the role, so without these a configured
 * `OnFailure` queue silently receives nothing.
 */
const destinationStatements = (arn: string): PolicyStatement[] => {
  const service = arn.split(":")[2];
  switch (service) {
    case "sqs":
      return [{ Effect: "Allow", Action: ["sqs:SendMessage"], Resource: [arn] }];
    case "sns":
      return [{ Effect: "Allow", Action: ["sns:Publish"], Resource: [arn] }];
    case "lambda":
      return [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: [arn] }];
    case "events":
      return [{ Effect: "Allow", Action: ["events:PutEvents"], Resource: [arn] }];
    case "s3":
      return [
        { Effect: "Allow", Action: ["s3:ListBucket"], Resource: [arn] },
        { Effect: "Allow", Action: ["s3:PutObject"], Resource: [`${arn}/*`] },
      ];
    default:
      return [];
  }
};

/**
 * Every grant the execution role's inline policy holds: the active bindings'
 * statements, any extra Alchemy-owned statements, and the destination grants.
 * @internal
 */
export const functionPolicyStatements = (
  bindings: readonly (ResourceBinding<{ policyStatements?: PolicyStatement[] }> & {
    action?: string;
  })[],
  destinations: readonly string[],
  extra: readonly PolicyStatement[] = [],
): PolicyStatement[] => [
  ...bindings
    .filter((binding) => binding.action !== "delete")
    .flatMap((binding) => binding.data?.policyStatements ?? []),
  ...extra,
  ...destinations.flatMap(destinationStatements),
];

/** The inline policy keeping the role from creating the function's log group. */
export const functionLogGroupGuard = (region: string, accountId: string, functionName: string) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Deny",
        Action: "logs:CreateLogGroup",
        Resource: `arn:${partitionOf(region)}:logs:${region}:${accountId}:log-group:/aws/lambda/${functionName}:*`,
      },
    ],
  });
