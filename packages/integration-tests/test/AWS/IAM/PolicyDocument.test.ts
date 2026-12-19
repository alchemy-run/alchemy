import type { IamAction } from "@alchemy.run/aws/IAM/actions.generated";
import {
  compactPolicyStatements,
  normalizePolicyDocument,
  policyDocumentsEqual,
  stringifyPolicyDocument,
  type PolicyDocument,
  type PolicyStatement,
  type ServiceControlPolicyDocument,
} from "@alchemy.run/aws/IAM/Policy";
import { describe, expect, it } from "@alchemy.run/test";

const document: PolicyDocument = {
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "ReadObjects",
      Effect: "Allow",
      Action: ["s3:GetObject", "s3:ListBucket"],
      Resource: ["arn:aws:s3:::my-bucket", "arn:aws:s3:::my-bucket/*"],
      Condition: { StringEquals: { "aws:PrincipalOrgID": "o-example" } },
    },
  ],
};

describe(
  "stringifyPolicyDocument",
  { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] },
  () => {
    it("round-trips through JSON.parse", () => {
      expect(JSON.parse(stringifyPolicyDocument(document))).toEqual(document);
    });
  },
);

describe(
  "normalizePolicyDocument",
  { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] },
  () => {
    it("makes two equivalent documents with different key order equal", () => {
      const reordered = {
        Statement: [
          {
            Condition: { StringEquals: { "aws:PrincipalOrgID": "o-example" } },
            Resource: ["arn:aws:s3:::my-bucket", "arn:aws:s3:::my-bucket/*"],
            Action: ["s3:GetObject", "s3:ListBucket"],
            Effect: "Allow",
            Sid: "ReadObjects",
          },
        ],
        Version: "2012-10-17",
      };
      expect(normalizePolicyDocument(reordered)).toBe(normalizePolicyDocument(document));
    });

    it("treats a JSON string and the equivalent object identically", () => {
      const json = JSON.stringify(document, null, 2);
      expect(normalizePolicyDocument(json)).toBe(normalizePolicyDocument(document));
    });

    it("handles the URL-encoded documents IAM returns", () => {
      const encoded = encodeURIComponent(JSON.stringify(document));
      expect(normalizePolicyDocument(encoded)).toBe(normalizePolicyDocument(document));
    });

    it("is deterministic for the same document", () => {
      expect(normalizePolicyDocument(document)).toBe(
        normalizePolicyDocument(JSON.parse(stringifyPolicyDocument(document))),
      );
    });

    it("returns unparseable strings unchanged so drift diffs still fire", () => {
      expect(normalizePolicyDocument("not-json{")).toBe("not-json{");
    });

    it("treats singleton arrays and scalars as equivalent (AWS collapses them)", () => {
      // The IAM grammar accepts `"x"` wherever `["x"]` is legal, and several
      // services (e.g. Secrets Manager `GetResourcePolicy`) return the scalar
      // form for a stored singleton array — the two must canonicalize equal or
      // every re-deploy spuriously re-puts the policy.
      const arrays: PolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { AWS: ["arn:aws:iam::123456789012:root"] },
            Action: ["secretsmanager:GetSecretValue"],
            Resource: "*",
          },
        ],
      };
      const scalars = {
        Version: "2012-10-17",
        Statement: {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::123456789012:root" },
          Action: "secretsmanager:GetSecretValue",
          Resource: "*",
        },
      };
      expect(normalizePolicyDocument(arrays)).toBe(normalizePolicyDocument(scalars));
      // Multi-element arrays are untouched (order still significant).
      expect(normalizePolicyDocument(document)).toContain(
        '"Action":["s3:GetObject","s3:ListBucket"]',
      );
    });
  },
);

describe(
  "policyDocumentsEqual",
  { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] },
  () => {
    const declared: PolicyDocument = {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: ["s3:ListBucket"], Resource: "*" }],
    };

    it("ignores key order and one-item lists written as scalars", () => {
      expect(
        policyDocumentsEqual(declared, {
          Statement: [{ Resource: ["*"], Action: ["s3:ListBucket"], Effect: "Allow" }],
          Version: "2012-10-17",
        }),
      ).toBe(true);
    });

    it("detects a changed value", () => {
      expect(
        policyDocumentsEqual(declared, {
          ...declared,
          Statement: [{ Effect: "Deny", Action: ["s3:ListBucket"], Resource: "*" }],
        }),
      ).toBe(false);
    });

    it("keeps the order of multi-value lists", () => {
      expect(
        policyDocumentsEqual(document, {
          ...document,
          Statement: [{ ...document.Statement[0], Action: ["s3:ListBucket", "s3:GetObject"] }],
        }),
      ).toBe(false);
    });
  },
);

describe("IamAction", { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] }, () => {
  it("accepts generated literals, wildcards, and arbitrary strings", () => {
    // Compile-time assertions: generated ops autocomplete, `service:*`
    // wildcards exist, and the `(string & {})` escape hatch never hard-breaks.
    const actions: IamAction[] = [
      "s3:GetObject",
      "iam:CreateRole",
      "states:StartExecution",
      "cloudwatch:PutMetricData",
      "dynamodb:*",
      "some-future-service:SomeUnknownAction",
    ];
    expect(actions).toHaveLength(6);

    // PolicyStatement.Action accepts both typed and plain-string arrays.
    const typed: PolicyDocument = {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: "*" }],
    };
    const plain: string[] = ["s3:GetObject"];
    const fromStrings: PolicyDocument = {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: plain, Resource: "*" }],
    };
    expect(typed.Statement).toHaveLength(1);
    expect(fromStrings.Statement).toHaveLength(1);
  });
});

