import type { FederatedCredentialEnv } from "./stack.ts";

/**
 * An async Worker that reads and writes S3 through its `federated_credential`
 * binding: `PUT /<host>/<key>` and `GET /<host>/<key>` forward to
 * `https://<host>/<key>`, which Cloudflare signs for the role the binding
 * names. The Worker holds no AWS credentials.
 */
export default {
  fetch: async (request: Request, env: FederatedCredentialEnv) => {
    const { pathname } = new URL(request.url);
    const [, host, ...key] = pathname.split("/");
    if (!host || key.length === 0) return new Response("ok");
    const target = `https://${host}/${key.join("/")}`;
    try {
      return request.method === "PUT"
        ? await env.AWS.fetch(target, { method: "PUT", body: await request.text() })
        : await env.AWS.fetch(target);
    } catch (error) {
      // The binding throws an `Error` whose message starts with a stable code.
      return new Response(String(error), { status: 502 });
    }
  },
};
