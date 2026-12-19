import type * as shield from "@distilled.cloud/bunny/shield";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const createLocks = new Map<number, Semaphore.Semaphore>();

/**
 * One create at a time per Shield zone. bunny.net refuses a rate limit or a
 * custom WAF rule created while another is being created on the same zone
 * (400 `unknown.error`), and a retry does not always get through: of three
 * rate limits created at once, when two succeeded the third was still
 * refused 80 seconds later, in 5 of 12 runs (2026-12-19). Sent one after
 * another, every create succeeds. Updates and deletes are not affected.
 */
export const withShieldZoneCreateLock =
  (shieldZoneId: number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    let lock = createLocks.get(shieldZoneId);
    if (lock === undefined) createLocks.set(shieldZoneId, (lock = Semaphore.makeUnsafe(1)));
    return lock.withPermits(1)(effect);
  };

/** bunny.net answered a Shield resource without the members every one has. */
export class ShieldUnexpectedResponse extends Data.TaggedError("ShieldUnexpectedResponse")<{
  readonly message: string;
}> {}

/** The name of a number in one of bunny.net's numeric enums. */
export const nameOf = <const Names extends ReadonlyArray<string>>(
  names: Names,
  value: number | null | undefined,
): Names[number] | undefined => (value == null ? undefined : names[value]);

// Each list's index is bunny.net's numeric enum value
// (GET /shield/shield-zone/{id}/access-lists/enums and /shield/waf/enums, 2026-12-19).
export const PLANS = ["basic", "advanced", "business", "enterprise"] as const;
export const ACCESS_LIST_ACTIONS = [
  "none",
  "allow",
  "block",
  "challenge",
  "log",
  "bypass",
] as const;
export const ACCESS_LIST_TYPES = ["ip", "cidr", "asn", "country", "organization", "ja4"] as const;

/** A bunny.net Shield plan. Only `basic` is free. */
export type ShieldPlan = (typeof PLANS)[number];

/**
 * What Shield does with a request that matches an access list: let it
 * through (`allow`), refuse it (`block`), ask the visitor to prove they are
 * human (`challenge`), only record it (`log`), or skip every other Shield
 * check for it (`bypass`).
 */
export type AccessListAction = Exclude<(typeof ACCESS_LIST_ACTIONS)[number], "none">;

/** What the entries of an access list are. */
export type AccessListType = (typeof ACCESS_LIST_TYPES)[number];

const VARIABLES = {
  requestUri: "REQUEST_URI",
  requestUriRaw: "REQUEST_URI_RAW",
  args: "ARGS",
  argsCombinedSize: "ARGS_COMBINED_SIZE",
  argsGet: "ARGS_GET",
  argsGetNames: "ARGS_GET_NAMES",
  argsPost: "ARGS_POST",
  argsPostNames: "ARGS_POST_NAMES",
  filesNames: "FILES_NAMES",
  geo: "GEO",
  remoteAddr: "REMOTE_ADDR",
  queryString: "QUERY_STRING",
  requestBasename: "REQUEST_BASENAME",
  requestBody: "REQUEST_BODY",
  requestCookiesNames: "REQUEST_COOKIES_NAMES",
  requestCookies: "REQUEST_COOKIES",
  requestFilename: "REQUEST_FILENAME",
  requestHeadersNames: "REQUEST_HEADERS_NAMES",
  requestHeaders: "REQUEST_HEADERS",
  requestLine: "REQUEST_LINE",
  requestMethod: "REQUEST_METHOD",
  requestProtocol: "REQUEST_PROTOCOL",
  responseBody: "RESPONSE_BODY",
  responseHeaders: "RESPONSE_HEADERS",
  responseStatus: "RESPONSE_STATUS",
  fingerprint: "FINGERPRINT",
  verifiedBotCategory: "VERIFIED_BOT_CATEGORY",
} as const;

const OPERATORS = {
  beginsWith: 0,
  endsWith: 1,
  contains: 2,
  containsWord: 3,
  strMatch: 4,
  eq: 5,
  ge: 6,
  gt: 7,
  le: 8,
  lt: 9,
  within: 12,
  ipMatch: 13,
  rx: 14,
  strEq: 15,
  detectSqli: 17,
  detectXss: 18,
} as const;

const TRANSFORMATIONS = {
  cmdLine: 1,
  compressWhitespace: 2,
  cssDecode: 3,
  hexEncode: 4,
  htmlEntityDecode: 5,
  jsDecode: 6,
  length: 7,
  lowercase: 8,
  md5: 9,
  normalizePath: 10,
  normalizePathWin: 12,
  removeComments: 14,
  removeNulls: 15,
  removeWhitespace: 16,
  replaceComments: 17,
  sha1: 18,
  urlDecode: 19,
  urlDecodeUni: 20,
  utf8ToUnicode: 21,
} as const;

const SEVERITIES = { notice: 0, warning: 1, critical: 2 } as const;

/**
 * The part of the request (or response) a rule condition inspects, named
 * after the ModSecurity variable: `requestUri` is `REQUEST_URI`,
 * `requestHeaders` is `REQUEST_HEADERS`, and so on. `geo`, `requestBody`,
 * `responseBody` and `fingerprint` need the Advanced Shield plan or higher.
 */
