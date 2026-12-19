import type { AsyncWorkerEnv } from "./stack.ts";

/**
 * Async (non-Effect) Worker fixture for the Cloudflare Media Transformations
 * binding declared via `env: { MEDIA: Cloudflare.Stream.Media() }`. `InferEnv`
 * maps it to the native `MediaBinding`.
 */
export default {
  async fetch(request: Request, env: AsyncWorkerEnv): Promise<Response> {
    return env.MEDIA.input(request.body!)
      .transform({ width: 320 })
      .output({ mode: "video" })
      .response();
  },
};
