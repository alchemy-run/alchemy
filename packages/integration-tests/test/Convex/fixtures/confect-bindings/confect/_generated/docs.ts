import type { Document } from "@confect/server";
import type schemaDefinition from "./schema";

/**
 * Decoded document from `sends`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SendsDoc = Document.Document<typeof schemaDefinition, "sends">;

/**
 * Map from application table names to the decoded document types returned by the
 * database services. System tables are not included.
 *
 * @category models
 */
export interface Docs {
  sends: SendsDoc;
}
