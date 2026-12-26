import type { App } from "nanocode-ts/cloudflare";
export function post(
  service: App.PrivateBinding,
  path: string,
  value: unknown,
  signal?: AbortSignal,
) {
  return service.fetch(
    new Request("https://agent.internal/" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
      signal,
      redirect: "manual",
    }),
  );
}

export async function active(account: string, grant: unknown, env: { AUTH?: App.PrivateBinding }) {
  if (!env.AUTH) return true;
  return (await post(env.AUTH, "active", { account, grant })).status === 204;
}
