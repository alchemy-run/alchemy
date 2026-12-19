import * as accessanalyzer from "@distilled.cloud/aws/accessanalyzer";
import * as iam from "@distilled.cloud/aws/iam";
import { stableStringify } from "alchemy/Util/stable";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { PolicyStatement } from "../IAM/Policy.ts";
import {
  fitPolicyStatements,
  fitPolicyStatementsFurther,
  prunedPolicyEvidence,
  type FittedPolicy,
} from "../IAM/PolicyCompaction.ts";

/**
 * IAM's quota on a role's inline policies, counted across all of them
 * (whitespace and policy names excluded).
 */
export const RoleInlinePolicyMaxBytes = 10_240;

/**
 * The grants a host's bindings ask for don't fit its role's inline-policy
 * quota, even compacted as far as they go without changing a grant.
 */
export class RolePolicyTooLarge extends Data.TaggedError("RolePolicyTooLarge")<{
  roleName: string;
  /** The smallest the role's inline policies could be made. */
  sizeBytes: number;
  limitBytes: number;
  /**
   * Set when a smaller policy exists that IAM Access Analyzer didn't confirm
   * grants the same: why it didn't.
   */
  unverified?: string;
}> {
  override get message() {
    return `Role ${this.roleName} needs ${this.sizeBytes} bytes of inline policy for its bindings, compacted as far as possible; IAM allows ${this.limitBytes} across a role's inline policies. Bind fewer resources to this host, or grant a broader resource (such as a prefix wildcard) in one binding.${
      this.unverified === undefined
        ? ""
        : ` A smaller policy, without the grants a wildcard already covers, was not used: ${this.unverified}`
    }`;
  }
}

const sizeOf = (text: string) => new TextEncoder().encode(text).byteLength;

const sameDocument = (a: string, b: string) =>
  Effect.try(() => stableStringify(JSON.parse(a)) === stableStringify(JSON.parse(b))).pipe(
    Effect.orElseSucceed(() => false),
  );

interface RoleBindingPolicy {
  roleName: string;
  /** Every statement the host's bindings ask for. */
  statements: readonly PolicyStatement[];
  /** Inline policies Alchemy writes to the same role, which share its quota. */
  otherPolicies?: readonly string[];
}

const budgetOf = ({ otherPolicies = [] }: RoleBindingPolicy) => {
  const reserved = otherPolicies.reduce((total, policy) => total + sizeOf(policy), 0);
  return { reserved, budget: RoleInlinePolicyMaxBytes - reserved };
};

/** The one level at which grants were removed, not only regrouped. */
const isPruned = (fitted: FittedPolicy) => fitted.level === "pruned";

/**
 * Whether a pruned policy still allows everything the bindings asked for,
 * as decided by IAM Access Analyzer: `undefined` when it does, otherwise why
 * that isn't known.
 *
 * Regrouping grants is checked by comparing them as sets, which needs no
 * reasoning. Pruning rests on which requests a wildcard matches, so a pruned
 * policy is written only once AWS's own automated reasoning agrees with it.
 *
 * TODO(https://github.com/alchemy-run/alchemy/issues/4650): decide this
 * locally with a solver instead of an API call per deploy, which needs the
 * `access-analyzer:CheckNoNewAccess` permission and a network round trip.
 */
const pruningUnverified = Effect.fn(function* (statements: readonly PolicyStatement[]) {
  const evidence = yield* Effect.sync(() => prunedPolicyEvidence(statements));
  if (evidence === undefined) {
    return "it is too long for IAM Access Analyzer to check.";
  }
  // One at a time: Access Analyzer throttles a burst of calls.
  for (const removed of evidence.removed) {
    const reason = yield* accessanalyzer
      .checkNoNewAccess({
        existingPolicyDocument: Redacted.make(evidence.existing),
        newPolicyDocument: Redacted.make(removed),
        policyType: "IDENTITY_POLICY",
      })
      .pipe(
        Effect.map((response) =>
          response.result === "PASS"
            ? undefined
            : `IAM Access Analyzer found it allows less than the bindings ask for${
                response.message === undefined ? "." : ` (${response.message}).`
              }`,
        ),
        Effect.catchTag("AccessDeniedException", () =>
          Effect.succeed(
            "checking it needs the access-analyzer:CheckNoNewAccess permission, which these credentials lack.",
          ),
        ),
        Effect.catchTag(
          ["ValidationException", "InvalidParameterException", "UnprocessableEntityException"],
          (error) => Effect.succeed(`IAM Access Analyzer could not check it (${error.message}).`),
        ),
      );
    if (reason !== undefined) return reason;
  }
  return undefined;
});

