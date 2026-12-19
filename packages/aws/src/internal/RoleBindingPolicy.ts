import * as iam from "@distilled.cloud/aws/iam";
import { stableStringify } from "alchemy/Util/stable";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { PolicyStatement } from "../IAM/Policy.ts";
import { fitPolicyStatements, fitPolicyStatementsFurther } from "../IAM/PolicyCompaction.ts";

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
}> {
  override get message() {
    return `Role ${this.roleName} needs ${this.sizeBytes} bytes of inline policy for its bindings, compacted as far as possible; IAM allows ${this.limitBytes} across a role's inline policies. Bind fewer resources to this host, or grant a broader resource (such as a prefix wildcard) in one binding.`;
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

/**
 * The policy document for a host's binding statements: as written when that
 * fits the role's quota, otherwise compacted only as far as it takes, never
 * granting anything the bindings didn't ask for. Fails with
 * {@link RolePolicyTooLarge} when no form fits; it makes no API call, so a
 * provider can check before it changes the role.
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
  return fitted;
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
 */
export const syncRoleBindingPolicy = Effect.fn(function* (
  policy: RoleBindingPolicy & { policyName: string },
) {
  const { roleName, policyName, statements } = policy;
  if (statements.length === 0) {
    return yield* iam
      .deleteRolePolicy({ RoleName: roleName, PolicyName: policyName })
      .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
  }
  const { reserved, budget } = budgetOf(policy);
  let fitted = yield* fitRoleBindingPolicy(policy);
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
    fitted = next;
  }
});
