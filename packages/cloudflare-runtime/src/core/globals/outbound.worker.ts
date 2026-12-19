// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.

/**
 * Outbound interceptor at the top of the user Worker's `globalOutbound`
 * chain, ported from Miniflare's `workers/core/outbound.worker.ts`:
 *
 * 1. Every outbound `fetch()` drops `CF-Connecting-IP`. Unlike Miniflare, it
 *    does not add `CF-Worker`: on the edge Cloudflare sets it after the
 *    destination zone's WAF runs, but sent from a developer machine it
 *    reaches the WAF as a forged header, and Cloudflare-fronted sites
 *    answer 403 (alchemy-run/alchemy#2965, findings in the PR).
 * 2. A fetch with `cf.image` transform options (`fetch(url, { cf: { image } })`)
 *    fetches the origin image and transforms it locally with Sharp,
 *    mirroring "transform via Workers". If Sharp can't transform it, the
 *    origin image is returned as is.
 * 3. A fetch back to a loopback address counts its hops in a header and is
 *    answered with 508 past {@link MAX_LOOPBACK_HOPS}. A module workerd can't
 *    dispatch to (an Effect Worker deployed through the props-only
 *    `Cloudflare.Worker(id, { main })`) falls through to this service with
 *    its own localhost URL, which would otherwise loop until the machine
 *    runs out of ports (alchemy-run/alchemy#1232).
 */
interface Env {
  /** Node-side Sharp transform (`globals/CfImage.ts`). */
  CF_IMAGE: Fetcher;
  /** Name of the Worker this outbound belongs to, for the loop error. */
  WORKER_NAME: string;
}

const HEADER_LOOPBACK_HOPS = "Alchemy-Runtime-Loopback-Hops";
const MAX_LOOPBACK_HOPS = 16;

// URL parsing normalizes `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`.
const LOOPBACK_HOST =
  /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/;

const isLoopback = (url: string) => LOOPBACK_HOST.test(new URL(url).hostname.replace(/\.$/, ""));

/** A forged or garbled count (negative, fractional, huge) starts over at 0. */
const loopbackHops = (request: Request) => {
  const hops = Number(request.headers.get(HEADER_LOOPBACK_HOPS) ?? 0);
  return Number.isSafeInteger(hops) && hops >= 0 ? hops : 0;
};

const loopDetected = (request: Request, env: Env) =>
  new Response(
    `Worker "${env.WORKER_NAME}" forwarded ${request.method} ${request.url} back to localhost ${MAX_LOOPBACK_HOPS} times. ` +
      "Either it fetch()es its own URL (a fetch(request) passthrough), or workerd found no handler for the module and sent the request out through the outbound service. " +
      "The second happens when the module is an Alchemy Effect Worker deployed through Cloudflare.Worker(id, { main }), which installs no Effect bridges: " +
      "`yield*` the Effect Worker class in your stack instead.",
    { status: 508, statusText: "Loop Detected" },
  );

const RESIZING_VIA_TOKEN = "image-resizing";

const outboundHeaders = (request: Request) => {
  const headers = new Headers(request.headers);
  headers.delete("CF-Connecting-IP");
  if (isLoopback(request.url)) {
    headers.set(HEADER_LOOPBACK_HOPS, String(loopbackHops(request) + 1));
  } else {
    headers.delete(HEADER_LOOPBACK_HOPS);
  }
  return headers;
};

const resizeImage = async (request: Request, env: Env, image: Record<string, unknown>) => {
  const headers = outboundHeaders(request);
  const via = headers.get("via");
  headers.set("via", via ? `${via}, ${RESIZING_VIA_TOKEN}` : RESIZING_VIA_TOKEN);
  const origin = await fetch(request, { headers });
  if (!origin.ok) {
    return origin;
  }
  const source = await origin.arrayBuffer();
  const form = new FormData();
  form.append("image", new Blob([source]));
  form.append("options", JSON.stringify(image));
  const transformed = await env.CF_IMAGE.fetch("http://localhost/cf-image", {
    method: "POST",
    body: form,
  });
  if (!transformed.ok) {
    const originHeaders = new Headers(origin.headers);
    originHeaders.delete("content-encoding");
    originHeaders.delete("content-length");
    return new Response(source, { status: origin.status, headers: originHeaders });
  }
  return transformed;
};

export default {
  fetch(request: Request, env: Env) {
    if (isLoopback(request.url) && loopbackHops(request) >= MAX_LOOPBACK_HOPS) {
      return loopDetected(request, env);
    }
    const image = (request.cf as { image?: unknown } | undefined)?.image;
    if (typeof image === "object" && image !== null && Object.keys(image).length > 0) {
      return resizeImage(request, env, image as Record<string, unknown>);
    }
    return fetch(request, { headers: outboundHeaders(request) });
  },
};
