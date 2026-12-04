import * as AIAWS from "@alchemy.run/ai/AWS";
import * as AWS from "@alchemy.run/aws";

/** Which of the service's sessions each of ours is, and which messages were sent. */
export const Sessions = AWS.DynamoDB.Table("Sessions", {
  partitionKey: "pk",
  attributes: { pk: "S" },
});

export const Storage = AIAWS.ClaudeTableStorage(Sessions);
