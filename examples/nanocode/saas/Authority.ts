interface Grant {
  account: string;
  digest: string;
}
export default {
  async fetch(request: Request, env: { TENANTS: string }) {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { token, account, grant } = (await request.json()) as {
      token?: string;
      account?: string;
      grant?: string;
    };
    const tenants: Grant[] = JSON.parse(env.TENANTS);
    const path = new URL(request.url).pathname;
    if (path === "/active") {
      const active = tenants.some((t) => t.account === account && t.digest === grant);
      return new Response(null, { status: active ? 204 : 403 });
    }
    if (path !== "/authenticate" || !token) return new Response(null, { status: 401 });
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const digest = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    const tenant = tenants.find((t) => t.digest === digest);
    if (!tenant) return new Response(null, { status: 401 });
    return Response.json({ account: tenant.account, grant: digest });
  },
};
