import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { PolicyStatement } from "../IAM/Policy.ts";

/**
 * The IAM a role needs to start, read, stop and signal the durable executions
 * of one function.
 *
 * A durable execution's ARN is
 * `<functionArn>:<version>/durable-execution/<name>/<id>`, where the version is
 * a number or `$LATEST`, so `<functionArn>:*` covers all of the function's
 * executions and no other function's. Invoking and listing authorize on the
 * function itself, with or without a qualifier.
 */
export const durableExecutionStatements = (
  functionArn: Output.Output<string, never>,
): Input<PolicyStatement>[] => [
  {
    Effect: "Allow",
    Action: ["lambda:InvokeFunction", "lambda:ListDurableExecutionsByFunction"],
    Resource: [functionArn, Output.interpolate`${functionArn}:*`],
  },
  {
    Effect: "Allow",
    Action: [
      "lambda:GetDurableExecution",
      "lambda:GetDurableExecutionHistory",
      "lambda:StopDurableExecution",
      "lambda:SendDurableExecutionCallbackSuccess",
      "lambda:SendDurableExecutionCallbackFailure",
    ],
    Resource: [Output.interpolate`${functionArn}:*`],
  },
];
