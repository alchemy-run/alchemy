/**
 * A Domain on AWS: a Vault's keys stored in DynamoDB and wrapped under KMS,
 * and receipts signed with a KMS HMAC key.
 *
 * @module
 */
export { DynamoKeyStore } from "./DynamoKeyStore.ts";
export { KmsKeyWrap } from "./KmsKeyWrap.ts";
export { KmsReceiptKey } from "./KmsReceiptKey.ts";
