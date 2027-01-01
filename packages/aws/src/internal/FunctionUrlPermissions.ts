import { deepEqual } from "alchemy/Diff";
import * as Schema from "effect/Schema";

export const functionUrlGrants = [
  {
    request: {
      StatementId: "FunctionURLAllowPublicAccess",
      Action: "lambda:InvokeFunctionUrl",
      FunctionUrlAuthType: "NONE",
    },
    condition: { StringEquals: { "lambda:FunctionUrlAuthType": "NONE" } },
  },
  {
    request: {
      StatementId: "FunctionURLAllowPublicInvoke",
      Action: "lambda:InvokeFunction",
      InvokedViaFunctionUrl: true,
    },
    condition: { Bool: { "lambda:InvokedViaFunctionUrl": "true" } },
  },
] as const;

const FunctionPolicy = Schema.Struct({
  Policy: Schema.Struct({
    Statement: Schema.ArrayEnsure(Schema.Record(Schema.String, Schema.Unknown)),
  }).pipe(Schema.fromJsonString),
  RevisionId: Schema.optional(Schema.String),
});

export const decodeFunctionPolicy = Schema.decodeUnknownEffect(FunctionPolicy);

export const functionUrlPermissionChange = (
  { request, condition }: (typeof functionUrlGrants)[number],
  policy: typeof FunctionPolicy.Type | undefined,
  publicArn: string | undefined,
) => {
  const current = policy?.Policy.Statement.find(
    (statement) => statement.Sid === request.StatementId,
  );
  if (!current && !publicArn) return;
  if (
    publicArn &&
    deepEqual(current, {
      Sid: request.StatementId,
      Effect: "Allow",
      Principal: "*",
      Action: request.Action,
      Resource: publicArn,
      Condition: condition,
    })
  )
    return;

  return {
    remove: current
      ? { StatementId: request.StatementId, RevisionId: policy?.RevisionId }
      : undefined,
    add: publicArn ? { ...request, Principal: "*" } : undefined,
  };
};
