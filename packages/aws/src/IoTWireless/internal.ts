import * as iotw from "@distilled.cloud/aws/iot-wireless";
import { diffTags, tagRecord } from "alchemy/Tags";
import { stableJson } from "alchemy/Util/stable";
import * as Effect from "effect/Effect";

/**
 * Read the observed tags for any IoT Wireless resource ARN. Tag reads are
 * best-effort — a race with deletion (or a missing-tags edge) degrades to an
 * empty record rather than failing the lifecycle operation.
 */
export const readIotWirelessTags = (arn: string) =>
  iotw.listTagsForResource({ ResourceArn: arn }).pipe(
    Effect.map((r) => tagRecord(r.Tags ?? [])),
    Effect.orElseSucceed(() => ({})),
  );

/**
 * Converge the tags on an IoT Wireless resource to `desired`, diffing against
 * the OBSERVED cloud tags so adoption converges.
 */
export const syncIotWirelessTags = Effect.fn(function* (
  arn: string,
  desired: Record<string, string>,
) {
  const current = yield* readIotWirelessTags(arn);
  const { upsert, removed } = diffTags(current, desired);
  if (upsert.length > 0) {
    yield* iotw.tagResource({ ResourceArn: arn, Tags: upsert });
  }
  if (removed.length > 0) {
    yield* iotw.untagResource({ ResourceArn: arn, TagKeys: removed });
  }
});

export const sameShape = (l: unknown, r: unknown) => stableJson(l) === stableJson(r);
