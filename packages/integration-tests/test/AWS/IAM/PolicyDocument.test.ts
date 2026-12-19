import * as AWS from "@alchemy.run/aws";
import type { IamAction } from "@alchemy.run/aws/IAM/actions.generated";
import {
  compactPolicyStatements,
  fitPolicyStatements,
  normalizePolicyDocument,
  policyGrantsPreserved,
  prunedPolicyEvidence,
  policyDocumentsEqual,
  stringifyPolicyDocument,
  type PolicyDocument,
  type PolicyStatement,
  type ServiceControlPolicyDocument,
} from "@alchemy.run/aws/IAM/Policy";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accessanalyzer from "@distilled.cloud/aws/accessanalyzer";
import * as iam from "@distilled.cloud/aws/iam";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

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

const tags = { tags: ["unit", "provider:aws", "provider:aws:iam", "local"] };

const grant = (
  Action: string[],
  Resource: string[],
  extra: Partial<PolicyStatement> = {},
): PolicyStatement => ({ Effect: "Allow", Action, Resource, ...extra });

const list = (value: string | readonly string[] | undefined): string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : [...value];

/**
 * Every `[effect, condition, action, resource]` a policy writes down,
 * order-insensitive. Compaction may regroup these; it may never invent one.
 */
const writtenGrants = (statements: readonly PolicyStatement[]) =>
  [
    ...new Set(
      statements.flatMap((statement) =>
        list(statement.Action).flatMap((action) =>
          list(statement.Resource).map((resource) =>
            JSON.stringify([statement.Effect, statement.Condition ?? null, action, resource]),
          ),
        ),
      ),
    ),
  ].sort();

const sizeOf = (statements: readonly PolicyStatement[]) =>
  JSON.stringify({ Version: "2012-10-17", Statement: statements }).length;

const statementsOf = (document: string | undefined): PolicyStatement[] =>
  document === undefined ? [] : (JSON.parse(document) as PolicyDocument).Statement;

