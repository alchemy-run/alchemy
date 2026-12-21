import { env, WorkerEntrypoint } from "cloudflare:workers";
import type { Contracts } from "nanocode-ts";
import type { Call, Service } from "nanocode-ts/cloudflare/sandbox";
import interpreter from "nanocode-ts/interpreter.wasm";
import { makeShell, workspaceKey, workspacePrefix, type ShellOptions } from "./Workspace.ts";

type Bindings = { FILES: R2Bucket; RUNNER: Fetcher; SHELL: string };
type Host = Required<Contracts.WorkspaceHost>;

const settings: ShellOptions & { pdf?: boolean } = JSON.parse((env as Bindings).SHELL);
const running = new Map<string, AbortController>();

// A shell per call keeps nothing between calls but the bucket, like the runner's sandboxes.
async function host(bindings: Bindings, call: Call) {
  const shell = await makeShell(
    bindings.FILES,
    await workspacePrefix(call.account, call.object, call.scope),
    bindings.RUNNER,
    {
      ...settings,
      cwd: call.cwd ?? settings.cwd,
      env: call.env,
      maxFileBytes: call.maxFileBytes ?? settings.maxFileBytes,
      wasm: { interpreter },
    },
  );
  return shell.workspace() as Host;
}

async function abortable<A>(call: Call, use: (signal: AbortSignal) => Promise<A>) {
  const controller = new AbortController();
  if (call.runId) running.set(call.runId, controller);
  try {
    return await use(controller.signal);
  } finally {
    if (call.runId && running.get(call.runId) === controller) running.delete(call.runId);
  }
}

/** The SDK's sandbox service over a session's prefix in the FILES bucket. */
export class SandboxRunner extends WorkerEntrypoint<Bindings> implements Service {
  async cancel(runId: string) {
    running.get(runId)?.abort(new Error("sandbox run cancelled"));
  }
  async invalidate() {}
  async read(call: Call, path: string) {
    return (await host(this.env, call)).read(path);
  }
  async readPdf(call: Call, path: string, range?: { first: number; last: number }) {
    if (!settings.pdf) return null;
    const session = await workspacePrefix(call.account, call.object, call.scope);
    workspaceKey(session, path);
    const response = await this.env.RUNNER.fetch("https://runner/pdf", {
      method: "POST",
      body: JSON.stringify({ session, path, range }),
    });
    if (!response.ok) throw new Error(path + ": " + (await response.text()));
    return response.json<{ pageCount: number } & ({ document: string } | { images: string[] })>();
  }
  async readBytes(call: Call, path: string) {
    return (await host(this.env, call)).readBytes(path);
  }
  async remove(call: Call, path: string) {
    return (await host(this.env, call)).remove(path);
  }
  async run(call: Call, request: Parameters<Service["run"]>[1]) {
    return abortable(call, async (signal) => (await host(this.env, call)).run(request, signal));
  }
  async wasm(call: Call, request: Parameters<Service["wasm"]>[1]) {
    return abortable(call, async (signal) => (await host(this.env, call)).wasm(request, signal));
  }
  async write(call: Call, path: string, contents: string) {
    return (await host(this.env, call)).write(path, contents);
  }
  async writeBytes(call: Call, path: string, data: Uint8Array, append?: boolean) {
    return (await host(this.env, call)).writeBytes(path, data, append ?? false);
  }
}

export default { fetch: () => new Response(null, { status: 404 }) };
