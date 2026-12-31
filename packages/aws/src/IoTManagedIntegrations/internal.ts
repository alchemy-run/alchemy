import * as mi from "@distilled.cloud/aws/iot-managed-integrations";
import { diffTags, tagRecord } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import { redactTagValues } from "../internal/RedactedTags.ts";

/**
 * Reconcile the tags on an IoT Managed Integrations resource identified by
 * ARN: diff OBSERVED cloud tags against the desired set and apply only the
 * delta via tagResource/untagResource.
 */
export const syncManagedIntegrationsTags = Effect.fn(function* (
  resourceArn: string,
  observedTags: Record<string, string>,
  desiredTags: Record<string, string>,
) {
  const { upsert, removed } = diffTags(observedTags, desiredTags);
  if (upsert.length > 0) {
    yield* mi.tagResource({
      ResourceArn: resourceArn,
      Tags: redactTagValues(tagRecord(upsert)),
    });
  }
  if (removed.length > 0) {
    yield* mi.untagResource({ ResourceArn: resourceArn, TagKeys: removed });
  }
});