describe("compactPolicyStatements", tags, () => {
  it("removes exact duplicates and normalizes action and resource lists", () => {
    const statement = grant(["s3:GetObject", "s3:ListBucket"], ["bucket", "object"]);
    expect(
      compactPolicyStatements([
        statement,
        statement,
        grant(["s3:ListBucket", "s3:GetObject", "s3:GetObject"], ["object", "bucket"]),
      ]),
    ).toEqual([grant(["s3:GetObject", "s3:ListBucket"], ["bucket", "object"])]);
  });

  it("unites resources under equal actions, then actions under equal resources", () => {
    expect(
      compactPolicyStatements([
        grant(["read"], ["a"]),
        grant(["read"], ["b"]),
        grant(["write"], ["b", "a"]),
      ]),
    ).toEqual([grant(["read", "write"], ["a", "b"])]);
  });

  it("keeps merging until nothing merges: one pass would leave two statements", () => {
    expect(
      compactPolicyStatements([
        grant(["get"], ["b1"]),
        grant(["put"], ["b1"]),
        grant(["get", "put"], ["b2"]),
      ]),
    ).toEqual([grant(["get", "put"], ["b1", "b2"])]);
  });

  it("never widens grants into a Cartesian product", () => {
    const original = [
      grant(["read"], ["a"]),
      grant(["write"], ["b"]),
      grant(["read"], ["c"]),
      grant(["delete"], ["c"]),
    ];
    const compacted = compactPolicyStatements(original);
    expect(writtenGrants(compacted)).toEqual(writtenGrants(original));
    expect(writtenGrants(compacted)).not.toContain(JSON.stringify(["Allow", null, "read", "b"]));
  });

  it("preserves every grant over every non-empty three-by-three matrix, at every level", () => {
    for (let mask = 1; mask < 512; mask++) {
      const original: PolicyStatement[] = [];
      for (let cell = 0; cell < 9; cell++) {
        if (mask & (1 << cell)) {
          original.push(grant([`svc:action-${Math.floor(cell / 3)}`], [`resource-${cell % 3}`]));
        }
      }
      for (const level of ["merged", "unlabeled", "pruned"] as const) {
        expect(writtenGrants(compactPolicyStatements(original, level))).toEqual(
          writtenGrants(original),
        );
      }
    }
  });

  it("never merges across effects, conditions or principals", () => {
    const original: PolicyStatement[] = [
      grant(["read"], ["a"]),
      grant(["read"], ["b"], { Effect: "Deny" }),
      grant(["read"], ["c"], { Condition: { StringEquals: { "aws:PrincipalOrgID": "one" } } }),
      grant(["read"], ["d"], { Condition: { StringEquals: { "aws:PrincipalOrgID": "two" } } }),
      grant(["read"], ["e"], { Principal: "one" }),
      grant(["read"], ["f"], { Principal: "two" }),
    ];
    for (const level of ["merged", "unlabeled", "pruned"] as const) {
      const compacted = compactPolicyStatements(original, level);
      expect(compacted).toHaveLength(original.length);
      expect(writtenGrants(compacted)).toEqual(writtenGrants(original));
    }
  });

  it("treats conditions that differ only in key order as the same", () => {
    expect(
      compactPolicyStatements([
        grant(["read"], ["a"], { Condition: { StringEquals: { x: "1", y: "2" } } }),
        grant(["read"], ["b"], { Condition: { StringEquals: { y: "2", x: "1" } } }),
      ]),
    ).toHaveLength(1);
  });

  it("leaves statements that grant by exclusion exactly as they are", () => {
    const exclusions: PolicyStatement[] = [
      { Effect: "Allow", NotAction: ["iam:*"], Resource: ["*"] },
      { Effect: "Allow", NotAction: ["sts:*"], Resource: ["*"] },
      { Effect: "Deny", Action: ["s3:*"], NotResource: ["arn:aws:s3:::keep/*"] },
      { Effect: "Deny", Action: ["s3:*"], NotResource: ["arn:aws:s3:::also/*"] },
      { Effect: "Allow", Action: ["s3:GetObject"], Resource: ["*"], NotPrincipal: "one" },
      { Effect: "Allow", Action: ["s3:PutObject"], Resource: ["*"], NotPrincipal: "one" },
    ];
    for (const level of ["merged", "unlabeled", "pruned"] as const) {
      const compacted = compactPolicyStatements(exclusions, level);
      expect(compacted).toHaveLength(exclusions.length);
      for (const statement of exclusions) expect(compacted).toContainEqual(statement);
    }
  });

  it("keeps one Sid on a merged statement and never repeats a Sid", () => {
    const merged = compactPolicyStatements([
      grant(["read"], ["a"], { Sid: "Second-Sid" }),
      grant(["read"], ["b"], { Sid: "FirstSid" }),
    ]);
    expect(merged).toEqual([grant(["read"], ["a", "b"], { Sid: "FirstSid" })]);

    // The same Sid on two statements that can't merge: IAM would reject it.
    const clashing = compactPolicyStatements([
      grant(["read"], ["a"], { Sid: "Same" }),
      grant(["write"], ["b"], { Sid: "Same" }),
    ]);
    expect(clashing.map((statement) => statement.Sid)).toEqual([undefined, undefined]);
  });

  it("renders the same document whatever order statements and keys arrive in", () => {
    const statements = [
      grant(["write"], ["b"], { Sid: "B", Condition: { StringEquals: { z: "z", a: "a" } } }),
      grant(["read"], ["a"]),
      grant(["write"], ["a"], { Sid: "A", Condition: { StringEquals: { a: "a", z: "z" } } }),
    ];
    const before = JSON.stringify(statements);
    for (const level of ["merged", "unlabeled", "pruned"] as const) {
      expect(JSON.stringify(compactPolicyStatements(statements, level))).toBe(
        JSON.stringify(compactPolicyStatements([...statements].reverse(), level)),
      );
    }
    expect(JSON.stringify(statements)).toBe(before);
  });

  describe("unlabeled", () => {
    it("drops Sids", () => {
      expect(
        compactPolicyStatements([grant(["read"], ["a"], { Sid: "Label" })], "unlabeled"),
      ).toEqual([grant(["read"], ["a"])]);
    });

    it("regroups grants that merging alone leaves apart", () => {
      // Each bucket has a read-write binding, and a read binding that also
      // covers its archive. Merging keeps each bucket listed under both
      // action sets; regrouped by resource, each bucket is listed once.
      const original = Array.from({ length: 8 }, (_, i) => [
        grant(["s3:DeleteObject", "s3:GetObject", "s3:PutObject"], [`bucket-${i}/*`]),
        grant(["s3:GetObject"], [`archive-${i}/*`, `bucket-${i}/*`]),
      ]).flat();
      const merged = compactPolicyStatements(original, "merged");
      const unlabeled = compactPolicyStatements(original, "unlabeled");
      expect(merged.map((statement) => statement.Resource!.length)).toEqual([8, 16]);
      expect(sizeOf(unlabeled)).toBeLessThan(sizeOf(merged));
      expect(unlabeled).toEqual([
        grant(
          ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"],
          Array.from({ length: 8 }, (_, i) => `bucket-${i}/*`),
        ),
        grant(
          ["s3:GetObject"],
          Array.from({ length: 8 }, (_, i) => `archive-${i}/*`),
        ),
      ]);
      expect(writtenGrants(unlabeled).every((each) => writtenGrants(original).includes(each))).toBe(
        true,
      );
    });

    it("keeps the bindings' own grouping when regrouping would be larger", () => {
      const original = [grant(["a1", "a2"], ["r1", "r2"]), grant(["a2", "a3"], ["r2", "r3"])];
      expect(compactPolicyStatements(original, "unlabeled")).toEqual(original);
    });
  });

  describe("pruned", () => {
    const pruned = (statements: PolicyStatement[]) => compactPolicyStatements(statements, "pruned");

    it("removes resources a bare wildcard covers", () => {
      expect(
        pruned([
          grant(["sqs:SendMessage"], ["*"]),
          grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:1:q1"]),
          grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:1:q2"]),
        ]),
      ).toEqual([grant(["sqs:SendMessage"], ["*"])]);
    });

    it("removes resources a prefix wildcard covers", () => {
      expect(
        pruned([
          grant(["s3:GetObject"], ["arn:aws:s3:::bucket/*", "arn:aws:s3:::bucket/logs/*"]),
          grant(["s3:GetObject"], ["arn:aws:s3:::bucket/logs/2026/app.log"]),
        ]),
      ).toEqual([grant(["s3:GetObject"], ["arn:aws:s3:::bucket/*"])]);
    });

    it("removes actions a service wildcard covers, whatever their case", () => {
      expect(
        pruned([grant(["s3:*", "s3:GetObject", "S3:PutObject", "sqs:SendMessage"], ["bucket"])]),
      ).toEqual([grant(["s3:*", "sqs:SendMessage"], ["bucket"])]);
      expect(pruned([grant(["s3:Get*", "s3:GetObject", "s3:PutObject"], ["bucket"])])).toEqual([
        grant(["s3:Get*", "s3:PutObject"], ["bucket"]),
      ]);
    });

    it("keeps one of two action names that differ only in case", () => {
      const [statement, ...rest] = pruned([grant(["s3:GetObject", "s3:getobject"], ["bucket"])]);
      expect(rest).toEqual([]);
      expect(statement!.Action).toHaveLength(1);
      expect(statement!.Action![0]!.toLowerCase()).toBe("s3:getobject");
    });

    it("keeps one of two wildcards that cover each other", () => {
      const result = pruned([grant(["read"], ["arn:aws:s3:::a*", "arn:aws:s3:::a**"])]);
      expect(result).toHaveLength(1);
      expect(result[0]!.Resource).toHaveLength(1);
    });

    it("removes a whole statement another one covers", () => {
      expect(
        pruned([
          grant(["s3:GetObject"], ["arn:aws:s3:::bucket/reports/*"]),
          grant(["s3:*"], ["arn:aws:s3:::bucket/*"]),
        ]),
      ).toEqual([grant(["s3:*"], ["arn:aws:s3:::bucket/*"])]);
    });

    it("removes one resource of a statement when another covers it for every action", () => {
      expect(
        pruned([
          grant(["s3:GetObject"], ["arn:aws:s3:::one/a", "arn:aws:s3:::two/a"]),
          grant(["s3:*"], ["arn:aws:s3:::one/*"]),
        ]),
      ).toEqual([
        grant(["s3:*"], ["arn:aws:s3:::one/*"]),
        grant(["s3:GetObject"], ["arn:aws:s3:::two/a"]),
      ]);
    });

    it("removes only the part of a statement another one covers", () => {
      expect(
        pruned([
          grant(["s3:GetObject", "s3:PutObject"], ["arn:aws:s3:::bucket/a"]),
          grant(["s3:GetObject"], ["*"]),
        ]),
      ).toEqual([
        grant(["s3:GetObject"], ["*"]),
        grant(["s3:PutObject"], ["arn:aws:s3:::bucket/a"]),
      ]);
    });

    const untouched = (name: string, statements: PolicyStatement[]) =>
      it(`keeps ${name}`, () => {
        expect(writtenGrants(pruned(statements))).toEqual(writtenGrants(statements));
      });

    untouched("a grant whose wildcard sits under another condition", [
      grant(["s3:GetObject"], ["arn:aws:s3:::bucket/a"]),
      grant(["s3:GetObject"], ["*"], { Condition: { Bool: { "aws:SecureTransport": "true" } } }),
    ]);
    untouched("a grant a wildcard covers for another action only", [
      grant(["s3:PutObject"], ["arn:aws:s3:::bucket/a"]),
      grant(["s3:GetObject"], ["*"]),
    ]);
    untouched("a statement a wildcard covers for neither all its actions nor all its resources", [
      grant(["s3:GetObject", "sqs:SendMessage"], ["arn:aws:s3:::one/a", "arn:aws:s3:::two/a"]),
      grant(["s3:Put*"], ["arn:aws:s3:::one/*"]),
    ]);
    untouched("resources that differ in case: ARNs are case-sensitive", [
      grant(["s3:GetObject"], ["arn:aws:s3:::Bucket/*", "arn:aws:s3:::bucket/key"]),
    ]);
    untouched("a resource in another ARN segment than the wildcard", [
      grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:*", "arn:aws:sqs:us-east-1:1:queue"]),
    ]);
    untouched("a resource with a policy variable, and anything beside one", [
      grant(
        ["s3:GetObject"],
        [
          "arn:aws:s3:::bucket/${aws:username}/*",
          "arn:aws:s3:::bucket/${aws:username}/file",
          "arn:aws:s3:::bucket/${*}",
          "arn:aws:s3:::bucket/star",
        ],
      ),
    ]);
    untouched("a broader pattern beside a narrower one-character wildcard", [
      grant(["s3:GetObject"], ["arn:aws:s3:::bucket/a?", "arn:aws:s3:::bucket/a*b"]),
    ]);
    untouched("an action from another service than the wildcard", [
      grant(["s3:*", "sqs:SendMessage", "s3express:CreateSession"], ["*"]),
    ]);

    it("never prunes a Deny: losing part of one would widen access", () => {
      const denies = [
        grant(["s3:*"], ["*"], { Effect: "Deny" }),
        grant(["s3:DeleteObject"], ["arn:aws:s3:::bucket/a"], { Effect: "Deny" }),
      ];
      expect(writtenGrants(pruned(denies))).toEqual(writtenGrants(denies));
    });
  });

  it("prunes a pattern only when every string it matches is matched by what remains", () => {
    // Every pair of patterns up to three symbols, checked against every
    // string up to five letters: exhaustive, where the other tests sample.
    const symbols = ["a", "b", "*", "?"];
    const patterns = symbols.flatMap((x) => [
      x,
      ...symbols.flatMap((y) => [x + y, ...symbols.map((z) => x + y + z)]),
    ]);
    let strings = [""];
    for (let length = 0; length < 5; length++) {
      strings = strings.concat(
        strings
          .filter((each) => each.length === length)
          .flatMap((each) => ["a", "b", "c"].map((letter) => each + letter)),
      );
    }
    const matcher = (pattern: string) =>
      new RegExp(`^${pattern.replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    const matched = new Map(
      patterns.map((pattern) => [pattern, strings.filter((each) => matcher(pattern).test(each))]),
    );
    let pruned = 0;
    for (const first of patterns) {
      for (const second of patterns) {
        if (first === second) continue;
        const resources = [`arn:aws:s3:::${first}`, `arn:aws:s3:::${second}`];
        const [statement, ...rest] = compactPolicyStatements(
          [grant(["s3:GetObject"], resources)],
          "pruned",
        );
        expect(rest).toEqual([]);
        const kept = (statement!.Resource as string[]).map((each) => each.slice(13));
        if (kept.length === 2) continue;
        pruned++;
        const still = new Set(matched.get(kept[0]!));
        const gone = kept[0] === first ? second : first;
        for (const each of matched.get(gone)!) {
          expect(still.has(each), `${kept[0]} was kept for ${gone}, which matches "${each}"`).toBe(
            true,
          );
        }
      }
    }
    // Most pairs don't cover each other; the ones that do must be found.
    expect(pruned).toBeGreaterThan(1000);
  });

  it("handles thousands of statements quickly", () => {
    const statements = Array.from({ length: 5000 }, (_, i) =>
      grant([`sqs:Action${i % 7}`], [`arn:aws:sqs:us-east-1:123456789012:queue-${i}`], {
        Sid: `Queue${i}`,
        Condition: { StringEquals: { tenant: String(i % 3) } },
      }),
    );
    const started = performance.now();
    for (const level of ["merged", "unlabeled", "pruned"] as const) {
      expect(writtenGrants(compactPolicyStatements(statements, level))).toEqual(
        writtenGrants(statements),
      );
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe("policyGrantsPreserved", tags, () => {
  const original = [grant(["read", "write"], ["a"]), grant(["read"], ["b"])];

  it("accepts the same grants regrouped", () => {
    expect(
      policyGrantsPreserved(original, [grant(["read"], ["a", "b"]), grant(["write"], ["a"])]),
    ).toBe(true);
  });

  it("rejects a grant that was never written", () => {
    expect(policyGrantsPreserved(original, [grant(["read", "write"], ["a", "b"])])).toBe(false);
    expect(policyGrantsPreserved(original, [...original, grant(["read"], ["c"])])).toBe(false);
  });

  it("rejects a grant moved to another effect or condition", () => {
    expect(
      policyGrantsPreserved(original, [
        grant(["read", "write"], ["a"]),
        grant(["read"], ["b"], { Effect: "Deny" }),
      ]),
    ).toBe(false);
    expect(
      policyGrantsPreserved(
        [grant(["read"], ["a"], { Condition: { Bool: { secure: "true" } } })],
        [grant(["read"], ["a"])],
      ),
    ).toBe(false);
  });

  it("rejects a lost grant, unless a wildcard still covers it", () => {
    expect(policyGrantsPreserved(original, [grant(["read", "write"], ["a"])])).toBe(false);
    const wild = [grant(["s3:GetObject"], ["*"]), grant(["s3:GetObject"], ["arn:aws:s3:::b/k"])];
    const kept = [grant(["s3:GetObject"], ["*"])];
    expect(policyGrantsPreserved(wild, kept)).toBe(false);
    expect(policyGrantsPreserved(wild, kept, { wildcards: true })).toBe(true);
    expect(
      policyGrantsPreserved(wild, [grant(["s3:GetObject"], ["arn:aws:s3:::b/k"])], {
        wildcards: true,
      }),
    ).toBe(false);
  });

  it("never accepts a Deny that lost a grant, covered or not", () => {
    const denies = [
      grant(["s3:*"], ["*"], { Effect: "Deny" }),
      grant(["s3:GetObject"], ["arn:aws:s3:::b/k"], { Effect: "Deny" }),
    ];
    expect(
      policyGrantsPreserved(denies, [grant(["s3:*"], ["*"], { Effect: "Deny" })], {
        wildcards: true,
      }),
    ).toBe(false);
  });

  it("tells grants apart whatever characters their names hold", () => {
    // Joined with a separator, these two would read as the same grant.
    for (const separator of ["\u0000", "|", ",", '"', "\\"]) {
      expect(
        policyGrantsPreserved(
          [grant(["x"], [`y${separator}z`])],
          [grant([`x${separator}y`], ["z"])],
        ),
      ).toBe(false);
      const original = [
        grant([`a${separator}b`], ["r1"]),
        grant(["a", "b"], ["r2"]),
        grant(["c"], [`r1${separator}r2`]),
        grant(["c"], ["r1", "r2"]),
      ];
      for (const level of ["merged", "unlabeled", "pruned"] as const) {
        expect(writtenGrants(compactPolicyStatements(original, level))).toEqual(
          writtenGrants(original),
        );
      }
    }
  });

  it("tells a null condition value from an absent one", () => {
    const withNull = grant(["read"], ["a"], {
      Condition: { StringEquals: { key: null as unknown as string } },
    });
    const without = grant(["read"], ["b"], { Condition: { StringEquals: {} } });
    expect(compactPolicyStatements([withNull, without])).toHaveLength(2);
    expect(policyGrantsPreserved([withNull], [{ ...without, Resource: ["a"] }])).toBe(false);
  });

  it("rejects a changed, added or dropped statement that grants by exclusion", () => {
    const exclusion: PolicyStatement = { Effect: "Allow", NotAction: ["iam:*"], Resource: ["*"] };
    expect(policyGrantsPreserved([exclusion], [exclusion])).toBe(true);
    expect(policyGrantsPreserved([exclusion], [])).toBe(false);
    expect(policyGrantsPreserved([], [exclusion])).toBe(false);
    expect(policyGrantsPreserved([exclusion], [{ ...exclusion, NotAction: ["iam:Get*"] }])).toBe(
      false,
    );
  });
});

/**
 * An independent model of how IAM matches a request: which
 * `(action, resource)` requests each policy allows and denies, over a small
 * universe of concrete requests. Compaction must leave it unchanged.
 */
const requestModel = () => {
  let seed = 20261218;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
  const word = (alphabet: string, min: number, max: number) =>
    Array.from({ length: min + Math.floor(random() * (max - min + 1)) }, () =>
      pick([...alphabet]),
    ).join("");
  const words = (alphabet: string, max: number) => {
    let all = [""];
    let frontier = [""];
    for (let length = 0; length < max; length++) {
      frontier = frontier.flatMap((prefix) => [...alphabet].map((letter) => prefix + letter));
      all = all.concat(frontier);
    }
    return all;
  };
  const actions = ["s", "t"].flatMap((service) =>
    words("ab", 3)
      .filter((name) => name !== "")
      .map((name) => `${service}:${name}`),
  );
  const resources = ["r", "q"]
    .flatMap((region) => words("ab/", 3).map((path) => `arn:p:s:${region}:1:${path}`))
    .concat(["arn:p:s:r:1:a:b", "arn:p:s:r:1:a:", "other", "arn:p:s:r:1:A", "arn:p:s:r:1:aB"]);

  /** IAM's glob. `spanning`: whether a wildcard may match across a `:`. */
  const glob = (pattern: string, flags: string, spanning: boolean) =>
    new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, spanning ? ".*" : "[^:]*")
        .replace(/\?/g, spanning ? "." : "[^:]")}$`,
      flags,
    );

  const evaluate = (statements: readonly PolicyStatement[], spanning: boolean) => {
    const decisions = new Map<string, Set<string>>();
    for (const statement of statements) {
      const context = JSON.stringify([
        statement.Effect,
        statement.Condition ?? null,
        statement.Principal ?? null,
      ]);
      const requests = decisions.get(context) ?? new Set<string>();
      decisions.set(context, requests);
      const matchers = (patterns: string[], flags: string, span: boolean) =>
        patterns.map((pattern) => (pattern === "*" ? /^.*$/ : glob(pattern, flags, span)));
      const actionMatchers = matchers(list(statement.Action), "i", true);
      const excluded = matchers(list(statement.NotAction), "i", true);
      const resourceMatchers = matchers(list(statement.Resource), "", spanning);
      for (const action of actions) {
        const matches = statement.NotAction
          ? !excluded.some((matcher) => matcher.test(action))
          : actionMatchers.some((matcher) => matcher.test(action));
        if (!matches) continue;
        for (const resource of resources) {
          if (resourceMatchers.some((matcher) => matcher.test(resource))) {
            requests.add(`${action} ${resource}`);
          }
        }
      }
    }
    return JSON.stringify(
      [...decisions]
        .filter(([, requests]) => requests.size > 0)
        .map(([context, requests]) => [context, [...requests].sort()])
        .sort(),
    );
  };

  const actionPattern = () =>
    random() < 0.04
      ? "*"
      : `${pick(["s", "s", "t"])}:${random() < 0.1 ? word("AB", 1, 2) : word("ab*?", 1, 3)}`;
  const resourcePattern = () =>
    random() < 0.04
      ? "*"
      : random() < 0.05
        ? "other"
        : `arn:p:s:${pick(["r", "r", "q", "*", "?"])}:1:${
            random() < 0.12 ? word("AB", 1, 2) : word("ab/*?", 0, 3)
          }${random() < 0.08 ? `:${word("ab*", 0, 1)}` : ""}`;
  const statement = (): PolicyStatement => ({
    ...(random() < 0.3 ? { Sid: pick(["One", "Two", "Three", "a-b"]) } : {}),
    Effect: random() < 0.15 ? "Deny" : "Allow",
    ...(random() < 0.07
      ? { NotAction: [actionPattern()] }
      : { Action: Array.from({ length: 1 + Math.floor(random() * 3) }, actionPattern) }),
    Resource:
      random() < 0.2
        ? resourcePattern()
        : Array.from({ length: 1 + Math.floor(random() * 3) }, resourcePattern),
    ...(random() < 0.2 ? { Condition: { StringEquals: { k: pick(["x", "y"]) } } } : {}),
  });
  return {
    evaluate,
    policy: () => Array.from({ length: 1 + Math.floor(random() * 7) }, statement),
  };
};

describe("compaction against a model of IAM request matching", tags, () => {
  it("allows and denies exactly the same requests at every level, over random policies", () => {
    const model = requestModel();
    let prunedSomething = 0;
    let mergedSomething = 0;
    for (let round = 0; round < 1500; round++) {
      const input = model.policy();
      const expected = [model.evaluate(input, true), model.evaluate(input, false)];
      const written = new Set(writtenGrants(input));
      const outputs = {
        merged: compactPolicyStatements(input, "merged"),
        unlabeled: compactPolicyStatements(input, "unlabeled"),
        pruned: compactPolicyStatements(input, "pruned"),
        // Budgets no document meets, and one only a compacted one does.
        smallest: statementsOf(fitPolicyStatements(input, 0).document),
        fitted: statementsOf(fitPolicyStatements(input, Math.floor(sizeOf(input) * 0.75)).document),
      };
      for (const [level, output] of Object.entries(outputs)) {
        const context = `${level}: ${JSON.stringify(input)} → ${JSON.stringify(output)}`;
        // Whether or not a wildcard may span the `:` of an ARN.
        expect(model.evaluate(output, true), context).toBe(expected[0]);
        expect(model.evaluate(output, false), context).toBe(expected[1]);
        // No grant is written that the input didn't write.
        for (const each of writtenGrants(output)) expect(written.has(each), context).toBe(true);
        const sids = output.flatMap((statement) => statement.Sid ?? []);
        expect(new Set(sids).size, context).toBe(sids.length);
      }
      for (const level of ["merged", "unlabeled", "pruned"] as const) {
        const output = outputs[level];
        expect(compactPolicyStatements(output, level)).toEqual(output);
        expect(compactPolicyStatements([...input].reverse(), level)).toEqual(output);
        expect(policyGrantsPreserved(input, output, { wildcards: level === "pruned" })).toBe(true);
      }
      // A Deny is never pruned.
      const denied = (statements: readonly PolicyStatement[]) =>
        writtenGrants(statements.filter((statement) => statement.Effect === "Deny"));
      expect(denied(outputs.pruned)).toEqual(denied(input));
      expect(sizeOf(outputs.unlabeled)).toBeLessThanOrEqual(sizeOf(outputs.merged));
      if (sizeOf(outputs.pruned) < sizeOf(outputs.unlabeled)) prunedSomething++;
      if (sizeOf(outputs.merged) < sizeOf(input)) mergedSomething++;
    }
    // The policies must exercise what is under test.
    expect(mergedSomething).toBeGreaterThan(300);
    expect(prunedSomething).toBeGreaterThan(600);
  });
});

describe("fitPolicyStatements", tags, () => {
  const queues = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      grant(["sqs:SendMessage"], [`arn:aws:sqs:us-east-1:123456789012:orders-${i}`], {
        Sid: `Send To Queue ${i}`,
      }),
    );

  it("leaves statements that fit exactly as written, in order, with their Sids", () => {
    const statements = [
      grant(["write"], ["b"], { Sid: "Write-B" }),
      grant(["read"], ["a"], { Sid: "Read A" }),
      grant(["read"], ["b"]),
    ];
    const fitted = fitPolicyStatements(statements, 10_240);
    expect(fitted).toMatchObject({ fits: true, level: "as-written" });
    expect(statementsOf(fitted.document)).toEqual([
      grant(["write"], ["b"], { Sid: "WriteB" }),
      grant(["read"], ["a"], { Sid: "ReadA" }),
      grant(["read"], ["b"]),
    ]);
  });

  it("drops a Sid two statements share: IAM rejects a repeated one", () => {
    const fitted = fitPolicyStatements(
      [
        grant(["read"], ["a"], { Sid: "Same" }),
        grant(["write"], ["b"], { Sid: "Same" }),
        grant(["list"], ["c"], { Sid: "Other" }),
      ],
      10_240,
    );
    expect(fitted.level).toBe("as-written");
    expect(statementsOf(fitted.document).map((statement) => statement.Sid)).toEqual([
      undefined,
      undefined,
      "Other",
    ]);
  });

  it("returns no document for no statements", () => {
    expect(fitPolicyStatements([], 10_240)).toEqual({
      fits: true,
      level: "as-written",
      document: undefined,
      sizeBytes: 0,
    });
  });

  it("compacts only as far as the budget requires, one level at a time", () => {
    const statements = [
      ...queues(6),
      grant(["sqs:ReceiveMessage"], ["arn:aws:sqs:us-east-1:123456789012:orders-0"]),
      grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:123456789012:orders-*"]),
    ];
    const sizes = new Map<string, number>();
    let budget = 10_240;
    for (const level of ["as-written", "merged", "unlabeled", "scalar", "pruned"]) {
      const fitted = fitPolicyStatements(statements, budget);
      expect(fitted).toMatchObject({ fits: true, level });
      expect(fitted.sizeBytes).toBe(new TextEncoder().encode(fitted.document!).byteLength);
      sizes.set(level, fitted.sizeBytes);
      budget = fitted.sizeBytes - 1;
    }
    expect([...sizes.values()]).toEqual([...sizes.values()].sort((a, b) => b - a));
    // Past the last level nothing fits: the smallest document comes back.
    expect(fitPolicyStatements(statements, budget)).toMatchObject({
      fits: false,
      level: "pruned",
      sizeBytes: sizes.get("pruned"),
    });
    // Stopping before pruning keeps every grant as written.
    const unpruned = fitPolicyStatements(statements, 0, "scalar");
    expect(unpruned).toMatchObject({ fits: false, level: "scalar" });
    expect(writtenGrants(statementsOf(unpruned.document))).toEqual(writtenGrants(statements));
  });

  it("writes one-item lists as strings from the scalar level on", () => {
    const statements = [grant(["read"], ["a"]), grant(["write"], ["b"])];
    expect(fitPolicyStatements(statements, 0).level).toBe("pruned");
    const scalar = fitPolicyStatements(statements, 0, "scalar");
    expect(scalar.level).toBe("scalar");
    expect(JSON.parse(scalar.document!).Statement).toEqual([
      { Effect: "Allow", Action: "read", Resource: "a" },
      { Effect: "Allow", Action: "write", Resource: "b" },
    ]);
    expect(normalizePolicyDocument(scalar.document!)).toBe(
      normalizePolicyDocument({ Version: "2012-10-17", Statement: statements }),
    );
  });

  it("counts size in UTF-8 bytes", () => {
    const fitted = fitPolicyStatements([grant(["read"], ["arn:aws:s3:::büçket"])], 10_240);
    expect(fitted.sizeBytes).toBe(fitted.document!.length + 2);
  });
});

describe("prunedPolicyEvidence", tags, () => {
  const queue = (i: number) => `arn:aws:sqs:us-east-1:111122223333:orders-${i}`;
  const wildcard = grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:111122223333:orders-*"]);

  it("has nothing to check when pruning removed nothing", () => {
    const statements = [grant(["read"], ["a"]), grant(["read"], ["b"], { Sid: "B" })];
    expect(prunedPolicyEvidence(statements)).toEqual({
      existing: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Action: "read", Resource: ["a", "b"] }],
      }),
      removed: [],
    });
  });

  it("pairs the pruned policy with exactly the grants pruning removed", () => {
    const evidence = prunedPolicyEvidence([
      wildcard,
      grant(["sqs:SendMessage"], [queue(1), queue(2)]),
      grant(["sqs:ReceiveMessage"], [queue(1)]),
    ])!;
    expect(statementsOf(evidence.existing)).toEqual([
      { Effect: "Allow", Action: "sqs:ReceiveMessage", Resource: queue(1) },
      { Effect: "Allow", Action: "sqs:SendMessage", Resource: wildcard.Resource![0] },
    ]);
    expect(evidence.removed.map(statementsOf)).toEqual([
      [grant(["sqs:SendMessage"], [queue(1), queue(2)])],
    ]);
  });

  it("keeps a removed grant under the condition it was written with", () => {
    const Condition = { Bool: { "aws:SecureTransport": "true" } };
    const evidence = prunedPolicyEvidence([
      grant(["s3:GetObject"], ["*"], { Condition }),
      grant(["s3:GetObject"], ["arn:aws:s3:::bucket/key"], { Condition }),
      grant(["s3:GetObject"], ["arn:aws:s3:::other/key"]),
    ])!;
    expect(evidence.removed.map(statementsOf)).toEqual([
      [grant(["s3:GetObject"], ["arn:aws:s3:::bucket/key"], { Condition })],
    ]);
  });

  it("leaves Deny statements out: they are never pruned", () => {
    const evidence = prunedPolicyEvidence([
      wildcard,
      grant(["sqs:SendMessage"], [queue(1)]),
      grant(["sqs:*"], ["*"], { Effect: "Deny" }),
      grant(["sqs:SendMessage"], [queue(2)], { Effect: "Deny" }),
    ])!;
    for (const document of [evidence.existing, ...evidence.removed]) {
      expect(document).not.toContain("Deny");
    }
    expect(evidence.removed.map(statementsOf)).toEqual([[grant(["sqs:SendMessage"], [queue(1)])]]);
  });

  it("splits the removed grants into documents Access Analyzer accepts, losing none", () => {
    const queues = Array.from({ length: 900 }, (_, i) => queue(i));
    const evidence = prunedPolicyEvidence([
      wildcard,
      ...queues.map((each) => grant(["sqs:SendMessage"], [each])),
    ])!;
    expect(evidence.removed.length).toBeGreaterThan(4);
    for (const document of evidence.removed) expect(document.length).toBeLessThanOrEqual(10_000);
    expect(
      evidence.removed.flatMap((document) =>
        statementsOf(document).flatMap((statement) => list(statement.Resource)),
      ),
    ).toEqual([...queues].sort());
  });

  it("gives up when a document can't be made short enough", () => {
    // The pruned policy itself is too long.
    expect(
      prunedPolicyEvidence(
        Array.from({ length: 200 }, (_, i) => grant([`sqs:Action${i}`], [queue(i)])),
      ),
    ).toBeUndefined();
    // One removed grant is too long to send.
    expect(
      prunedPolicyEvidence([
        grant(["s3:GetObject"], ["*"]),
        grant(["s3:GetObject"], [`arn:aws:s3:::${"x".repeat(10_000)}`]),
      ]),
    ).toBeUndefined();
  });
});

