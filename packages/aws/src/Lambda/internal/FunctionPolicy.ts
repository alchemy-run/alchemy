import type { ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { compactPolicyStatements } from "../../IAM/common.ts";
import type { PolicyStatement } from "../../IAM/Policy.ts";
import { partitionOf } from "../../Partition.ts";

/**
 * IAM's quota on a role's inline policies, counted across all of them: the
 * binding policy and the log-group guard share it.
 */
export const LambdaRolePolicyMaxBytes = 10_240;

/**
 * The execution role's inline policies exceed IAM's 10,240-byte quota even
 * after compaction. Raised before any IAM write, so the role is unchanged.
 */
export class LambdaRolePolicyTooLarge extends Data.TaggedError("LambdaRolePolicyTooLarge")<{
  roleName: string;
  sizeBytes: number;
  limitBytes: number;
}> {
  override get message() {
    return `Lambda execution role ${this.roleName} needs ${this.sizeBytes} bytes of inline policy after compaction (including its log-group guard); IAM allows ${this.limitBytes}. Bind fewer resources to this function, or grant broader resources (e.g. a prefix wildcard) in one binding.`;
  }
}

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

/**
 * Render the binding policy compacted, and check it and the log-group guard
 * against the execution role's aggregate inline-policy budget.
 * @internal
 */
export const renderFunctionPolicy = Effect.fn(function* (
  roleName: string,
  statements: readonly PolicyStatement[],
  guard: string,
) {
  const compacted = compactPolicyStatements(statements);
  const document =
    compacted.length === 0
      ? undefined
      : JSON.stringify({ Version: "2012-10-17", Statement: compacted });
  const sizeBytes = yield* Effect.sync(
    () => new TextEncoder().encode((document ?? "") + guard).byteLength,
  );
  if (sizeBytes > LambdaRolePolicyMaxBytes) {
    return yield* new LambdaRolePolicyTooLarge({
      roleName,
      sizeBytes,
      limitBytes: LambdaRolePolicyMaxBytes,
    });
  }
  return { document, sizeBytes };
});
