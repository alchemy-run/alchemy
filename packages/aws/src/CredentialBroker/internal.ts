import * as control from "@distilled.cloud/aws/credentialbroker-control";
import { diffTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

/**
 * Raised when a credential provider pool or credential provider settles in
 * `FAILED`, or can be neither created nor found.
 */
export class CredentialBrokerProvisioningFailed extends Data.TaggedError(
  "CredentialBrokerProvisioningFailed",
)<{
  message: string;
}> {}

/**
 * An SDK input shape with every sensitive field (the SDK types those as
 * `string | Redacted<string>`) narrowed to `Redacted<string>`, so a client
 * secret or a custom token parameter can't be passed as a plain string.
 */
export type RedactedSecrets<T> = T extends string | number | boolean | Date | null | undefined
  ? T
  : {
      [K in keyof T]: Redacted.Redacted<string> extends T[K]
        ? Exclude<T[K], string>
        : RedactedSecrets<T[K]>;
    };

/** Statuses of an asynchronous create, update or delete that is still running. */
export const isTransitional = (status: string): boolean =>
  status === "CREATING" || status === "UPDATING" || status === "DELETING";

/**
 * The plain value of a credential the SDK may hand back as a string or as
 * `Redacted`. `String(redacted)` is `"<redacted>"`, not the value.
 */
export const unredact = (value: string | Redacted.Redacted<string>): string =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Wrap a credential the SDK may hand back as a plain string. */
export const redact = (value: string | Redacted.Redacted<string>): Redacted.Redacted<string> =>
  Redacted.isRedacted(value) ? value : Redacted.make(value);

/**
 * A stable JSON rendering of a configuration, with every `Redacted` unwrapped,
 * for comparing the configuration last deployed with the one wanted now. The
 * API never returns credential values, so they can't be compared with what
 * the cloud holds.
 */
export const fingerprint = (value: unknown): string => JSON.stringify(canonical(value)) ?? "";

// `JSON.stringify` calls a Redacted's `toJSON` ("<redacted>") before any
// replacer sees it, so unwrap by walking the value instead.
const canonical = (value: unknown): unknown => {
  if (Redacted.isRedacted(value)) {
    const plain = Redacted.value(value);
    return canonical(plain);
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonical(item)]),
  );
};

/** The observed tags of a pool or provider, by ARN. A resource that is gone has none. */
export const readCredentialBrokerTags = Effect.fn(function* (resourceArn: string) {
  const response = yield* control
    .listTagsForResource({ resourceArn })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
  const tags: Record<string, string> = {};
  for (const [key, value] of Object.entries(response?.tags ?? {})) {
    if (value !== undefined) tags[key] = value;
  }
  return tags;
});

/** Diff the observed tags of a pool or provider against the desired set and apply the delta. */
export const syncCredentialBrokerTags = Effect.fn(function* (
  resourceArn: string,
  desired: Record<string, string>,
) {
  const observed = yield* readCredentialBrokerTags(resourceArn);
  const { upsert, removed } = diffTags(observed, desired);
  if (upsert.length > 0) {
    yield* control.tagResource({
      resourceArn,
      tags: Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
    });
  }
  if (removed.length > 0) {
    yield* control.untagResource({ resourceArn, tagKeys: removed });
  }
});

/**
 * Bounded retry through `ConflictException`: a pool or provider that is still
 * settling an earlier change refuses the next one. A name that is already
 * taken is not retried: it won't free up. Explicitly typed so the
 * conditional `Retry.Return` type never widens the provider layer's
 * requirements in declaration emit.
 */
export const retryWhileConflict = <A, E extends { readonly _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) =>
      e._tag === "ConflictException" && !("reason" in e && e.reason === "RESOURCE_ALREADY_EXISTS"),
    schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
  });
