import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { requestWorker, waitUntilStable } from "../../Cloudflare/Utils/WorkerRequest.ts";

/**
 * Wait until new `workers.dev` URLs answer from their Workers on every edge
 * host asked. A socket or an SDK call can't tell another host's placeholder
 * from a refusal. A kept-alive connection only asks one host, so each probe
 * opens its own.
 */
export const serving = (...urls: readonly string[]) =>
  Effect.forEach(
    urls,
    (url) => {
      const probe = requestWorker(
        HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("connection", "close")),
        { times: 0 },
      ).pipe(
        Effect.as(true),
        Effect.catchTag("WorkerNotPropagated", () => Effect.succeed(false)),
      );
      return waitUntilStable(
        url,
        Effect.all(Array(6).fill(probe) as Array<typeof probe>, { concurrency: "unbounded" }).pipe(
          Effect.map((answers) => answers.every(Boolean)),
        ),
        { consecutive: 5, timeout: "60 seconds" },
      );
    },
    { concurrency: "unbounded", discard: true },
  );
