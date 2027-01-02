import type * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import type { SandboxLifecyclePolicy, SandboxNetworkPolicy, SandboxSecretRef } from "../Sandbox.ts";
import { resolved, type Ref } from "./Ref.ts";
import { toSeconds } from "./Wait.ts";

/** Request shapes shared by the `Sandbox` resource and runtime `CreateSandbox`. */

export const resolveSecretName = (ref: Ref<SandboxSecretRef>): string => {
  const val = resolved(ref);
  return typeof val === "string" ? val : val.name;
};

export const toNetworkPolicyRequest = (
  policy: SandboxNetworkPolicy | undefined,
): sandboxes.SetSandboxNetworkPolicyRequest | undefined => {
  if (policy === undefined) return undefined;
  return {
    block_all: policy.blockAll,
    allow_cidrs: policy.allowCidrs,
    allow_domains: policy.allowDomains,
    outbound_proxy: policy.outboundProxy
      ? {
          url: policy.outboundProxy.url,
          credentials_secret: policy.outboundProxy.credentialsSecret
            ? resolveSecretName(policy.outboundProxy.credentialsSecret)
            : undefined,
        }
      : undefined,
  };
};

/**
 * `programTimeoutSeconds`: the timeout a sandbox serving a program gets when
 * `policy.timeout` is unset. The wall-clock timeout can't be turned off, and the
 * platform default (300 s) would pause or delete the server, so it gets the
 * longest timeout the organization allows instead.
 */
export const toLifecyclePolicyRequest = (
  policy: SandboxLifecyclePolicy | undefined,
  hasMain: boolean,
  programTimeoutSeconds?: number,
): sandboxes.UpdateSandboxLifecyclePolicyRequest | undefined => {
  if (policy === undefined) {
    // A sandbox running a program should stay alive while running unless configured otherwise.
    return hasMain
      ? { idle_expiry_seconds: -1, timeout_seconds: programTimeoutSeconds }
      : undefined;
  }
  const rawIdle =
    policy.idleTimeout === undefined
      ? hasMain
        ? -1
        : undefined
      : policy.idleTimeout === -1
        ? -1
        : toSeconds(policy.idleTimeout);
  // Daytona clamps `0` to 60s and reserves `-1` for disabling idle expiry.
  const idle = rawIdle === 0 ? -1 : rawIdle;
  return {
    idle_expiry_seconds: idle,
    on_idle_timeout: policy.onIdleTimeout,
    timeout_seconds:
      policy.timeout === undefined && hasMain ? programTimeoutSeconds : toSeconds(policy.timeout),
    on_timeout: policy.onTimeout,
    wake_on_request: policy.wakeOnRequest,
  };
};

export const toSecretAttachments = (
  secretsMap: Record<string, Ref<SandboxSecretRef>> | undefined,
): sandboxes.SandboxSecretAttachment[] =>
  Object.entries(secretsMap ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([env, ref]) => {
      const name = resolveSecretName(ref);
      return env === name ? { name } : { name, env };
    });
