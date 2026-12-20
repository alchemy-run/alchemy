import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import {
  decodeFunctionPolicy,
  functionUrlGrants,
  functionUrlPermissionChange,
} from "../../../../aws/src/internal/FunctionUrlPermissions.ts";

const arn = "arn:aws:lambda:us-east-1:123456789012:function:example:live";
const access = {
  Sid: "FunctionURLAllowPublicAccess",
  Effect: "Allow",
  Principal: "*",
  Resource: arn,
  Action: "lambda:InvokeFunctionUrl",
  Condition: { StringEquals: { "lambda:FunctionUrlAuthType": "NONE" } },
};
const invoke = {
  ...access,
  Sid: "FunctionURLAllowPublicInvoke",
  Action: "lambda:InvokeFunction",
  Condition: { Bool: { "lambda:InvokedViaFunctionUrl": "true" } },
};
const unrelated = { ...invoke, Sid: "Other" };

const changes = (Statement: unknown, publicArn: string | undefined, RevisionId = "r1") => {
  const policy = Effect.runSync(
    decodeFunctionPolicy({ Policy: JSON.stringify({ Statement }), RevisionId }),
  );
  return functionUrlGrants.flatMap(
    (grant) => functionUrlPermissionChange(grant, policy, publicArn) ?? [],
  );
};

describe(
  "Function URL permissions",
  { tags: ["unit", "provider:aws", "provider:aws:lambda"] },
  () => {
    it("adds only the missing grant and leaves a matching policy untouched", () => {
      expect(changes(invoke, arn)).toEqual([
        {
          remove: undefined,
          add: {
            StatementId: access.Sid,
            Action: access.Action,
            Principal: "*",
            FunctionUrlAuthType: "NONE",
          },
        },
      ]);
      expect(changes([access, invoke, unrelated], arn)).toEqual([]);
    });

    it("replaces a grant scoped to another alias or constrained by extra conditions", () => {
      for (const drift of [
        { Resource: arn.replace(":live", ":old") },
        {
          Condition: { ...invoke.Condition, StringEquals: { "aws:SourceAccount": "123456789012" } },
        },
      ]) {
        expect(changes([access, { ...invoke, ...drift }, unrelated], arn)).toEqual([
          {
            remove: { StatementId: invoke.Sid, RevisionId: "r1" },
            add: {
              StatementId: invoke.Sid,
              Action: invoke.Action,
              Principal: "*",
              InvokedViaFunctionUrl: true,
            },
          },
        ]);
      }
    });

    it("ties removal to the observed revision and skips a concurrently repaired grant", () => {
      const drift = { ...access, Principal: "arn:aws:iam::123456789012:root" };
      expect(changes([drift, invoke], arn, "old")[0]?.remove).toEqual({
        StatementId: access.Sid,
        RevisionId: "old",
      });
      expect(changes([access, invoke], arn, "new")).toEqual([]);
    });

    it("revokes only managed grants when the URL is private or removed", () => {
      expect(changes([access, invoke, unrelated], undefined)).toEqual([
        { remove: { StatementId: access.Sid, RevisionId: "r1" }, add: undefined },
        { remove: { StatementId: invoke.Sid, RevisionId: "r1" }, add: undefined },
      ]);
    });
  },
);
