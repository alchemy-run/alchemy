import type * as userProfiles from "@distilled.cloud/anthropic/unstable/beta_user_profiles";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as Stream from "effect/Stream";

/** One version of an eligibility list as the API reports it. */
export type EligibilityListInfo = userProfiles.BetaEligibilityList;

/** Read the eligibility lists Anthropic publishes for a usage policy. */
export interface EligibilityListsClient {
  /** The versions of the list `policy` names, newest first. */
  list(
    policy: string,
  ): Stream.Stream<EligibilityListInfo, userProfiles.ListEligibilityListsError, RuntimeContext>;
  /** The version with this id, or `undefined`. */
  get(
    eligibilityListId: string,
  ): Effect.Effect<
    EligibilityListInfo | undefined,
    userProfiles.GetEligibilityListError,
    RuntimeContext
  >;
  /**
   * A version's file, streamed as it arrives. Compare its length and
   * SHA-256 with the ones the version's `file` reports.
   */
  download(
    eligibilityListId: string,
  ): Stream.Stream<
    Uint8Array,
    userProfiles.DownloadEligibilityListError | HttpClientError.HttpClientError,
    RuntimeContext
  >;
}

/**
 * Read the eligibility lists Anthropic publishes for a usage policy from
 * your own code, so a platform that screens its own end users works from
 * the current version.
 *
 * Only platforms Anthropic has approved for a policy can read its lists;
 * to any other the API answers `NotFound`.
 *
 * ### Reading a list
 * **Example:** Download the newest version of a policy's list
 * ```typescript
 * const lists = yield* Anthropic.ReadEligibilityLists();
 * // in fetch:
 * const newest = yield* lists.list(policy).pipe(Stream.runHead);
 * if (Option.isSome(newest)) {
 *   const bytes = yield* lists.download(newest.value.id).pipe(Stream.runCollect);
 * }
 * ```
 *
 * @binding
 * @product User Profile
 */
export interface ReadEligibilityLists extends Binding.Service<
  ReadEligibilityLists,
  "Anthropic.ReadEligibilityLists",
  () => Effect.Effect<EligibilityListsClient>
> {}

export const ReadEligibilityLists = Binding.Service<ReadEligibilityLists>(
  "Anthropic.ReadEligibilityLists",
);
