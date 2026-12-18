import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** Drop the `undefined` values the SDK's tag maps allow. */
export const tagsOf = (
  tags: { [key: string]: string | undefined } | undefined,
): Record<string, string> => {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (value !== undefined) record[key] = value;
  }
  return record;
};

/** The tags on a Customer Profiles resource, read from the cloud. */
export const readProfileTags = (resourceArn: string) =>
  customerProfiles
    .listTagsForResource({ resourceArn })
    .pipe(Effect.map((response) => tagsOf(response.tags)));

/** Apply the difference between the observed and the desired tags. */
export const syncProfileTags = Effect.fn(function* (
  resourceArn: string,
  observed: Record<string, string>,
  desired: Record<string, string>,
) {
  const { upsert, removed } = diffTags(observed, desired);
  if (upsert.length > 0) {
    yield* customerProfiles.tagResource({
      resourceArn,
      tags: Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
    });
  }
  if (removed.length > 0) {
    yield* customerProfiles.untagResource({ resourceArn, tagKeys: removed });
  }
});

/** The name of every domain in the account and region. ListDomains has no paginator. */
export const listDomainNames = Stream.paginate(undefined as string | undefined, (NextToken) =>
  customerProfiles
    .listDomains({ NextToken })
    .pipe(
      Effect.map(
        (page) =>
          [
            (page.Items ?? []).map((item) => item.DomainName),
            page.NextToken ? Option.some(page.NextToken) : Option.none<string | undefined>(),
          ] as const,
      ),
    ),
).pipe(
  Stream.runCollect,
  Effect.map((chunk) => Array.from(chunk)),
);