/**
 * IAM's own verdict, from its policy simulator: every request in a fixed set
 * is decided the same by a policy and by each of its compacted forms. The
 * simulator creates nothing; it only evaluates the documents it is given.
 */
describe("compaction against the IAM policy simulator", () => {
  const actionNames = [
    "s3:GetObject",
    "s3:GetObjectVersion",
    "s3:PutObject",
    "s3:DeleteObject",
    "s3:ListBucket",
    "sqs:SendMessage",
    "sqs:ReceiveMessage",
    "dynamodb:GetItem",
    "dynamodb:PutItem",
  ];
  const resourceArns = [
    "arn:aws:s3:::bucket-a",
    "arn:aws:s3:::bucket-a/x",
    "arn:aws:s3:::bucket-a/logs/y",
    "arn:aws:s3:::bucket-b/x",
    "arn:aws:s3:::bucket-ab/x",
    "arn:aws:s3:::Bucket-a/x",
    "arn:aws:sqs:us-east-1:111122223333:orders",
    "arn:aws:sqs:us-east-1:111122223333:orders-dlq",
    "arn:aws:sqs:us-west-2:111122223333:orders",
    "arn:aws:sqs:us-east-1:444455556666:orders",
    "arn:aws:dynamodb:us-east-1:111122223333:table/users",
    "arn:aws:dynamodb:us-east-1:111122223333:table/users/index/by-email",
    "arn:aws:dynamodb:us-east-1:111122223333:table/orders",
  ];
  const actionPatterns = [
    ...actionNames,
    "*",
    "s3:*",
    "s3:Get*",
    "s3:*Object",
    "s3:?etObject",
    "S3:getobject",
    "s3:GETOBJECT*",
    "sqs:*",
    "sqs:*Message",
    "dynamodb:*Item",
    "dynamodb:*",
  ];
  const resourcePatterns = [
    ...resourceArns,
    "*",
    "arn:aws:s3:::*",
    "arn:aws:s3:::bucket-*",
    "arn:aws:s3:::bucket-a/*",
    "arn:aws:s3:::bucket-a/logs/*",
    "arn:aws:s3:::bucket-?/x",
    "arn:aws:s3:::bucket-a*",
    "arn:aws:s3:::*/x",
    "arn:aws:sqs:*:111122223333:orders",
    "arn:aws:sqs:us-east-1:111122223333:*",
    "arn:aws:sqs:us-east-1:111122223333:orders*",
    "arn:aws:sqs:*:*:orders",
    // A wildcard where further `:`-separated parts follow in the request.
    "arn:aws:sqs:us-east-1:*",
    "arn:aws:sqs:*",
    "arn:aws:*:us-east-1:111122223333:*",
    "arn:aws:dynamodb:us-east-1:111122223333:table/*",
    "arn:aws:dynamodb:us-east-1:111122223333:table/users*",
    "arn:aws:dynamodb:*:*:table/users/index/*",
  ];
  const conditions: NonNullable<PolicyStatement["Condition"]>[] = [
    { Bool: { "aws:SecureTransport": "true" } },
    { Bool: { "aws:SecureTransport": "false" } },
    { StringEquals: { "aws:PrincipalTag/team": "payments" } },
  ];

  const policies = () => {
    let seed = 3472;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const some = <T>(values: readonly T[], max: number) =>
      Array.from({ length: 1 + Math.floor(random() * max) }, () => pick(values));
    const statement = (): PolicyStatement => ({
      ...(random() < 0.3 ? { Sid: pick(["One", "Two", "Three"]) } : {}),
      Effect: random() < 0.2 ? "Deny" : "Allow",
      ...(random() < 0.08
        ? { NotAction: some(actionPatterns, 2) }
        : { Action: some(actionPatterns, 3) }),
      Resource: some(resourcePatterns, 4),
      ...(random() < 0.25 ? { Condition: pick(conditions) } : {}),
    });
    const handPicked: PolicyStatement[][] = [
      // Does a wildcard cover what follows a later `:`?
      [
        grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:*"]),
        grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:111122223333:orders"]),
        grant(["sqs:ReceiveMessage"], ["arn:aws:sqs:*"]),
        grant(["sqs:ReceiveMessage"], ["arn:aws:sqs:us-west-2:111122223333:orders"]),
      ],
      // Action case, resource case.
      [
        grant(["S3:getobject", "s3:GetObject", "s3:GETOBJECT*"], ["arn:aws:s3:::bucket-a/*"]),
        grant(["s3:GetObject"], ["arn:aws:s3:::Bucket-a/x", "arn:aws:s3:::bucket-a/x"]),
      ],
      // A Deny beside the Allow it carves out of, and a covered Deny.
      [
        grant(["s3:*"], ["*"]),
        grant(["s3:GetObject"], ["arn:aws:s3:::bucket-a/x"]),
        grant(["s3:*"], ["arn:aws:s3:::bucket-a/logs/*"], { Effect: "Deny" }),
        grant(["s3:GetObject"], ["arn:aws:s3:::bucket-a/logs/y"], { Effect: "Deny" }),
      ],
      // One-character and any-length wildcards beside each other.
      [
        grant(["s3:GetObject"], ["arn:aws:s3:::bucket-?/x", "arn:aws:s3:::bucket-*/x"]),
        grant(["s3:PutObject"], ["arn:aws:s3:::bucket-a/*", "arn:aws:s3:::bucket-?/*"]),
        grant(["s3:DeleteObject"], ["arn:aws:s3:::bucket-?/x", "arn:aws:s3:::bucket-a/x"]),
      ],
      // The same grant with and without a condition.
      [
        grant(["dynamodb:GetItem"], ["arn:aws:dynamodb:us-east-1:111122223333:table/*"]),
        grant(["dynamodb:GetItem"], ["arn:aws:dynamodb:us-east-1:111122223333:table/users"], {
          Condition: { Bool: { "aws:SecureTransport": "true" } },
        }),
        grant(["dynamodb:*"], ["arn:aws:dynamodb:us-east-1:111122223333:table/orders"], {
          Condition: { Bool: { "aws:SecureTransport": "true" } },
        }),
        grant(["dynamodb:PutItem"], ["arn:aws:dynamodb:us-east-1:111122223333:table/orders"]),
      ],
    ];
    return [
      ...handPicked,
      ...Array.from({ length: 116 }, () =>
        Array.from({ length: 2 + Math.floor(random() * 7) }, statement),
      ),
    ];
  };

  const contexts: iam.ContextEntry[][] = [
    [
      {
        ContextKeyName: "aws:SecureTransport",
        ContextKeyType: "boolean",
        ContextKeyValues: ["true"],
      },
      {
        ContextKeyName: "aws:PrincipalTag/team",
        ContextKeyType: "string",
        ContextKeyValues: ["payments"],
      },
    ],
    [
      {
        ContextKeyName: "aws:SecureTransport",
        ContextKeyType: "boolean",
        ContextKeyValues: ["false"],
      },
      {
        ContextKeyName: "aws:PrincipalTag/team",
        ContextKeyType: "string",
        ContextKeyValues: ["search"],
      },
    ],
  ];

  /** IAM's decision for every action on every resource, under `context`. */
  const decide = Effect.fn(function* (document: string | undefined, context: iam.ContextEntry[]) {
    if (document === undefined) return {};
    const results = yield* iam.simulateCustomPolicy
      .items({
        PolicyInputList: [document],
        ActionNames: actionNames,
        ResourceArns: resourceArns,
        ContextEntries: context,
      })
      .pipe(Stream.runCollect);
    const decisions: Record<string, string> = {};
    for (const result of results) {
      for (const resource of result.ResourceSpecificResults ?? []) {
        decisions[`${result.EvalActionName} ${resource.EvalResourceName}`] =
          resource.EvalResourceDecision;
      }
    }
    return decisions;
  });

  test.provider(
    "IAM decides every request the same for a policy and each of its compacted forms",
    () =>
      Effect.gen(function* () {
        const tally = { allowed: 0, explicitDeny: 0, implicitDeny: 0, smaller: 0, pruned: 0 };
        yield* Effect.forEach(
          policies(),
          Effect.fn(function* (statements) {
            const render = (compacted: readonly PolicyStatement[]) =>
              compacted.length === 0
                ? undefined
                : JSON.stringify({ Version: "2012-10-17", Statement: compacted });
            const original = fitPolicyStatements(statements, Number.MAX_SAFE_INTEGER);
            expect(original.level).toBe("as-written");
            const forms = {
              merged: render(compactPolicyStatements(statements, "merged")),
              unlabeled: render(compactPolicyStatements(statements, "unlabeled")),
              pruned: render(compactPolicyStatements(statements, "pruned")),
              smallest: fitPolicyStatements(statements, 0).document,
            };
            if (forms.smallest!.length < original.document!.length) tally.smaller++;
            if (forms.pruned!.length < forms.unlabeled!.length) tally.pruned++;
            for (const context of contexts) {
              const expected = yield* decide(original.document, context);
              expect(Object.keys(expected)).toHaveLength(actionNames.length * resourceArns.length);
              for (const decision of Object.values(expected)) {
                tally[decision as "allowed" | "explicitDeny" | "implicitDeny"]++;
              }
              for (const [level, document] of Object.entries(forms)) {
                expect(
                  yield* decide(document, context),
                  `${level}: ${original.document} → ${document}`,
                ).toEqual(expected);
              }
            }
          }),
          { concurrency: 4, discard: true },
        );
        // In IAM a wildcard does match across the `:` of an ARN. Compaction
        // doesn't rely on it either way: it compares segment by segment.
        const crossing = yield* decide(
          JSON.stringify({
            Version: "2012-10-17",
            Statement: [grant(["sqs:SendMessage"], ["arn:aws:sqs:us-east-1:*"])],
          }),
          contexts[0]!,
        );
        expect(crossing["sqs:SendMessage arn:aws:sqs:us-east-1:111122223333:orders"]).toBe(
          "allowed",
        );
        // The policies must reach every kind of decision, and be compacted.
        expect(tally.allowed).toBeGreaterThan(500);
        expect(tally.explicitDeny).toBeGreaterThan(200);
        expect(tally.implicitDeny).toBeGreaterThan(500);
        expect(tally.smaller).toBeGreaterThan(30);
        expect(tally.pruned).toBeGreaterThan(20);
      }),
    { tags: ["provider:aws", "provider:aws:iam", "live"], timeout: 300_000 },
  );

  // The check a deploy makes before it writes a pruned policy, over the same
  // policies: AWS's automated reasoning, which decides for every possible
  // request, agrees that pruning removed only what the policy still allows.
  test.provider(
    "IAM Access Analyzer confirms that pruning removes only grants the policy still allows",
    () =>
      Effect.gen(function* () {
        const check = (existing: string, added: string) =>
          accessanalyzer
            .checkNoNewAccess({
              existingPolicyDocument: Redacted.make(existing),
              newPolicyDocument: Redacted.make(added),
              policyType: "IDENTITY_POLICY",
            })
            .pipe(
              Effect.map((response) => response.result),
              // A handful of calls a second is all it takes.
              Effect.delay("120 millis"),
            );
        let checked = 0;
        for (const statements of policies()) {
          const evidence = prunedPolicyEvidence(statements)!;
          for (const removed of evidence.removed) {
            expect(
              yield* check(evidence.existing, removed),
              `${evidence.existing} ⊇ ${removed}`,
            ).toBe("PASS");
            checked++;
          }
        }
        expect(checked).toBeGreaterThan(60);

        // The judge does say no: a grant the policy doesn't allow, and one a
        // wildcard covers for too short a name.
        const document = (statement: PolicyStatement) =>
          JSON.stringify({ Version: "2012-10-17", Statement: [statement] });
        expect(
          yield* check(
            document(grant(["s3:GetObject"], ["arn:aws:s3:::bucket-a/*"])),
            document(grant(["s3:GetObject"], ["arn:aws:s3:::bucket-b/x"])),
          ),
        ).toBe("FAIL");
        expect(
          yield* check(
            document(grant(["s3:GetObject"], ["arn:aws:s3:::bucket-?/x"])),
            document(grant(["s3:GetObject"], ["arn:aws:s3:::bucket-*/x"])),
          ),
        ).toBe("FAIL");
      }),
    { tags: ["provider:aws", "provider:aws:iam", "live"], timeout: 300_000 },
  );
});
