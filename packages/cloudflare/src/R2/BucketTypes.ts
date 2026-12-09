import type * as SigV4 from "@distilled.cloud/aws4signer";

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

export type PresignError = SigV4.SigningError;