/** `fitted`, or {@link RolePolicyTooLarge} when it was pruned and can't be confirmed. */
const confirmed = Effect.fn(function* (policy: RoleBindingPolicy, fitted: FittedPolicy) {
  if (!isPruned(fitted)) return fitted;
  const unverified = yield* pruningUnverified(policy.statements);
  if (unverified === undefined) return fitted;
  const { reserved } = budgetOf(policy);
  return yield* new RolePolicyTooLarge({
    roleName: policy.roleName,
    // The smallest policy that keeps every grant as written.
    sizeBytes: fitPolicyStatements(policy.statements, 0, "scalar").sizeBytes + reserved,
    limitBytes: RoleInlinePolicyMaxBytes,
    unverified,
  });
});

/**
 * The policy document for a host's binding statements: as written when that
 * fits the role's quota, otherwise compacted only as far as it takes, never
 * granting anything the bindings didn't ask for. Fails with
 * {@link RolePolicyTooLarge} when no form fits.
 *
 * It writes nothing, so a provider can check before it changes the role. The
 * one call it can make is to IAM Access Analyzer, and only for a policy that
 * fits no other way than with grants a wildcard covers removed.
 */
export const fitRoleBindingPolicy = Effect.fn(function* (policy: RoleBindingPolicy) {
  const { reserved, budget } = budgetOf(policy);
  const fitted = yield* Effect.sync(() => fitPolicyStatements(policy.statements, budget));
  if (!fitted.fits) {
    return yield* new RolePolicyTooLarge({
      roleName: policy.roleName,
      sizeBytes: fitted.sizeBytes + reserved,
      limitBytes: RoleInlinePolicyMaxBytes,
    });
  }
  return yield* confirmed(policy, fitted);
});

/**
 * Converge a role's binding policy on what its host's bindings ask for.
 *
 * - No statements: the policy is deleted.
 * - The role already holds the document: nothing is written.
 * - IAM rejects a document for size (inline policies Alchemy doesn't know of
 *   share the quota): the next smaller form is tried, and
 *   {@link RolePolicyTooLarge} is raised once none is left. A rejected write
 *   leaves the policy as it was.
 *
 * `fitted` is the result of {@link fitRoleBindingPolicy} for the same policy,
 * when the provider already has it.
 */
export const syncRoleBindingPolicy = Effect.fn(function* (
  policy: RoleBindingPolicy & { policyName: string; fitted?: FittedPolicy },
) {
  const { roleName, policyName, statements } = policy;
  if (statements.length === 0) {
    return yield* iam
      .deleteRolePolicy({ RoleName: roleName, PolicyName: policyName })
      .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
  }
  const { reserved, budget } = budgetOf(policy);
  let fitted = policy.fitted ?? (yield* fitRoleBindingPolicy(policy));
  const observed = yield* iam.getRolePolicy({ RoleName: roleName, PolicyName: policyName }).pipe(
    Effect.map((found) => decodeURIComponent(found.PolicyDocument)),
    Effect.catchTag("NoSuchEntityException", () => Effect.undefined),
  );
  for (;;) {
    const document = fitted.document!;
    if (observed !== undefined && (yield* sameDocument(observed, document))) return;
    const written = yield* iam
      .putRolePolicy({ RoleName: roleName, PolicyName: policyName, PolicyDocument: document })
      .pipe(
        Effect.as(true),
        Effect.catchTag("LimitExceededException", () => Effect.succeed(false)),
      );
    if (written) return;
    const previous = fitted;
    const next = yield* Effect.sync(() => fitPolicyStatementsFurther(statements, budget, previous));
    if (next === undefined) {
      return yield* new RolePolicyTooLarge({
        roleName,
        sizeBytes: previous.sizeBytes + reserved,
        limitBytes: RoleInlinePolicyMaxBytes,
      });
    }
    fitted = yield* confirmed(policy, next);
  }
});
