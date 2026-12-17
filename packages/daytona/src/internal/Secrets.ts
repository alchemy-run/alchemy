import * as secrets from "@distilled.cloud/daytona/v2/secrets";
import { deepEqual } from "alchemy/Diff";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { SecretAttributes } from "../Secret.ts";

const hashSecretValue = (value: string | Redacted.Redacted<string>) =>
  sha256(Redacted.isRedacted(value) ? Redacted.value(value) : value);

export const toSecretAttributes = (s: secrets.Secret, valueHash: string): SecretAttributes => ({
  name: s.name,
  allowedDomains: s.allowed_domains,
  description: s.description ?? undefined,
  createdAt: s.created_at,
  updatedAt: s.updated_at,
  valueHash,
});

export const getSecretByName = (name: string) =>
  secrets.getSecret({ name }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const normalizeDomains = (domains: ReadonlyArray<string>) =>
  [...new Set(domains.map((d) => d.trim().toLowerCase().replace(/\.$/, "")))].sort();

export const ensureSecret = Effect.fn(function* (input: {
  readonly name: string;
  readonly value: string | Redacted.Redacted<string>;
  readonly allowedDomains: string[];
  readonly description?: string | undefined;
  readonly existing?: secrets.Secret | undefined;
  readonly knownHash?: string | undefined;
  /**
   * When `true` (no prior state, or the secret was observed missing), issue
   * `PUT` with `If-None-Match: *` directly and let `SecretAlreadyExists` /
   * `PreconditionFailed` propagate so a racing foreign secret is never
   * overwritten without `--adopt`.
   */
  readonly createOnly?: boolean | undefined;
}) {
  const valueHash = yield* hashSecretValue(input.value);
  const value = Redacted.isRedacted(input.value) ? input.value : Redacted.make(input.value);
  if (input.createOnly) {
    const created = yield* secrets.setSecret({
      name: input.name,
      ifNoneMatch: "*",
      value,
      allowed_domains: input.allowedDomains,
      description: input.description,
    });
    return toSecretAttributes(created, valueHash);
  }
  const existing = input.existing ?? (yield* getSecretByName(input.name));
  if (existing === undefined) {
    const created = yield* secrets
      .setSecret({
        name: input.name,
        ifNoneMatch: "*",
        value,
        allowed_domains: input.allowedDomains,
        description: input.description,
      })
      .pipe(Effect.catchTag(["SecretAlreadyExists", "PreconditionFailed"], () => Effect.undefined));
    if (created !== undefined) return toSecretAttributes(created, valueHash);
  }
  const current = existing ?? (yield* getSecretByName(input.name));
  if (current === undefined) {
    // Re-create if a concurrent delete removed it between observe and sync,
    // still guarding against racing into a foreign secret with `If-None-Match: *`.
    const recreated = yield* secrets.setSecret({
      name: input.name,
      ifNoneMatch: "*",
      value,
      allowed_domains: input.allowedDomains,
      description: input.description,
    });
    return toSecretAttributes(recreated, valueHash);
  }
  const domainsChanged = !deepEqual(
    normalizeDomains(input.allowedDomains),
    normalizeDomains(current.allowed_domains),
  );
  const desiredDescription = input.description ?? null;
  const currentDescription = current.description ?? null;
  const descriptionChanged = desiredDescription !== currentDescription;
  const valueChanged = input.knownHash !== valueHash;
  if (!domainsChanged && !descriptionChanged && !valueChanged) {
    return toSecretAttributes(current, valueHash);
  }
  // Daytona requires `value` whenever `allowed_domains` widens beyond the
  // stored scope.
  const updated = yield* secrets.updateSecret({
    name: current.name,
    // Always send the value: a metadata-only patch would otherwise record a new
    // `updated_at` against a value someone may have just rotated.
    value,
    allowed_domains: domainsChanged ? input.allowedDomains : undefined,
    description: descriptionChanged ? desiredDescription : undefined,
  });
  return toSecretAttributes(updated, valueHash);
});
