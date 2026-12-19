import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { R2Bucket } from "@cloudflare/workers-types";

interface Env {
  BUCKET: R2Bucket;
  /** `Cloudflare.R2.S3Credentials(bucket, { access: "read-write" })` — a JSON string. */
  BUCKET_S3: string;
}

/**
 * A Worker with SPA assets and an R2 bucket on the S3 endpoint, run only
 * under `alchemy dev`. It hands the local S3 credentials to the test, which
 * signs its own S3 requests, and reads objects back through the binding.
 *
 * - `GET /s3-credentials` → `Cloudflare.R2.S3CredentialsValue`
 * - `GET /head?key=` → `{ sha256 }`, the hex SHA-256 checksum R2 kept
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/s3-credentials":
        return Response.json(JSON.parse(env.BUCKET_S3) as Cloudflare.R2.S3CredentialsValue);
      case "/head": {
        const object = await env.BUCKET.head(url.searchParams.get("key") ?? "");
        const sha256 = object?.checksums.sha256;
        return Response.json({
          sha256:
            sha256 === undefined
              ? null
              : [...new Uint8Array(sha256)].map((b) => b.toString(16).padStart(2, "0")).join(""),
        });
      }
      default:
        return new Response("worker", { status: 404 });
    }
  },
};
