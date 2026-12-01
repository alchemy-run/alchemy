export default {
  async fetch(request: Request, env: Record<string, string | undefined>) {
    const name = new URL(request.url).searchParams.get("name") ?? "nobody";
    return new Response(`${env.GREETING} ${name}${env.SECRET ? ` secret=${env.SECRET}` : ""}`, {
      headers: { "content-type": "text/plain" },
    });
  },
};
