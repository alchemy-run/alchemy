import type * as iam from "@distilled.cloud/aws/iam";
import { toWireDays, toWireSeconds } from "alchemy/Util/Duration";
import type { Partition } from "../Partition.ts";
import type { PolicyDocument, PolicyStatement } from "./Policy.ts";

/**
 * Convert an optional `Duration.Input` prop to whole wire seconds.
 *
 * @deprecated Import {@link toWireSeconds} from `Util/Duration.ts` directly.
 * Kept as an alias because several other AWS services still import it from
 * here.
 */
export const durationToSeconds = toWireSeconds;

/**
 * Convert an optional `Duration.Input` prop to whole wire days.
 *
 * @deprecated Import {@link toWireDays} from `Util/Duration.ts` directly.
 * Kept as an alias because several other AWS services still import it from
 * here.
 */
export const durationToDays = toWireDays;

export const toTagRecord = (
  tags: Array<{ Key?: string; Value?: string }> | undefined,
): Record<string, string> =>
  Object.fromEntries(
    (tags ?? [])
      .filter(
        (tag): tag is { Key: string; Value: string } =>
          typeof tag.Key === "string" && typeof tag.Value === "string",
      )
      .map((tag) => [tag.Key, tag.Value]),
  );

const decodePolicyString = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const parsePolicyDocument = (value: string | undefined): PolicyDocument | undefined => {
  if (!value) {
    return undefined;
  }

  const decoded = decodePolicyString(value);
  return JSON.parse(decoded) as PolicyDocument;
};

export const stringifyPolicyDocument = (value: PolicyDocument) => JSON.stringify(value);

export const normalizeIamPath = (value: string | undefined) => {
  const path = value ?? "/";
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  return withLeadingSlash.endsWith("/") ? withLeadingSlash : `${withLeadingSlash}/`;
};

export const policyArnFromParts = ({
  partition,
  accountId,
  path,
  policyName,
}: {
  partition: Partition;
  accountId: string;
  path: string | undefined;
  policyName: string;
}) => `arn:${partition}:iam::${accountId}:policy${normalizeIamPath(path)}${policyName}`;

export const oldestNondefaultPolicyVersion = (versions: iam.PolicyVersion[] | undefined) =>
  [...(versions ?? [])]
    .filter((version) => !version.IsDefaultVersion && version.VersionId)
    .sort((a, b) => (a.CreateDate?.getTime() ?? 0) - (b.CreateDate?.getTime() ?? 0))[0];

const canonicalJson = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonicalJson)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, canonicalJson(v)]),
        )
      : value;
const statementKey = (value: unknown) => JSON.stringify(canonicalJson(value));
const sortedSet = (value: string | readonly string[]) =>
  [...new Set(typeof value === "string" ? [value] : value)].sort();

/**
 * Compact policy statements without granting any action/resource pair the
 * input didn't: exact duplicates collapse, statements that differ only in
 * `Resource` union their resources, then statements that differ only in
 * `Action` union their actions. Statements with `NotAction`/`NotResource`, or
 * without both `Action` and `Resource`, are kept as they are; principals and
 * conditions must match to merge. A merged statement keeps the first `Sid`
 * (Sids grant nothing). The output is in a canonical order, so equal grant
 * sets render byte-identical documents.
 */
export const compactPolicyStatements = (
  statements: readonly PolicyStatement[],
): PolicyStatement[] => {
  const normalized = statements
    .map((statement) => ({
      ...statement,
      ...(statement.Sid === undefined ? {} : { Sid: statement.Sid.replace(/[^A-Za-z0-9]+/gi, "") }),
      ...(statement.Action === undefined ? {} : { Action: sortedSet(statement.Action) }),
      ...(statement.Resource === undefined ? {} : { Resource: sortedSet(statement.Resource) }),
    }))
    .sort((a, b) =>
      statementKey(a) < statementKey(b) ? -1 : statementKey(a) > statementKey(b) ? 1 : 0,
    );
  const unique = [
    ...new Map(normalized.map((statement) => [statementKey(statement), statement])).values(),
  ];
  const merge = (input: PolicyStatement[], field: "Action" | "Resource") => {
    const groups = new Map<string, PolicyStatement>();
    for (const statement of input) {
      if (
        !statement.Action ||
        !statement.Resource ||
        statement.NotAction ||
        statement.NotResource
      ) {
        groups.set(`opaque:${statementKey(statement)}`, statement);
        continue;
      }
      const identity = Object.fromEntries(
        Object.entries(statement).filter(([k]) => k !== field && k !== "Sid"),
      );
      const groupKey = `merge:${statementKey(identity)}`;
      const previous = groups.get(groupKey);
      groups.set(
        groupKey,
        previous
          ? {
              ...previous,
              [field]: sortedSet([...sortedSet(previous[field]!), ...sortedSet(statement[field]!)]),
            }
          : statement,
      );
    }
    return [...groups.values()];
  };
  return merge(merge(unique, "Resource"), "Action")
    .map((s) => canonicalJson(s) as PolicyStatement)
    .sort((a, b) =>
      statementKey(a) < statementKey(b) ? -1 : statementKey(a) > statementKey(b) ? 1 : 0,
    );
};
