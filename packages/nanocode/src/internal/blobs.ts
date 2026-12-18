import { Cas } from "nanocode-ts/cloudflare";

export interface BlobEnv {
  BLOBS?: Cas.R2Bucket;
  BLOB_THRESHOLD?: string;
}

export function blobs(account: string, env: BlobEnv): ReturnType<typeof Cas.r2> | undefined {
  if (env.BLOBS)
    return Cas.r2(env.BLOBS, { prefix: "nanocode/" + encodeURIComponent(account) + "/" });
}
