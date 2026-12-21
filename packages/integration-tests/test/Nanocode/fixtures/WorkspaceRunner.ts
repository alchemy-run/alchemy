/// <reference types="@cloudflare/workers-types" />
import type { RunnerRequest, RunnerResult } from "@alchemy.run/nanocode/Cloudflare/Workspace";

/**
 * Stands in for a Python runner. Like a runner that mounts the session's
 * prefix at /workspace, it reads and writes FILES under `${session}/`, and
 * runs a few fixed programs instead of CPython.
 */
export default {
  async fetch(request: Request, env: { FILES: R2Bucket }) {
    if (new URL(request.url).pathname === "/pdf") return Response.json(await request.json());
    const call: RunnerRequest = await request.json();
    const [program, path = "", text] = call.args;
    const key = call.session + "/" + path;
    const reply = (result: RunnerResult) => Response.json(result);
    switch (program) {
      case "request":
        return reply({ stdout: JSON.stringify(call), stderr: "", exitCode: 0 });
      case "write":
        await env.FILES.put(key, text ?? call.stdin ?? "");
        return reply({ stdout: "", stderr: "", exitCode: 0 });
      case "read": {
        const object = await env.FILES.get(key);
        return object
          ? reply({ stdout: await object.text(), stderr: "", exitCode: 0 })
          : reply({ stdout: "", stderr: "missing " + path, exitCode: 1 });
      }
      case "exit":
        return reply({ stdout: "partial", stderr: "boom", exitCode: Number(path) });
      case "crash":
        return new Response("sandbox failed to start", { status: 500 });
      case "garbage":
        return new Response("not json");
      case "flood":
        return reply({ stdout: "x".repeat(Number(path)), stderr: "", exitCode: 0 });
    }
    return reply({ stdout: "", stderr: "unknown program", exitCode: 2 });
  },
};
