/// <reference types="@cloudflare/workers-types" />
import {
  deleteWorkspace,
  makeShell,
  sessionWorkspacePrefix,
  workspaceKey,
  workspacePrefix,
  type ShellOptions,
} from "@alchemy.run/nanocode/Cloudflare/Workspace";
import type { SandboxRunner } from "@alchemy.run/nanocode/Cloudflare/WorkspaceSandbox";
import { DurableObject } from "cloudflare:workers";

type Service = Pick<SandboxRunner, "run" | "read" | "readPdf" | "write" | "remove">;
type Call = Parameters<Service["run"]>[0];
type Invocation = {
  [K in keyof Service]: {
    op: "sandbox";
    method: K;
    call: Call;
    args: Parameters<Service[K]> extends [Call, ...infer A] ? A : never;
  };
}[keyof Service];

type Env = {
  FILES: R2Bucket;
  RUNNER: Fetcher;
  SANDBOX: Service;
  SESSIONS: DurableObjectNamespace;
  SECRET: string;
};

type Body =
  | { op: "exec"; session: string; script: string; stdin?: string; options?: ShellOptions }
  | { op: "prefix"; account: string; scope: string[] }
  | { op: "object"; account: string; name: string }
  | { op: "upload"; account: string; name: string; path: string; text: string }
  | { op: "keys"; prefix: string }
  | { op: "put"; key: string; text: string }
  | { op: "delete"; session: string }
  | Invocation;

function sandbox(service: Service, input: Invocation) {
  switch (input.method) {
    case "run":
      return service.run(input.call, ...input.args);
    case "read":
      return service.read(input.call, ...input.args);
    case "readPdf":
      return service.readPdf(input.call, ...input.args);
    case "write":
      return service.write(input.call, ...input.args);
    case "remove":
      return service.remove(input.call, ...input.args);
  }
}

/** Gives the session namespace an object class, so ids derive as an Agent's do. */
export class Session extends DurableObject {}

/** Drives Nanocode's R2 workspace: a shell, the split sandbox service and the prefix helpers. */
export default {
  async fetch(request: Request, env: Env) {
    const body: Body = await request.json();
    try {
      switch (body.op) {
        case "exec": {
          const shell = await makeShell(env.FILES, body.session, env.RUNNER, body.options);
          return Response.json(
            await shell.exec(body.script, body.stdin === undefined ? {} : { stdin: body.stdin }),
          );
        }
        case "prefix":
          return Response.json(await workspacePrefix(body.account, ...body.scope));
        case "object":
          return Response.json(
            env.SESSIONS.idFromName(JSON.stringify([body.account, body.name])).toString(),
          );
        case "upload": {
          const prefix = await sessionWorkspacePrefix(env.SESSIONS, body.account, body.name);
          await env.FILES.put(workspaceKey(prefix, body.path), body.text);
          return Response.json(prefix);
        }
        case "keys": {
          const { objects } = await env.FILES.list({ prefix: body.prefix });
          return Response.json(objects.map(({ key }) => key));
        }
        case "put":
          await env.FILES.put(body.key, body.text);
          return Response.json(null);
        case "delete":
          await deleteWorkspace(env.FILES, body.session);
          return Response.json(null);
        case "sandbox":
          return Response.json((await sandbox(env.SANDBOX, body)) ?? null);
      }
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 });
    }
  },
};
