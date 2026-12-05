import type { Env } from "./stack.ts";

export default {
  async fetch(_request: Request, env: Env) {
    const data = new TextEncoder().encode("test challenge");
    const signature = await crypto.subtle.sign("HMAC", env.SIGN, data);
    const verified = await crypto.subtle.verify("HMAC", env.VERIFY, signature, data);
    return Response.json({
      verified,
      extractable: env.VERIFY.extractable,
      signature: btoa(String.fromCharCode(...new Uint8Array(signature))),
    });
  },
};