export type RuleVariable = keyof typeof VARIABLES;

/**
 * How a rule condition compares the inspected value with `value`:
 * string matches (`beginsWith`, `endsWith`, `contains`, `containsWord`,
 * `strMatch`, `strEq`, `within`), numbers (`eq`, `ge`, `gt`, `le`, `lt`),
 * `ipMatch` (IPs and CIDR ranges), `rx` (a regular expression), and the
 * injection detectors `detectSqli` and `detectXss` (Advanced plan or higher; no `value`).
 */
export type RuleOperator = keyof typeof OPERATORS;

/** A transformation applied to the inspected value before it is compared. */
export type RuleTransformation = keyof typeof TRANSFORMATIONS;

/** How severe a match is recorded as in the Shield event log. */
export type RuleSeverity = keyof typeof SEVERITIES;

export interface RuleCondition {
  /** What the condition inspects. */
  variable: RuleVariable;
  /**
   * The one entry of a collection variable to inspect, e.g. the header name
   * `User-Agent` for `requestHeaders`, or the cookie name for
   * `requestCookies`. Omit to inspect the whole variable.
   */
  variableKey?: string;
  /** How the inspected value is compared with `value`. */
  operator: RuleOperator;
  /** The value to compare with, e.g. `/login` or `203.0.113.0/24`. */
  value?: string;
  /**
   * Match when the comparison fails instead.
   * @default false
   */
  negate?: boolean;
}

/** The props a custom WAF rule and a rate limit share. */
export interface RuleMatchProps {
  /**
   * What a request must match. The first condition is the rule itself; each
   * further one is chained to it, and all of them must match. The Shield
   * plan caps the number of conditions (5 on Basic, 10 on Advanced).
   */
  conditions: [RuleCondition, ...RuleCondition[]];
  /**
   * Transformations applied to the inspected value before it is compared,
   * in order.
   * @default []
   */
  transformations?: RuleTransformation[];
  /**
   * How severe a match is recorded as in the Shield event log.
   * @default "notice"
   */
  severity?: RuleSeverity;
}

/** The match of a rule in bunny.net's shape, every member set so two can be compared. */
export interface RuleMatch {
  variableTypes: Record<string, string>;
  operatorType: number;
  value: string;
  isNegated: boolean;
  severityType: number;
  transformationTypes: number[];
  chainedRuleConditions: Array<{
    variableTypes: Record<string, string>;
    operatorType: number;
    value: string;
    isNegated: boolean;
  }>;
}

const desiredCondition = (condition: RuleCondition) => ({
  variableTypes: { [VARIABLES[condition.variable]]: condition.variableKey ?? "" },
  operatorType: OPERATORS[condition.operator],
  value: condition.value ?? "",
  isNegated: condition.negate ?? false,
});

export const desiredMatch = (props: RuleMatchProps): RuleMatch => {
  const [first, ...chained] = props.conditions;
  return {
    ...desiredCondition(first),
    severityType: SEVERITIES[props.severity ?? "notice"],
    transformationTypes: (props.transformations ?? []).map((name) => TRANSFORMATIONS[name]),
    chainedRuleConditions: chained.map(desiredCondition),
  };
};

// bunny.net answers an unset member as `null`; the variable map only holds
// the variables that are set.
const observedVariables = (
  variables: shield.CreateCustomWafRuleModelVariableTypes | null | undefined,
) => {
  const set: Record<string, string> = {};
  for (const [name, key] of Object.entries(variables ?? {})) {
    if (typeof key === "string") set[name] = key;
  }
  return set;
};

export const observedMatch = (
  rule: shield.CreateCustomWafRuleModel | shield.CreateWafRateLimitRuleModel | undefined,
): RuleMatch => ({
  variableTypes: observedVariables(rule?.variableTypes),
  operatorType: rule?.operatorType ?? 0,
  value: rule?.value ?? "",
  isNegated: rule?.isNegated ?? false,
  severityType: rule?.severityType ?? 0,
  transformationTypes: [...(rule?.transformationTypes ?? [])],
  chainedRuleConditions: (rule?.chainedRuleConditions ?? []).map((condition) => ({
    variableTypes: observedVariables(condition.variableTypes),
    operatorType: condition.operatorType ?? 0,
    value: condition.value ?? "",
    isNegated: condition.isNegated ?? false,
  })),
});

/** Whether two plain JSON values are the same. Key order matters: build both sides alike. */
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Name of a custom WAF rule or rate limit. bunny.net accepts letters, digits
 * and spaces only ("RuleName and RuleDescription can only accept letters
 * (a-zA-Z) and numbers (0-9)", 2026-12-19), so the generated name has no
 * delimiter.
 */
export const ruleName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, maxLength: 64, delimiter: "" }).pipe(
        // The stack name may carry hyphens, which `createPhysicalName` keeps.
        Effect.map((generated) => generated.replace(/[^a-zA-Z0-9]/g, "")),
      );