describe(
  "ServiceControlPolicyDocument",
  { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] },
  () => {
    it("types the SCP-legal subset (no Principal) and normalizes like any doc", () => {
      const scp: ServiceControlPolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          { Sid: "AllowAll", Effect: "Allow", Action: ["*"], Resource: "*" },
          {
            Sid: "DenyLeaveOrg",
            Effect: "Deny",
            Action: ["organizations:LeaveOrganization"],
            Resource: "*",
            Condition: { StringNotEquals: { "aws:PrincipalOrgID": "o-example" } },
          },
        ],
      };
      const illegal: ServiceControlPolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Deny",
            Action: ["s3:*"],
            Resource: "*",
            // @ts-expect-error — SCP statements never carry a Principal
            Principal: { AWS: "*" },
          },
        ],
      };
      expect(illegal).toBeDefined();
      expect(normalizePolicyDocument(scp)).toBe(
        normalizePolicyDocument(JSON.parse(JSON.stringify(scp))),
      );
    });
  },
);

const grant = (
  Action: string[],
  Resource: string[],
  extra: Partial<PolicyStatement> = {},
): PolicyStatement => ({ Effect: "Allow", Action, Resource, ...extra });

const list = (value: string | readonly string[] | undefined): string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : [...value];

/**
 * Every granted `[effect, action, resource, condition]` tuple, order-insensitive.
 * Compaction may regroup tuples; it may not invent one.
 */
const permissionPairs = (statements: readonly PolicyStatement[]) =>
  [
    ...new Set(
      statements.flatMap((statement) =>
        list(statement.Action).flatMap((action) =>
          list(statement.Resource).map((resource) =>
            JSON.stringify([statement.Effect, action, resource, statement.Condition ?? null]),
          ),
        ),
      ),
    ),
  ].sort();

describe(
  "compactPolicyStatements",
  { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] },
  () => {
    it("removes exact duplicates and normalizes action and resource sets", () => {
      const statement = grant(["s3:GetObject", "s3:ListBucket"], ["bucket", "object"]);
      expect(
        compactPolicyStatements([
          statement,
          statement,
          grant(["s3:ListBucket", "s3:GetObject", "s3:GetObject"], ["object", "bucket"]),
        ]),
      ).toEqual([grant(["s3:GetObject", "s3:ListBucket"], ["bucket", "object"])]);
    });

    it("unions resources for equal actions, then actions for equal resources", () => {
      expect(
        compactPolicyStatements([
          grant(["read"], ["a"]),
          grant(["read"], ["b"]),
          grant(["write"], ["b", "a"]),
        ]),
      ).toEqual([grant(["read", "write"], ["a", "b"])]);
    });

    it("preserves every pair without widening into a Cartesian product", () => {
      const original = [
        grant(["read"], ["a"]),
        grant(["write"], ["b"]),
        grant(["read"], ["c"]),
        grant(["delete"], ["c"]),
      ];
      const compacted = compactPolicyStatements(original);
      expect(permissionPairs(compacted)).toEqual(permissionPairs(original));
      // The merged statement must not claim read on b/c or write on a/c.
      expect(permissionPairs(compacted)).not.toContain(
        JSON.stringify(["Allow", "read", "b", null]),
      );
    });

    it("preserves every pair over every non-empty three-by-three grant matrix", () => {
      for (let mask = 1; mask < 512; mask++) {
        const original: PolicyStatement[] = [];
        for (let cell = 0; cell < 9; cell++) {
          if (mask & (1 << cell)) {
            original.push(grant([`action-${Math.floor(cell / 3)}`], [`resource-${cell % 3}`]));
          }
        }
        expect(permissionPairs(compactPolicyStatements(original))).toEqual(
          permissionPairs(original),
        );
      }
    });

    it("never merges across principals, conditions, or negative selectors", () => {
      const original: PolicyStatement[] = [
        grant(["read"], ["a"], { Principal: "one" }),
        grant(["read"], ["b"], { Principal: "two" }),
        grant(["read"], ["a"], { Condition: { StringEquals: { "aws:PrincipalOrgID": "one" } } }),
        grant(["read"], ["a"], { Condition: { StringEquals: { "aws:PrincipalOrgID": "two" } } }),
        grant(["read"], ["a"], { Effect: "Deny" }),
        grant(["read"], ["a"], { NotAction: ["delete"] }),
        grant(["read"], ["a"], { NotResource: ["hidden"] }),
        { Effect: "Allow", Action: ["read"] },
        { Effect: "Allow", Resource: ["a"] },
      ];
      const compacted = compactPolicyStatements(original);
      expect(compacted).toHaveLength(original.length);
      expect(permissionPairs(compacted)).toEqual(permissionPairs(original));
    });

    it("orders canonically regardless of registration or object-key order", () => {
      const statements = [
        grant(["write"], ["b"], {
          Sid: "Second-Sid",
          Condition: { StringEquals: { z: "z", a: "a" } },
        }),
        grant(["read"], ["a"]),
        grant(["write"], ["a"], {
          Sid: "FirstSid",
          Condition: { StringEquals: { a: "a", z: "z" } },
        }),
      ];
      const before = JSON.stringify(statements);
      expect(JSON.stringify(compactPolicyStatements(statements))).toBe(
        JSON.stringify(compactPolicyStatements([...statements].reverse())),
      );
      expect(JSON.stringify(statements)).toBe(before);
    });
  },
);
