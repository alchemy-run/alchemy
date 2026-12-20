import type * as Presign from "@distilled.cloud/aws/Presign";

export {
  R2Error,
  type Conditional,
  type GetOptions,
  type ListOptions,
  type MultipartOptions,
  type MultipartUpload,
  type ObjectBody,
  type Objects,
  type PutOptions,
  type R2Object,
  type UploadedPart,
  type UploadPartOptions,
} from "alchemy/Workers/Workerd/R2";

/**
 * Failure while minting a presigned URL (`PresignGetObject` /
 * `PresignPutObject`): an input the S3 API would refuse, a malformed URL or
 * header, or a WebCrypto error.
 */
export type PresignError = Presign.PresignRequestError;
