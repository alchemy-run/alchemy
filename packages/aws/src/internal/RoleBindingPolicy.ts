import * as iam from "@distilled.cloud/aws/iam";
import { stableJsonDocument } from "alchemy/Util/stable";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { PolicyStatement } from "../IAM/Policy.ts";
import {
  fitPolicyStatements,
  fitPolicyStatementsFurther,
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
   * Set when a smaller policy exists that wasn't proved to decide every
   * request as the bindings' statements do: why it wasn't.
   */
  unverified?: string;
}> {
  override get message() {
    return `Role ${this.roleName} needs ${this.sizeBytes} bytes of inline policy for its bindings, compacted as far as possible; IAM allows ${this.limitBytes} across a role's inline policies. Bind fewer resources to this host, or grant a broader resource (such as a prefix wildcard) in one binding.${
      this.unverified === undefined ? "" : ` A smaller policy was not used: ${this.unverified}`
    }`;
  }
}

const sizeOf = (text: string) => new TextEncoder().encode(text).byteLength;

/** The same policy, however its JSON is spaced or its keys are ordered. */
const sameDocument = (a: string, b: string) => stableJsonDocument(a) === stableJsonDocument(b);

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
 * Why a compacted policy isn't known to decide every request as the bindings'
 * statements do: `undefined` when it is proved to.
 *
 * The compactor's own check compares grants as it reads them, so a mistake in
 * how it reads a wildcard would pass it. This asks the native engine of
 * `@alchemy.run/symbolic`, which shares no code with the compactor: it runs
 * every pattern of both policies as one automaton and compares the two on
 * each kind of request there is. Nothing leaves the machine.
 */
const compactionUnproved = Effect.fn(function* (
  statements: readonly PolicyStatement[],
  fitted: FittedPolicy,
) {
  const verdict = yield* Effect.try({
    try: () => JSON.parse(fitted.document!) as unknown,
    catch: () => "it is not JSON.",
  }).pipe(
    // Loaded only for a policy that was compacted: it starts a program, which
    // nothing that only imports this module should have to carry.
    Effect.flatMap((compacted) =>
      Effect.promise(() => import("@alchemy.run/symbolic/Iam")).pipe(
        Effect.flatMap((Iam) => Iam.compare(statements, compacted)),
      ),
    ),
    Effect.catchTag("EngineError", (error) =>
      Effect.fail(`the engine that proves it could not be run (${error.reason}).`),
    ),
    Effect.result,
  );
  if (Result.isFailure(verdict)) return verdict.failure;
  const found = verdict.success;
  if (found.verdict === "equivalent") return undefined;
  if (found.verdict === "unknown") return `it could not be proved the same (${found.reason}).`;
  const { witness } = found;
  return `it decides ${witness.action} on ${witness.resource} differently (${witness.right}, where the bindings' statements ${
    witness.left === "silent" ? "say nothing" : witness.left
  }).`;
});

/** `fitted`, or {@link RolePolicyTooLarge} when it was compacted and isn't proved the same. */
const confirmed = Effect.fn(function* (policy: RoleBindingPolicy, fitted: FittedPolicy) {
  if (fitted.level === "as-written") return fitted;
  const unverified = yield* compactionUnproved(policy.statements, fitted);
  if (unverified === undefined) return fitted;
  const { reserved } = budgetOf(policy);
  return yield* new RolePolicyTooLarge({
    roleName: policy.roleName,
    sizeBytes: fitted.sizeBytes + reserved,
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
 * It writes nothing and calls no API, so a provider can check before it
 * changes the role. A compacted policy is returned only once it is proved to
 * decide every request as `statements` do.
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
    if (observed !== undefined && sameDocument(observed, document)) return;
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
