import * as crypto from "node:crypto";

export interface ContractServer {
  readonly url: string;
  readonly toolboxUrl: string;
  readonly stats: {
    networkPolicyStaleRetries: number;
    secretsStaleRetries: number;
    presignedPutBytes: number;
    tokenExchanges: number;
    waitPolls: number;
    processSignals: number;
    deletingVolumePolls: number;
    lastLifecyclePatch: Record<string, unknown> | undefined;
    requests: Array<{ method: string; path: string; tokenKind: string }>;
  };
  readonly getProjectApiKeys: () => ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly sync_to_v0: boolean;
    readonly revoked_at: string | null;
    readonly project_permissions: ReadonlyArray<string>;
  }>;
  readonly getSandboxPorts: (sandboxId: string) => ReadonlyArray<{
    readonly port: number;
    readonly public: boolean;
  }>;
  readonly getSandboxSecrets: (
    sandboxId: string,
  ) => ReadonlyArray<{ readonly name: string; readonly env: string }>;
  readonly getOrgMemberRoles: (orgId: string, userId: string) => ReadonlyArray<string> | undefined;
  readonly seedSecret: (name: string, value: string, allowedDomains?: string[]) => void;
  readonly getSecretValue: (name: string) => string | undefined;
  readonly seedForeignProject: (orgId: string, name: string) => string;
  readonly seedForeignProjectApiKey: (projectId: string, name: string) => string;
  readonly seedForeignSandbox: (
    name: string,
    options?: {
      readonly labels?: Record<string, string>;
      readonly ports?: ReadonlyArray<{ readonly port: number; readonly public: boolean }>;
    },
  ) => string;
  readonly getSandboxLabels: (sandboxId: string) => Record<string, string> | undefined;
  readonly deleteProjectById: (projectId: string) => void;
  readonly close: () => void;
}

const nowIso = () => new Date().toISOString();

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const err = (status: number, code: string, message: string) =>
  json({ code, message, source: "DAYTONA_API" }, status);

const pageOf = <K extends string, T>(key: K, items: T[]) => ({
  [key]: items,
  next_cursor: null,
});

const searchPageOf = <K extends string, T>(key: K, items: T[]) => ({
  [key]: items,
  next_cursor: null,
  total: items.length,
  total_relation: "eq" as const,
});

/**
 * In-process Daytona v2 HTTP contract server implementing the wire shapes
 * decoded by `@distilled.cloud/daytona-v2`. Used by `Contract.test.ts` to run
 * the real Alchemy plan/apply/lookup/destroy engine end-to-end locally.
 */
export const startContractServer = (): ContractServer => {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${String(seq++).padStart(4, "0")}`;

  const defaultOrgId = "org_local_0001";
  const defaultProjectId = "prj_local_0001";
  const defaultRegionId = "reg_earth_0001";

  const stats: ContractServer["stats"] = {
    networkPolicyStaleRetries: 0,
    secretsStaleRetries: 0,
    presignedPutBytes: 0,
    tokenExchanges: 0,
    waitPolls: 0,
    processSignals: 0,
    deletingVolumePolls: 0,
    lastLifecyclePatch: undefined,
    requests: [],
  };

  // In-memory state matching Daytona v2 models.
  const volumes = new Map<string, any>();
  const secrets = new Map<string, any>();
  const secretValues = new Map<string, string>();
  const registries = new Map<string, any>();
  const buildContexts = new Map<string, any>();
  const images = new Map<string, any>();
  const snapshots = new Map<string, any>();
  const sandboxes = new Map<string, any>();
  const sandboxNetworkPolicies = new Map<
    string,
    { revision: number; policy: any; failedOnce: boolean }
  >();
  const sandboxSecrets = new Map<
    string,
    { revision: number; secrets: any[]; failedOnce: boolean }
  >();
  const sandboxPorts = new Map<string, Map<number, any>>();
  const sandboxFiles = new Map<string, Map<string, Uint8Array>>();
  const sandboxProcesses = new Map<string, Map<string, any>>();
  const reservations = new Map<string, any>();

  const orgs = new Map<string, any>([
    [
      defaultOrgId,
      {
        id: defaultOrgId,
        name: "Local Test Org",
        personal: false,
        suspended: false,
        created_at: nowIso(),
        updated_at: nowIso(),
        preview_warning: { enabled: true },
        audit_logs_config: { enabled: false, retention_days: 30 },
        macos_settings: { enabled: false },
      },
    ],
    [
      "org_foreign_0001",
      {
        id: "org_foreign_0001",
        name: "Existing Foreign Org",
        personal: false,
        suspended: false,
        created_at: nowIso(),
        updated_at: nowIso(),
        preview_warning: { enabled: true },
        audit_logs_config: { enabled: false, retention_days: 30 },
        macos_settings: { enabled: false },
      },
    ],
  ]);
  const orgWebhooks = new Map<string, any>();
  const orgOtel = new Map<string, any>();
  const orgRoles = new Map<string, any>();
  const orgMembers = new Map<string, any>([
    [
      `${defaultOrgId}:usr_alice`,
      {
        org_id: defaultOrgId,
        user_id: "usr_alice",
        email: "alice@example.com",
        name: "Alice",
        roles: ["viewer"],
        org_permissions: [],
        assignable_project_permissions: [],
        joined_at: nowIso(),
      },
    ],
  ]);
  const orgInvitations = new Map<string, any>();
  const orgServiceAccounts = new Map<string, any>();
  const orgApiKeys = new Map<string, any>();
  const orgRegions = new Map<string, any>();
  const regionRegTokens = new Map<string, any>();
  const regionProxyTokens = new Map<string, any>();

  const projects = new Map<string, any>([
    [
      defaultProjectId,
      {
        id: defaultProjectId,
        org_id: defaultOrgId,
        name: "Default Project",
        created_at: nowIso(),
        updated_at: nowIso(),
      },
    ],
  ]);
  const projectBudgets = new Map<string, any>();
  const projectDataPolicies = new Map<string, any>();
  const projectLifecyclePolicies = new Map<string, any>();
  const projectLimits = new Map<string, any>();
  const projectMembers = new Map<string, any>();
  const projectServiceAccounts = new Map<string, any>();
  const projectApiKeys = new Map<string, any>();

  let baseUrl = "";

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const method = req.method;

      const readJson = async () => {
        const text = await req.text();
        return text ? (JSON.parse(text) as Record<string, any>) : {};
      };

      const bearerToken = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const isUserJwt = bearerToken.startsWith("eyJ");
      const isPlatformToken = bearerToken.startsWith("plat_");
      const isOrgKeyToken = bearerToken.startsWith("dtno_");
      const isProjectKeyToken =
        bearerToken.startsWith("dtn_pk_") || bearerToken.startsWith("dtn_v2_");
      const isSandboxToken = bearerToken.startsWith("sbxtok_");
      const tokenKind = isUserJwt
        ? "user_jwt"
        : isPlatformToken
          ? "platform_token"
          : isOrgKeyToken
            ? "org_key"
            : isProjectKeyToken
              ? "api_key"
              : isSandboxToken
                ? "sandbox_token"
                : "none";
      stats.requests.push({ method, path, tokenKind });

      const requireUserJwt = () =>
        isUserJwt
          ? undefined
          : err(401, "UNAUTHORIZED", `Endpoint ${method} ${path} requires user_jwt`);
      const requireDataPlane = () =>
        isProjectKeyToken || isPlatformToken
          ? undefined
          : err(
              401,
              "UNAUTHORIZED",
              `Endpoint ${method} ${path} requires api_key or platform_token`,
            );

      // ---- RFC 8693 JWT -> platform_token exchange ----
      if (method === "POST" && path === "/auth/token") {
        if (!isUserJwt) return err(401, "UNAUTHORIZED", "Token exchange requires user_jwt");
        stats.tokenExchanges += 1;
        return json({
          access_token: `plat_local_${seq++}`,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      // ---- Presigned upload target (for BuildContext) ----
      const presigned = path.match(/^\/presigned-upload\/([^/]+)\/(\d+)$/);
      if (presigned && method === "PUT") {
        const buf = new Uint8Array(await req.arrayBuffer());
        stats.presignedPutBytes += buf.byteLength;
        return new Response(null, { status: 200 });
      }

      // ---- Preview port echo target ----
      const previewEcho = path.match(/^\/preview-echo\/([^/]+)\/(\d+)(.*)$/);
      if (previewEcho) {
        return json({
          sandboxId: previewEcho[1],
          port: Number(previewEcho[2]),
          path: previewEcho[3] || "/",
          previewToken: req.headers.get("x-daytona-preview-token"),
        });
      }

      // ---- API key caller context (`api_key` ONLY per OpenAPI) ----
      if (method === "GET" && path === "/api-keys/current") {
        if (!isProjectKeyToken) {
          return err(401, "UNAUTHORIZED", "GET /api-keys/current requires a project api_key");
        }
        return json({
          id: "key_deployer",
          project_id: defaultProjectId,
          name: "deployer",
          project_permissions: ["*"],
          org_permissions: ["*"],
          context: {
            org_id: defaultOrgId,
            org_name: "Local Test Org",
            project_id: defaultProjectId,
            project_name: "Default Project",
          },
        });
      }

      // ---- Toolbox proxy: /toolbox/{sandboxId}/... ----
      const tb = path.match(/^\/toolbox\/([^/]+)(\/.*)$/);
      if (tb) {
        const sbxId = decodeURIComponent(tb[1]!);
        const sub = tb[2]!;
        if (!sandboxes.has(sbxId)) return err(404, "not_found", "Sandbox not found");
        const filesMap = sandboxFiles.get(sbxId) ?? new Map<string, Uint8Array>();
        sandboxFiles.set(sbxId, filesMap);
        const procMap = sandboxProcesses.get(sbxId) ?? new Map<string, any>();
        sandboxProcesses.set(sbxId, procMap);

        // Processes
        if (method === "POST" && sub === "/processes") {
          const body = await readJson();
          const pid = nextId("proc");
          const argv = Array.isArray(body.argv) ? body.argv.map(String) : [];
          const cmd = String(body.shellCommand ?? body.cmd ?? body.command ?? argv[0] ?? "");
          const args = Array.isArray(body.args) ? body.args.map(String) : argv.slice(1);
          const fullCmd = args.length > 0 ? `${cmd} ${args.join(" ")}` : cmd;
          const timedOut = fullCmd.includes("timeout-me");
          const slowExit = fullCmd.includes("slow-exit");
          const stdout = fullCmd.includes("echo ")
            ? `${fullCmd.split("echo ")[1]!.replace(/^['"]|['"]$/g, "")}\n`
            : `ran:${fullCmd}\n`;
          const proc = {
            id: pid,
            kind: body.kind ?? "exec",
            state: slowExit || timedOut ? "running" : "terminal",
            reason: slowExit ? null : timedOut ? "timed_out" : "exited",
            exitCode: slowExit || timedOut ? null : 0,
            stdin: body.stdin ?? "closed",
            keepLogs: body.keepLogs ?? "on_exit_ttl",
            pid: 1000 + procMap.size,
            cwd: body.cwd ?? "/home/daytona",
            createdAt: nowIso(),
            stdout,
            stderr: "",
            _slowExit: slowExit,
            _timedOut: timedOut,
            _waitCalls: 0,
          };
          procMap.set(pid, proc);
          return json(proc);
        }
        const procMatch = sub.match(/^\/processes\/([^/]+)(\/.*)?$/);
        if (procMatch) {
          const pid = decodeURIComponent(procMatch[1]!);
          const tail = procMatch[2] ?? "";
          const proc = procMap.get(pid);
          if (!proc) return err(404, "process_not_found", "Process not found");
          if (method === "GET" && tail === "") return json(proc);
          if (method === "GET" && tail === "/wait") {
            stats.waitPolls += 1;
            proc._waitCalls = (proc._waitCalls ?? 0) + 1;
            if (proc._slowExit && proc._waitCalls === 1) {
              return json({ exitCode: null, reason: "timed_out", signal: null });
            }
            if (proc._slowExit && proc._waitCalls >= 2) {
              proc.state = "terminal";
              proc.reason = "exited";
              proc.exitCode = 0;
              return json({ exitCode: 0, reason: "exited", signal: null });
            }
            if (proc._timedOut) {
              proc.state = "terminal";
              proc.reason = "timed_out";
              proc.exitCode = null;
              return json({ exitCode: null, reason: "timed_out", signal: null });
            }
            return json({
              exitCode: proc.exitCode,
              reason: proc.reason,
              signal: proc.signal ?? null,
            });
          }
          if (method === "GET" && tail === "/logs") {
            return json({
              frames: [
                {
                  channel: "stdout",
                  data: proc.stdout ?? "",
                  offset: 0,
                },
              ],
              eof: true,
              nextCursor: "eof",
            });
          }
          if (method === "POST" && tail === "/signals") {
            stats.processSignals += 1;
            return json({ ok: true });
          }
          if (method === "POST" && tail === "/stdin") return json({ bytes_written: 0 });
          if (method === "POST" && tail === "/resize") return json({ ok: true });
          if (method === "DELETE" && tail === "") {
            procMap.delete(pid);
            return json({ deleted: true });
          }
        }
        if (method === "GET" && sub === "/processes") {
          return json({ processes: [...procMap.values()] });
        }

        // Files
        if (method === "POST" && sub === "/files/upload") {
          const filePath = url.searchParams.get("path") ?? "/tmp/file";
          const contentType = req.headers.get("content-type") ?? "";
          let bytes: Uint8Array;
          if (contentType.includes("multipart/form-data")) {
            const form = await req.formData();
            const f = form.get("file");
            bytes =
              f instanceof Blob
                ? new Uint8Array(await f.arrayBuffer())
                : new TextEncoder().encode(String(f ?? ""));
          } else {
            bytes = new Uint8Array(await req.arrayBuffer());
          }
          filesMap.set(filePath, bytes);
          return json({ path: filePath, size: bytes.byteLength });
        }
        if (method === "GET" && sub === "/files/download") {
          const filePath = url.searchParams.get("path") ?? "";
          const bytes = filesMap.get(filePath);
          if (!bytes) return err(404, "not_found", `File not found: ${filePath}`);
          return new Response(Buffer.from(bytes), {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        if (method === "GET" && sub === "/files") {
          const dir = (url.searchParams.get("path") ?? "/").replace(/\/+$/, "") || "/";
          const entries = [...filesMap.entries()]
            .filter(([k]) => (dir === "/" ? k.startsWith("/") : k.startsWith(`${dir}/`)))
            .map(([k, v]) => ({
              name: k.split("/").pop() ?? k,
              isDir: false,
              size: v.byteLength,
              mode: "0644",
              modTime: nowIso(),
              permissions: "rw-r--r--",
              owner: "daytona",
              group: "daytona",
            }));
          return json(entries);
        }
        if (method === "POST" && sub === "/files/folder") {
          return json({ ok: true });
        }
        if (method === "DELETE" && sub === "/files") {
          const filePath = url.searchParams.get("path") ?? "";
          filesMap.delete(filePath);
          return json({ ok: true });
        }
        if (method === "GET" && sub === "/files/info") {
          const filePath = url.searchParams.get("path") ?? "";
          const bytes = filesMap.get(filePath);
          if (!bytes) return err(404, "not_found", "File not found");
          return json({
            name: filePath.split("/").pop() ?? filePath,
            isDir: false,
            size: bytes.byteLength,
            mode: "0644",
            modTime: nowIso(),
            permissions: "rw-r--r--",
            owner: "daytona",
            group: "daytona",
          });
        }
        if (method === "GET" && sub === "/info") {
          return json({
            version: "2.0.0-contract",
            workDir: "/home/daytona",
            userHomeDir: "/home/daytona",
          });
        }
        return err(404, "not_found", `Unhandled toolbox route: ${method} ${sub}`);
      }

      // ---- Volumes ----
      if (path.startsWith("/volumes")) {
        const denied = requireDataPlane();
        if (denied) return denied;
      }
      if (method === "POST" && path === "/volumes") {
        const body = await readJson();
        const existing = [...volumes.values()].find((v) => v.name === body.name);
        if (existing) return err(409, "conflict", "Volume name already exists");
        const id = nextId("vol");
        const vol = {
          id,
          name: body.name,
          type: body.type ?? "disk",
          status: "ready",
          size_gib: body.size_gib ?? 10,
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        volumes.set(id, vol);
        return json(vol);
      }
      if (method === "GET" && path === "/volumes") {
        return err(410, "GONE", "This deployment serves volume lists from /volumes/search");
      }
      if (method === "GET" && path === "/volumes/search") {
        const prefixFilter = url.searchParams.get("name_prefix");
        const list = [...volumes.values()].filter(
          (v) => !prefixFilter || v.name.startsWith(prefixFilter),
        );
        return json(searchPageOf("volumes", list));
      }
      const volMatch = path.match(/^\/volumes\/([^/]+)$/);
      if (volMatch) {
        const key = decodeURIComponent(volMatch[1]!);
        const found = volumes.get(key) ?? [...volumes.values()].find((v) => v.name === key);
        if (!found) return err(404, "not_found", "Volume not found");
        if (method === "GET") {
          if (found.status === "deleting") {
            stats.deletingVolumePolls += 1;
            found._deletingPolls = (found._deletingPolls ?? 0) + 1;
            if (found._deletingPolls >= 2) {
              volumes.delete(found.id);
              return err(404, "not_found", "Volume deleted");
            }
          }
          return json(found);
        }
        if (method === "DELETE") {
          found.status = "deleting";
          found._deletingPolls = 0;
          return json({ deleted: true });
        }
      }

      // ---- Secrets ----
      if (path.startsWith("/secrets")) {
        const denied = requireDataPlane();
        if (denied) return denied;
      }
      if (method === "GET" && path === "/secrets") {
        return err(410, "GONE", "This deployment serves secret lists from /secrets/search");
      }
      if (method === "GET" && path === "/secrets/search") {
        const prefixFilter = url.searchParams.get("name_prefix");
        const list = [...secrets.values()].filter(
          (s) => !prefixFilter || s.name.startsWith(prefixFilter),
        );
        return json(searchPageOf("secrets", list));
      }
      const secretMatch = path.match(/^\/secrets\/([^/]+)$/);
      if (secretMatch) {
        const name = decodeURIComponent(secretMatch[1]!);
        if (method === "PUT") {
          if (req.headers.get("if-none-match") === "*" && secrets.has(name)) {
            return err(412, "SECRET_ALREADY_EXISTS", "Secret already exists");
          }
          const body = await readJson();
          const prev = secrets.get(name);
          const item = {
            name,
            description: body.description ?? null,
            env_var_name: body.env_var_name ?? name.toUpperCase().replace(/[^A-Z0-9_]/g, "_"),
            placeholder: prev?.placeholder ?? `{{DAYTONA_SECRET_${name}}}`,
            allowed_domains: body.allowed_domains ?? [],
            created_at: prev?.created_at ?? nowIso(),
            updated_at: nowIso(),
          };
          secrets.set(name, item);
          if (typeof body.value === "string") secretValues.set(name, body.value);
          return json(item);
        }
        const found = secrets.get(name);
        if (!found) return err(404, "not_found", "Secret not found");
        if (method === "GET") return json(found);
        if (method === "PATCH") {
          const body = await readJson();
          if (typeof body.value === "string") secretValues.set(name, body.value);
          if (body.description !== undefined) found.description = body.description;
          if (body.allowed_domains !== undefined) found.allowed_domains = body.allowed_domains;
          found.updated_at = nowIso();
          return json(found);
        }
        if (method === "DELETE") {
          secrets.delete(name);
          secretValues.delete(name);
          return json({ deleted: true });
        }
      }

      // ---- Registries ----
      if (path.startsWith("/registries")) {
        const denied = requireDataPlane();
        if (denied) return denied;
      }
      if (method === "GET" && path === "/registries") {
        return json(pageOf("registries", [...registries.values()]));
      }
      const regMatch = path.match(/^\/registries\/([^/]+)$/);
      if (regMatch) {
        const host = decodeURIComponent(regMatch[1]!);
        if (method === "PUT") {
          const body = await readJson();
          const prev = registries.get(host);
          const item = {
            host,
            kind: body.kind ?? "basic",
            username: body.username,
            description: body.description ?? null,
            created_at: prev?.created_at ?? nowIso(),
            updated_at: nowIso(),
          };
          registries.set(host, item);
          return json(item);
        }
        const found = registries.get(host);
        if (!found) return err(404, "not_found", "Registry not found");
        if (method === "GET") return json(found);
        if (method === "DELETE") {
          registries.delete(host);
          return json({ deleted: true });
        }
      }

      // ---- Build Contexts ----
      if (method === "POST" && path === "/build-contexts") {
        const body = await readJson();
        const id = nextId("bctx");
        const sizeBytes = Number(body.bytes ?? body.size_bytes ?? 0);
        const ctx = {
          id,
          region_id: body.region_id ?? defaultRegionId,
          state: "uploading",
          part_size: sizeBytes,
          parts: [
            {
              part_number: 1,
              bytes: sizeBytes,
              url: `${baseUrl}/presigned-upload/${id}/1`,
            },
          ],
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        };
        buildContexts.set(id, ctx);
        return json(ctx);
      }
      const bctxComplete = path.match(/^\/build-contexts\/([^/]+)\/complete$/);
      if (bctxComplete && method === "POST") {
        const id = decodeURIComponent(bctxComplete[1]!);
        const ctx = buildContexts.get(id);
        if (!ctx) return err(404, "not_found", "Build context not found");
        ctx.state = "ready";
        return json(ctx);
      }

      // ---- Images ----
      if (method === "POST" && path === "/images") {
        const body = await readJson();
        const existing = [...images.values()].find((i) => i.name === body.name);
        if (existing) return err(409, "image_name_taken", "Image name already exists");
        const id = nextId("img");
        const img = {
          id,
          name: body.name,
          status: "ready",
          source_type: body.dockerfile ? "dockerfile" : "registry",
          image_ref: body.image_ref ?? null,
          context_upload_id: body.context_upload_id ?? null,
          region_id: body.region_id ?? defaultRegionId,
          size_bytes: 42_000_000,
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        images.set(id, img);
        return json(img);
      }
      if (method === "GET" && path === "/images") {
        return err(410, "GONE", "This deployment serves image lists from /images/search");
      }
      if (method === "GET" && path === "/images/search") {
        const prefixFilter = url.searchParams.get("name_prefix");
        const list = [...images.values()].filter(
          (i) => !prefixFilter || (i.name ?? "").startsWith(prefixFilter),
        );
        return json(searchPageOf("images", list));
      }
      const imgLogs = path.match(/^\/images\/([^/]+)\/build-logs-url$/);
      if (imgLogs && method === "GET") {
        return json({ url: `${baseUrl}/logs/images/${imgLogs[1]}`, expires_at: nowIso() });
      }
      const imgMatch = path.match(/^\/images\/([^/]+)$/);
      if (imgMatch) {
        const key = decodeURIComponent(imgMatch[1]!);
        const found = images.get(key) ?? [...images.values()].find((i) => i.name === key);
        if (!found) return err(404, "not_found", "Image not found");
        if (method === "GET") return json(found);
        if (method === "PATCH") {
          const body = await readJson();
          if (body.name !== undefined) found.name = body.name;
          found.updated_at = nowIso();
          return json(found);
        }
        if (method === "DELETE") {
          images.delete(found.id);
          return json({ deleted: true });
        }
      }

      // ---- Snapshots ----
      if (method === "GET" && path === "/snapshots") {
        return err(410, "GONE", "This deployment serves snapshot lists from /snapshots/search");
      }
      if (method === "GET" && path === "/snapshots/search") {
        const prefixFilter = url.searchParams.get("name_prefix");
        const list = [...snapshots.values()].filter(
          (s) => !prefixFilter || s.name.startsWith(prefixFilter),
        );
        return json(searchPageOf("snapshots", list));
      }
      const snapMatch = path.match(/^\/snapshots\/([^/]+)$/);
      if (snapMatch) {
        const key = decodeURIComponent(snapMatch[1]!);
        const found = snapshots.get(key) ?? [...snapshots.values()].find((s) => s.name === key);
        if (!found) return err(404, "not_found", "Snapshot not found");
        if (method === "GET") return json(found);
        if (method === "DELETE") {
          snapshots.delete(found.id);
          return json({ deleted: true });
        }
      }

      // ---- Sandboxes ----
      if (path.startsWith("/sandboxes")) {
        const denied = requireDataPlane();
        if (denied) return denied;
      }
      if (
        method === "POST" &&
        (path === "/sandboxes" ||
          path === "/sandboxes/macos" ||
          path === "/sandboxes/from-snapshot")
      ) {
        const body = await readJson();
        if (body.name && [...sandboxes.values()].some((s) => s.name === body.name)) {
          return err(409, "CONFLICT", `Sandbox ${body.name} already exists`);
        }
        const id = nextId("sbx");
        const snapObj =
          path === "/sandboxes/from-snapshot" && body.snapshot
            ? (snapshots.get(body.snapshot) ??
              [...snapshots.values()].find((s) => s.name === body.snapshot))
            : undefined;
        const inheritedSecrets =
          snapObj?.sandbox_id && sandboxSecrets.has(snapObj.sandbox_id)
            ? [...sandboxSecrets.get(snapObj.sandbox_id)!.secrets]
            : [];
        const sbx = {
          id,
          name: body.name ?? id,
          status: "running",
          class: path.endsWith("/macos") ? "macos" : (body.class ?? "linux"),
          persistent: Boolean(body.persistent),
          region_id: body.region_id ?? defaultRegionId,
          image: body.image ? { id: `img_${body.image}`, name: body.image } : null,
          image_ref: body.image ?? null,
          snapshot: body.snapshot
            ? { id: snapObj?.id ?? `snap_${body.snapshot}`, name: body.snapshot }
            : null,
          labels: body.labels ?? {},
          cpu: body.cpu ?? 2,
          cores_max: body.cores_max ?? 2,
          memory_mib: body.memory_mib ?? 4096,
          disk_mib: body.disk_mib ?? 20480,
          toolbox_proxy_url: `${baseUrl}/toolbox`,
          created_at: nowIso(),
          updated_at: nowIso(),
          lifecycle_policy: body.lifecycle_policy ?? {
            idle_expiry_seconds: 900,
            on_idle_timeout: "stop",
            wake_on_request: false,
          },
          access_token: `sbxtok_${id}`,
        };
        sandboxes.set(id, sbx);
        sandboxNetworkPolicies.set(id, {
          revision: 1,
          policy: {
            desired: body.network_policy ?? null,
            effective: body.network_policy ?? null,
          },
          failedOnce: false,
        });
        sandboxSecrets.set(id, {
          revision: 1,
          secrets: inheritedSecrets,
          failedOnce: false,
        });
        const portsMap = new Map<number, any>();
        if (Array.isArray(body.ports)) {
          for (const p of body.ports) {
            portsMap.set(p.port, {
              port: p.port,
              public: Boolean(p.public),
              url: `${baseUrl}/preview-echo/${id}/${p.port}`,
            });
          }
        }
        sandboxPorts.set(id, portsMap);
        return json(sbx);
      }
      // Retired endpoint: real Daytona v2 returns HTTP 410 Gone for `GET /sandboxes`.
      if (method === "GET" && path === "/sandboxes") {
        return err(410, "GONE", "GET /sandboxes is retired; use GET /sandboxes/search");
      }
      if (method === "GET" && path === "/sandboxes/search") {
        const namePrefix = url.searchParams.get("name_prefix");
        const labelsParam = url.searchParams.get("labels");
        const labelFilter = labelsParam
          ? (JSON.parse(labelsParam) as Record<string, string>)
          : undefined;
        let list = [...sandboxes.values()];
        if (namePrefix !== null) {
          list = list.filter((s) => typeof s.name === "string" && s.name.startsWith(namePrefix));
        }
        if (labelFilter !== undefined) {
          list = list.filter((s) =>
            Object.entries(labelFilter).every(([k, v]) => s.labels?.[k] === v),
          );
        }
        return json(searchPageOf("sandboxes", list));
      }
      if (method === "GET" && path === "/sandboxes/batch-wait") {
        const idsParam = url.searchParams.get("ids") ?? "";
        const idSet = new Set(
          idsParam
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
        );
        const matched =
          idSet.size > 0
            ? [...sandboxes.values()].filter((s) => idSet.has(s.id))
            : [...sandboxes.values()];
        return json({ sandboxes: matched });
      }

      const sbxSub = path.match(/^\/sandboxes\/([^/]+)(\/.*)?$/);
      if (sbxSub) {
        const sbxId = decodeURIComponent(sbxSub[1]!);
        const tail = sbxSub[2] ?? "";
        const sbx = sandboxes.get(sbxId) ?? [...sandboxes.values()].find((s) => s.name === sbxId);
        if (!sbx) return err(404, "not_found", "Sandbox not found");

        if (tail === "") {
          if (method === "GET") return json(sbx);
          if (method === "DELETE") {
            sandboxes.delete(sbx.id);
            return json({ deleted: true });
          }
        }
        if (method === "POST" && tail === "/start") {
          sbx.status = "running";
          return json(sbx);
        }
        if (method === "POST" && tail === "/stop") {
          if (!sbx.persistent) {
            return err(400, "BAD_REQUEST", "Cannot stop an ephemeral sandbox");
          }
          sbx.status = "stopped";
          return json(sbx);
        }
        if (method === "POST" && tail === "/pause") {
          if (!sbx.persistent) {
            return err(400, "BAD_REQUEST", "Cannot pause an ephemeral sandbox");
          }
          sbx.status = "paused";
          return json(sbx);
        }
        if (method === "POST" && tail === "/resume") {
          sbx.status = "running";
          return json(sbx);
        }
        if (method === "POST" && tail === "/restart") {
          sbx.status = "running";
          return json(sbx);
        }
        if (method === "PUT" && tail === "/labels") {
          const body = await readJson();
          sbx.labels = body.labels ?? {};
          return json(sbx);
        }
        if (method === "PATCH" && tail === "/lifecycle-policy") {
          const body = await readJson();
          stats.lastLifecyclePatch = body;
          sbx.lifecycle_policy = {
            ...sbx.lifecycle_policy,
            ...body,
            wake_on_request:
              body.wake_on_request === null
                ? false
                : (body.wake_on_request ?? sbx.lifecycle_policy?.wake_on_request ?? false),
          };
          return json(sbx);
        }
        if (tail === "/network-policy") {
          const state = sandboxNetworkPolicies.get(sbx.id)!;
          if (method === "GET") {
            return json(state.policy, 200, { etag: `"v${state.revision}"` });
          }
          if (method === "PUT") {
            const ifMatch = req.headers.get("if-match");
            if (!ifMatch) {
              return err(428, "PRECONDITION_REQUIRED", "If-Match header is required");
            }
            // Force a 412 STALE_NETWORK_POLICY_REVISION on the very first PUT to prove ETag retry!
            if (!state.failedOnce) {
              state.failedOnce = true;
              state.revision += 1;
              stats.networkPolicyStaleRetries += 1;
              return err(412, "STALE_NETWORK_POLICY_REVISION", "ETag mismatch; retry");
            }
            if (ifMatch !== `"v${state.revision}"`) {
              return err(412, "STALE_NETWORK_POLICY_REVISION", "ETag mismatch");
            }
            const body = await readJson();
            state.revision += 1;
            state.policy = { desired: body, effective: body };
            return json(state.policy, 200, { etag: `"v${state.revision}"` });
          }
        }
        if (tail === "/secrets") {
          const state = sandboxSecrets.get(sbx.id)!;
          if (method === "GET") {
            return json({ bindings: state.secrets }, 200, { etag: `"v${state.revision}"` });
          }
          if (method === "PUT") {
            const ifMatch = req.headers.get("if-match");
            if (!ifMatch) {
              return err(428, "PRECONDITION_REQUIRED", "If-Match header is required");
            }
            // Force a 412 STALE_SECRETS_REVISION on the very first PUT to prove ETag retry!
            if (!state.failedOnce) {
              state.failedOnce = true;
              state.revision += 1;
              stats.secretsStaleRetries += 1;
              return err(412, "STALE_SECRETS_REVISION", "ETag mismatch; retry");
            }
            if (ifMatch !== `"v${state.revision}"`) {
              return err(412, "STALE_SECRETS_REVISION", "ETag mismatch");
            }
            const body = await readJson();
            state.revision += 1;
            state.secrets = (body.secrets ?? []).map((s: any) =>
              typeof s === "string" ? { name: s, env: s } : { name: s.name, env: s.env ?? s.name },
            );
            return json({ bindings: state.secrets }, 200, { etag: `"v${state.revision}"` });
          }
        }
        if (method === "POST" && tail === "/access-token") {
          return json({
            access_token: `sbxtok_${sbx.id}_${seq++}`,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            operations: ["toolbox", "toolbox:exec", "toolbox:fs", "toolbox:git"],
            ports: null,
            token_type: "Bearer",
          });
        }
        if (method === "POST" && tail === "/snapshots") {
          const body = await readJson();
          const snapId = nextId("snap");
          const snap = {
            id: snapId,
            name: body.name,
            status: "ready",
            class: "linux",
            kind: "full",
            sandbox_id: sbx.id,
            region_id: sbx.region_id,
            region_ids: [sbx.region_id],
            bytes: 12_000_000,
            memory_bytes: 4_000_000,
            created_at: nowIso(),
          };
          snapshots.set(snapId, snap);
          return json(snap);
        }
        if (method === "POST" && tail === "/images") {
          const body = await readJson();
          const imgId = nextId("img");
          const img = {
            id: imgId,
            name: body.name ?? imgId,
            status: "ready",
            source_type: "sandbox",
            region_id: sbx.region_id,
            size_bytes: 24_000_000,
            created_at: nowIso(),
            updated_at: nowIso(),
          };
          images.set(imgId, img);
          return json(img);
        }
        if (method === "GET" && tail === "/ports") {
          const portsMap = sandboxPorts.get(sbx.id) ?? new Map();
          return json({ ports: [...portsMap.values()] });
        }
        const portPreview = tail.match(/^\/ports\/(\d+)\/preview-url$/);
        if (portPreview && method === "POST") {
          const port = Number(portPreview[1]);
          return json({
            url: `${baseUrl}/preview-echo/${sbx.id}/${port}`,
            token: `prevtok_${sbx.id}_${port}`,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          });
        }
        const portSub = tail.match(/^\/ports\/(\d+)$/);
        if (portSub) {
          const port = Number(portSub[1]);
          const portsMap = sandboxPorts.get(sbx.id) ?? new Map();
          sandboxPorts.set(sbx.id, portsMap);
          if (method === "PUT") {
            const body = await readJson();
            const entry = {
              port,
              public: Boolean(body.public),
              url: `${baseUrl}/preview-echo/${sbx.id}/${port}`,
            };
            portsMap.set(port, entry);
            return json(entry);
          }
          if (method === "GET") {
            const entry = portsMap.get(port);
            if (!entry) return err(404, "not_found", "Port not found");
            return json(entry);
          }
          if (method === "DELETE") {
            portsMap.delete(port);
            return json({ deleted: true });
          }
        }
      }

      // ---- Reservations ----
      if (method === "POST" && path === "/reservations") {
        const body = await readJson();
        const id = nextId("rsv");
        const res = {
          id,
          org_id: defaultOrgId,
          project_id: defaultProjectId,
          region_id: body.region_id ?? defaultRegionId,
          model: body.model ?? "m4-10c-16g",
          auto_renew: Boolean(body.auto_renew),
          status: "active",
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
          created_at: nowIso(),
        };
        reservations.set(id, res);
        return json(res);
      }
      if (method === "POST" && path === "/reservations/bulk") {
        const body = await readJson();
        const id = nextId("rsv");
        const res = {
          id,
          org_id: defaultOrgId,
          project_id: defaultProjectId,
          region_id: body.region_id ?? defaultRegionId,
          model: body.model ?? "m4-10c-16g",
          auto_renew: Boolean(body.auto_renew),
          status: "active",
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
          created_at: nowIso(),
        };
        reservations.set(id, res);
        return json({ requested: 1, reservations: [res] });
      }
      if (method === "GET" && path === "/reservations") {
        return json(pageOf("reservations", [...reservations.values()]));
      }
      const rsvRenew = path.match(/^\/reservations\/([^/]+)\/renew$/);
      if (rsvRenew && method === "POST") {
        const res = reservations.get(rsvRenew[1]!);
        if (!res) return err(404, "not_found", "Reservation not found");
        res.expires_at = new Date(Date.now() + 86400_000).toISOString();
        return json(res);
      }
      const rsvMatch = path.match(/^\/reservations\/([^/]+)$/);
      if (rsvMatch) {
        const res = reservations.get(rsvMatch[1]!);
        if (!res) return err(404, "not_found", "Reservation not found");
        if (method === "GET") return json(res);
        if (method === "PATCH") {
          const body = await readJson();
          if (body.auto_renew !== undefined) res.auto_renew = Boolean(body.auto_renew);
          return json(res);
        }
      }

      // ---- Projects ----
      const orgProjects = path.match(/^\/orgs\/([^/]+)\/projects$/);
      if (orgProjects) {
        const denied = requireUserJwt();
        if (denied) return denied;
        const orgId = orgProjects[1]!;
        if (method === "POST") {
          const body = await readJson();
          if ([...projects.values()].some((p) => p.org_id === orgId && p.name === body.name)) {
            return err(409, "CONFLICT", `Project ${body.name} already exists`);
          }
          const id = nextId("prj");
          const prj = {
            id,
            org_id: orgId,
            name: body.name,
            created_at: nowIso(),
            updated_at: nowIso(),
          };
          projects.set(id, prj);
          return json(prj);
        }
        if (method === "GET") {
          return json(
            pageOf(
              "projects",
              [...projects.values()].filter((p) => p.org_id === orgId),
            ),
          );
        }
      }
      const prjSub = path.match(/^\/projects\/([^/]+)(\/.*)?$/);
      if (prjSub) {
        const denied = requireUserJwt();
        if (denied) return denied;
        const pid = prjSub[1]!;
        const tail = prjSub[2] ?? "";
        const prj = projects.get(pid);
        if (!prj) return err(404, "not_found", "Project not found");

        if (tail === "") {
          if (method === "GET") return json(prj);
          if (method === "PATCH") {
            const body = await readJson();
            if (body.name !== undefined) prj.name = body.name;
            prj.updated_at = nowIso();
            return json(prj);
          }
          if (method === "DELETE") {
            projects.delete(pid);
            return json({ deleted: true });
          }
        }
        if (tail === "/budget") {
          if (method === "PUT") {
            const body = await readJson();
            const b = { project_id: pid, ...body, updated_at: nowIso() };
            projectBudgets.set(pid, b);
            return json(b);
          }
          if (method === "GET") {
            const b = projectBudgets.get(pid);
            if (!b) return err(404, "not_found", "No budget");
            return json(b);
          }
          if (method === "DELETE") {
            projectBudgets.delete(pid);
            return json({ deleted: true });
          }
        }
        if (tail === "/data-policy") {
          if (method === "PUT") {
            const body = await readJson();
            projectDataPolicies.set(pid, body);
            return json(body);
          }
          if (method === "GET") {
            return json(projectDataPolicies.get(pid) ?? { enforce_encryption: false });
          }
        }
        if (tail === "/lifecycle-policy") {
          const defaultPolicy = {
            policy: {
              ephemeral: { idle_timeout_seconds: null, timeout_seconds: null },
              persistent: {
                idle_timeout_seconds: null,
                on_idle_timeout: null,
                timeout_seconds: null,
                on_timeout: null,
                wake_on_request: null,
              },
            },
            effective: {
              linux: { ephemeral: {}, persistent: {} },
              macos: { ephemeral: {}, persistent: {} },
            },
          };
          if (method === "PATCH") {
            const body = await readJson();
            const cur = projectLifecyclePolicies.get(pid) ?? defaultPolicy;
            const updated = {
              ...cur,
              policy: {
                ephemeral:
                  body.ephemeral === null
                    ? { idle_timeout_seconds: null, timeout_seconds: null }
                    : body.ephemeral
                      ? { ...cur.policy.ephemeral, ...body.ephemeral }
                      : cur.policy.ephemeral,
                persistent:
                  body.persistent === null
                    ? {
                        idle_timeout_seconds: null,
                        on_idle_timeout: null,
                        timeout_seconds: null,
                        on_timeout: null,
                        wake_on_request: null,
                      }
                    : body.persistent
                      ? { ...cur.policy.persistent, ...body.persistent }
                      : cur.policy.persistent,
              },
            };
            projectLifecyclePolicies.set(pid, updated);
            return json(updated);
          }
          if (method === "GET") {
            return json(projectLifecyclePolicies.get(pid) ?? defaultPolicy);
          }
        }
        if (tail === "/limits") {
          const defaultLimits = {
            image_builds: { concurrent: { limit: 10, usage: 0 } },
            sandboxes: {
              concurrent: { limit: 50, usage: 1 },
              persistent: { limit: null, usage: 0 },
              total: { limit: null, usage: 1 },
            },
          };
          if (method === "PATCH") {
            const body = await readJson();
            const prev = projectLimits.get(pid) ?? defaultLimits;
            const updated = {
              image_builds: {
                concurrent: {
                  ...prev.image_builds.concurrent,
                  ...(body.max_concurrent_image_builds !== undefined
                    ? { limit: body.max_concurrent_image_builds }
                    : {}),
                },
              },
              sandboxes: {
                concurrent: {
                  ...prev.sandboxes.concurrent,
                  ...(body.max_concurrent_vms !== undefined
                    ? { limit: body.max_concurrent_vms }
                    : {}),
                },
                persistent: {
                  ...prev.sandboxes.persistent,
                  ...(body.max_persistent_sandboxes !== undefined
                    ? { limit: body.max_persistent_sandboxes }
                    : {}),
                },
                total: {
                  ...prev.sandboxes.total,
                  ...(body.max_total_sandboxes !== undefined
                    ? { limit: body.max_total_sandboxes }
                    : {}),
                },
              },
            };
            projectLimits.set(pid, updated);
            return json(updated);
          }
          if (method === "GET") {
            return json(projectLimits.get(pid) ?? defaultLimits);
          }
        }
        if (tail === "/members") {
          if (method === "POST") {
            const body = await readJson();
            const userIds: string[] = Array.isArray(body.user_ids)
              ? body.user_ids
              : body.user_id
                ? [body.user_id]
                : [];
            for (const uid of userIds) {
              projectMembers.set(`${pid}:${uid}`, {
                project_id: pid,
                user_id: uid,
                email: `${uid}@example.com`,
                name: uid,
                implicit: false,
                added_at: nowIso(),
              });
            }
            return json({ added_user_ids: userIds });
          }
          if (method === "GET") {
            return json(
              pageOf(
                "members",
                [...projectMembers.values()].filter((m) => m.project_id === pid),
              ),
            );
          }
        }
        const prjMem = tail.match(/^\/members\/([^/]+)$/);
        if (prjMem && method === "DELETE") {
          projectMembers.delete(`${pid}:${prjMem[1]}`);
          return json({ deleted: true });
        }
        if (tail === "/service-accounts") {
          if (method === "POST") {
            const body = await readJson();
            const orgSa = orgServiceAccounts.get(body.service_account_id);
            const sa = {
              id: body.service_account_id,
              project_id: pid,
              name: orgSa?.name ?? body.service_account_id,
              implicit: false,
              added_at: nowIso(),
            };
            projectServiceAccounts.set(`${pid}:${body.service_account_id}`, sa);
            return json(sa);
          }
          if (method === "GET") {
            return json(
              pageOf(
                "service_accounts",
                [...projectServiceAccounts.values()].filter((s) => s.project_id === pid),
              ),
            );
          }
        }
        const prjSa = tail.match(/^\/service-accounts\/([^/]+)$/);
        if (prjSa && method === "DELETE") {
          projectServiceAccounts.delete(`${pid}:${prjSa[1]}`);
          return json({ deleted: true });
        }
        if (tail === "/api-keys") {
          if (method === "POST") {
            const body = await readJson();
            const kid = nextId("pk");
            const k = {
              id: kid,
              project_id: pid,
              name: body.name,
              project_permissions: body.project_permissions ?? [],
              expires_at: body.expires_at ?? null,
              service_account_id: body.service_account_id ?? null,
              // Model Daytona's real default: sync_to_v0 defaults to true when omitted.
              sync_to_v0: body.sync_to_v0 === undefined ? true : Boolean(body.sync_to_v0),
              revoked_at: null,
              created_at: nowIso(),
              token: `dtn_pk_${kid}_${crypto.randomBytes(6).toString("hex")}`,
            };
            projectApiKeys.set(kid, k);
            return json(k);
          }
          if (method === "GET") {
            return json(
              pageOf(
                "project_api_keys",
                [...projectApiKeys.values()].filter((k) => k.project_id === pid),
              ),
            );
          }
        }
        const prjKey = tail.match(/^\/api-keys\/([^/]+)$/);
        if (prjKey) {
          const k = projectApiKeys.get(prjKey[1]!);
          if (!k) return err(404, "not_found", "Project API key not found");
          if (method === "GET") return json(k);
          if (method === "PATCH") {
            const body = await readJson();
            if (body.sync_to_v0 !== undefined) k.sync_to_v0 = body.sync_to_v0;
            return json(k);
          }
          if (method === "DELETE") {
            k.revoked_at = nowIso();
            return json({ revoked: true });
          }
        }
      }

      // ---- Organizations & sub-resources ----
      if (path === "/orgs") {
        const denied = requireUserJwt();
        if (denied) return denied;
        if (method === "POST") {
          const body = await readJson();
          const oid = nextId("org");
          const org = {
            id: oid,
            name: body.name,
            personal: false,
            suspended: false,
            created_at: nowIso(),
            updated_at: nowIso(),
            preview_warning_disabled: false,
            audit_logs_config: { disabled: false },
            macos_settings: {
              macos_auto_reserve: false,
              macos_auto_reserve_max_reservations: null,
            },
          };
          orgs.set(oid, org);
          return json(org);
        }
        if (method === "GET") {
          return json(pageOf("organizations", [...orgs.values()]));
        }
      }

      const orgSub = path.match(/^\/orgs\/([^/]+)(\/.*)?$/);
      if (orgSub) {
        const oid = orgSub[1]!;
        const tail = orgSub[2] ?? "";
        const allowOrgKey =
          (method === "GET" && tail === "/audit-logs") ||
          tail === "/regions" ||
          tail.startsWith("/regions/");
        if (!allowOrgKey) {
          const denied = requireUserJwt();
          if (denied) return denied;
        } else if (!isUserJwt && !isOrgKeyToken) {
          return err(403, "FORBIDDEN", "Org-scoped route requires org_key or user_jwt");
        }
        const org = orgs.get(oid);
        if (!org) return err(404, "not_found", "Organization not found");

        if (tail === "") {
          if (method === "GET") return json(org);
          if (method === "PATCH") {
            const body = await readJson();
            if (body.name !== undefined) org.name = body.name;
            org.updated_at = nowIso();
            return json(org);
          }
          if (method === "DELETE") {
            orgs.delete(oid);
            return json({ deleted: true });
          }
        }
        if (tail === "/preview-warning" && method === "PATCH") {
          const body = await readJson();
          if (body.preview_warning_disabled !== undefined) {
            org.preview_warning_disabled = Boolean(body.preview_warning_disabled);
          }
          return json({ preview_warning_disabled: org.preview_warning_disabled });
        }
        if (tail === "/audit-logs" && method === "GET") {
          if (isProjectKeyToken) {
            return err(403, "FORBIDDEN", "Audit logs require an organization API key");
          }
          return json({
            audit_logs: [
              {
                id: "aud_0001",
                action: "sandbox.created",
                actor_kind: "api_key",
                occurred_at: nowIso(),
              },
            ],
            next_cursor: null,
          });
        }
        if (tail === "/audit-logs/config") {
          if (method === "GET") return json(org.audit_logs_config);
          if (method === "PATCH") {
            const body = await readJson();
            org.audit_logs_config = { ...org.audit_logs_config, ...body };
            return json(org.audit_logs_config);
          }
        }
        if (tail === "/macos-settings") {
          if (method === "GET") return json(org.macos_settings);
          if (method === "PATCH") {
            const body = await readJson();
            org.macos_settings = { ...org.macos_settings, ...body };
            return json(org.macos_settings);
          }
        }
        if (tail === "/limits" && method === "GET") {
          return json({ max_sandboxes: 100, max_volumes: 50, max_cpu: 64, max_memory_gib: 256 });
        }
        if (tail === "/entitlements" && method === "GET") {
          return json({ entitlements: ["sandboxes", "volumes", "private_regions"] });
        }
        if (tail === "/billing/wallet" && method === "GET") {
          return json({
            balance_cents: 50000,
            free_credits_balance_cents: 10000,
            paid_credits_balance_cents: 40000,
            currency: "usd",
          });
        }
        if (tail === "/otel-config") {
          if (method === "GET") {
            const cfg = orgOtel.get(oid);
            if (!cfg) return err(404, "not_found", "OTel config not found");
            return json(cfg);
          }
          if (method === "PUT") {
            const body = await readJson();
            const cfg = {
              org_id: oid,
              endpoint: body.endpoint,
              header_names: Object.keys(body.headers ?? {}),
              updated_at: nowIso(),
            };
            orgOtel.set(oid, cfg);
            return json(cfg);
          }
          if (method === "DELETE") {
            orgOtel.delete(oid);
            return json({ deleted: true });
          }
        }
        if (tail === "/webhooks") {
          if (method === "GET") {
            const w = orgWebhooks.get(oid);
            if (!w) return err(404, "webhooks_not_configured", "Webhooks not configured");
            return json(w);
          }
        }
        if (tail === "/webhooks/initialize" && method === "POST") {
          const w = {
            organization_id: oid,
            initialized: true,
            has_endpoints: false,
            svix_application_id: `app_${oid}`,
          };
          orgWebhooks.set(oid, w);
          return json(w);
        }
        // Org API Keys
        if (tail === "/api-keys") {
          if (method === "POST") {
            const body = await readJson();
            const kid = nextId("ok");
            const k = {
              id: kid,
              org_id: oid,
              name: body.name,
              org_permissions: body.org_permissions ?? [],
              expires_at: body.expires_at ?? null,
              revoked_at: null,
              created_at: nowIso(),
              token: `dtno_${kid}_${crypto.randomBytes(6).toString("hex")}`,
            };
            orgApiKeys.set(kid, k);
            return json(k);
          }
          if (method === "GET") {
            return json(
              pageOf(
                "organization_api_keys",
                [...orgApiKeys.values()].filter((k) => k.org_id === oid),
              ),
            );
          }
        }
        const orgKey = tail.match(/^\/api-keys\/([^/]+)$/);
        if (orgKey) {
          const k = orgApiKeys.get(orgKey[1]!);
          if (!k) return err(404, "not_found", "Org API key not found");
          if (method === "GET") return json(k);
          if (method === "DELETE") {
            k.revoked_at = nowIso();
            return json({ revoked: true });
          }
        }
        // Org Roles
        if (tail === "/roles") {
          if (method === "POST") {
            const body = await readJson();
            const rid = nextId("role");
            const r = {
              id: rid,
              org_id: oid,
              name: body.name,
              description: body.description ?? "",
              kind: "custom",
              organization_permissions: body.organization_permissions ?? [],
              project_permissions: body.project_permissions ?? [],
              permissions: [
                ...(body.organization_permissions ?? []),
                ...(body.project_permissions ?? []),
              ],
            };
            orgRoles.set(rid, r);
            return json(r);
          }
          if (method === "GET") {
            return json({ roles: [...orgRoles.values()].filter((r) => r.org_id === oid) });
          }
        }
        const roleSub = tail.match(/^\/roles\/([^/]+)$/);
        if (roleSub) {
          const r = orgRoles.get(roleSub[1]!);
          if (!r) return err(404, "not_found", "Role not found");
          if (method === "GET") return json(r);
          if (method === "PATCH") {
            const body = await readJson();
            if (body.name !== undefined) r.name = body.name;
            if (body.description !== undefined) r.description = body.description;
            if (body.organization_permissions !== undefined)
              r.organization_permissions = body.organization_permissions;
            if (body.project_permissions !== undefined)
              r.project_permissions = body.project_permissions;
            r.permissions = [...r.organization_permissions, ...r.project_permissions];
            return json({ role: r, revoked_api_keys: 0 });
          }
          if (method === "DELETE") {
            orgRoles.delete(r.id);
            return json({ deleted: true });
          }
        }
        // Service Accounts
        if (tail === "/service-accounts") {
          if (method === "POST") {
            const body = await readJson();
            const sid = nextId("sa");
            const sa = {
              id: sid,
              org_id: oid,
              name: body.name,
              description: body.description ?? "",
              roles: body.roles ?? [],
              org_permissions: [],
              created_at: nowIso(),
              updated_at: nowIso(),
            };
            orgServiceAccounts.set(sid, sa);
            return json(sa);
          }
          if (method === "GET") {
            return json(
              pageOf(
                "service_accounts",
                [...orgServiceAccounts.values()].filter((s) => s.org_id === oid),
              ),
            );
          }
        }
        const saSub = tail.match(/^\/service-accounts\/([^/]+)$/);
        if (saSub) {
          const sa = orgServiceAccounts.get(saSub[1]!);
          if (!sa) return err(404, "not_found", "Service account not found");
          if (method === "GET") return json(sa);
          if (method === "PATCH") {
            const body = await readJson();
            if (body.name !== undefined) sa.name = body.name;
            if (body.description !== undefined) sa.description = body.description;
            if (body.roles !== undefined) sa.roles = body.roles;
            sa.updated_at = nowIso();
            return json(sa);
          }
          if (method === "DELETE") {
            orgServiceAccounts.delete(sa.id);
            return json({ deleted: true });
          }
        }
        // Org Members
        if (tail === "/members" && method === "GET") {
          return json({
            members: [...orgMembers.values()].filter((m) => m.org_id === oid),
          });
        }
        const memSub = tail.match(/^\/members\/([^/]+)$/);
        if (memSub) {
          const uid = memSub[1]!;
          const key = `${oid}:${uid}`;
          if (method === "PATCH") {
            const body = await readJson();
            const m = orgMembers.get(key) ?? {
              org_id: oid,
              user_id: uid,
              email: `${uid}@example.com`,
              name: uid,
              roles: [],
              org_permissions: [],
              assignable_project_permissions: [],
              joined_at: nowIso(),
            };
            if (body.roles !== undefined) m.roles = body.roles;
            orgMembers.set(key, m);
            return json(m);
          }
          if (method === "DELETE") {
            orgMembers.delete(key);
            return json({ deleted: true });
          }
        }
        // Org Invitations
        if (tail === "/invitations") {
          if (method === "POST") {
            const body = await readJson();
            const iid = nextId("inv");
            const inv = {
              id: iid,
              org_id: oid,
              email: body.email,
              roles: body.roles ?? ["developer"],
              status: "pending",
              expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
              created_at: nowIso(),
            };
            orgInvitations.set(iid, inv);
            return json(inv);
          }
          if (method === "GET") {
            return json({
              invitations: [...orgInvitations.values()].filter((i) => i.org_id === oid),
            });
          }
        }
        const invSub = tail.match(/^\/invitations\/([^/]+)$/);
        if (invSub && method === "DELETE") {
          orgInvitations.delete(invSub[1]!);
          return json({ deleted: true });
        }
        // Private Regions & Tokens
        if (tail === "/regions") {
          if (method === "POST") {
            const body = await readJson();
            const rid = nextId("reg");
            const reg = {
              id: rid,
              org_id: oid,
              name: body.name,
              parent_region_id: body.parent_region_id ?? defaultRegionId,
              status: "active",
              sandbox_cidr: body.sandbox_cidr ?? "10.213.0.0/16",
              subnet_prefix_length: body.subnet_prefix_length ?? 24,
              preview_domain: body.preview_domain ?? null,
              toolbox_proxy_url: body.toolbox_proxy_url ?? null,
              runner_count: 0,
              created_at: nowIso(),
            };
            orgRegions.set(rid, reg);
            return json(reg);
          }
          if (method === "GET") {
            if (isProjectKeyToken) {
              return err(403, "FORBIDDEN", "Organization regions require an org API key");
            }
            return json(
              pageOf(
                "regions",
                [...orgRegions.values()].filter((r) => r.org_id === oid),
              ),
            );
          }
        }
        const regSub = tail.match(/^\/regions\/([^/]+)(\/.*)?$/);
        if (regSub) {
          const rid = regSub[1]!;
          const rtail = regSub[2] ?? "";
          const reg = orgRegions.get(rid);
          if (!reg) return err(404, "not_found", "Region not found");
          if (rtail === "") {
            if (method === "GET") return json(reg);
            if (method === "PATCH") {
              const body = await readJson();
              if (body.name !== undefined) reg.name = body.name;
              if (body.preview_domain !== undefined) reg.preview_domain = body.preview_domain;
              if (body.toolbox_proxy_url !== undefined)
                reg.toolbox_proxy_url = body.toolbox_proxy_url;
              return json(reg);
            }
            if (method === "DELETE") {
              orgRegions.delete(rid);
              return json({ deleted: true });
            }
          }
          if (rtail === "/registration-tokens") {
            if (method === "POST") {
              const body = await readJson();
              const tid = nextId("rtok");
              const t = {
                id: tid,
                region_id: rid,
                name: body.name ?? tid,
                expires_at: body.expires_at ?? new Date(Date.now() + 86400_000).toISOString(),
                created_at: nowIso(),
                token: `regtok_${tid}`,
              };
              regionRegTokens.set(tid, t);
              return json(t);
            }
            if (method === "GET") {
              return json({
                registration_tokens: [...regionRegTokens.values()].filter(
                  (t) => t.region_id === rid,
                ),
              });
            }
          }
          const rtDel = rtail.match(/^\/registration-tokens\/([^/]+)$/);
          if (rtDel && method === "DELETE") {
            regionRegTokens.delete(rtDel[1]!);
            return json({ deleted: true });
          }
          if (rtail === "/proxy-tokens") {
            if (method === "POST") {
              const body = await readJson();
              const tid = nextId("ptok");
              const t = {
                id: tid,
                region_id: rid,
                name: body.name ?? tid,
                expires_at: body.expires_at ?? new Date(Date.now() + 86400_000).toISOString(),
                created_at: nowIso(),
                token: `prxtok_${tid}`,
              };
              regionProxyTokens.set(tid, t);
              return json(t);
            }
            if (method === "GET") {
              return json({
                proxy_tokens: [...regionProxyTokens.values()].filter((t) => t.region_id === rid),
              });
            }
          }
          const ptDel = rtail.match(/^\/proxy-tokens\/([^/]+)$/);
          if (ptDel && method === "DELETE") {
            regionProxyTokens.delete(ptDel[1]!);
            return json({ deleted: true });
          }
        }
      }

      // ---- Public regions list & usage budget ----
      if (method === "GET" && path === "/regions") {
        if (isOrgKeyToken) {
          return err(403, "FORBIDDEN", "Public regions require a project API key");
        }
        return json({
          default_region_id: defaultRegionId,
          regions: [
            {
              id: defaultRegionId,
              name: "earth",
              available: true,
              parent_region_ids: [],
            },
          ],
        });
      }
      if (method === "GET" && path === "/usage/budget") {
        if (isOrgKeyToken) {
          return err(403, "FORBIDDEN", "Usage budget requires a project API key");
        }
        return json({
          created_at: nowIso(),
          monthly_limit_cents: 50000,
          period_start_date: "2026-12-01",
          spent_cents: 1200,
          updated_at: nowIso(),
        });
      }

      // ---- Migration v0 -> v2 ----
      if (method === "GET" && path === "/migration/v0/summary") {
        return json({
          api_keys: 2,
          from_v0: true,
          images_converted: 1,
          images_to_convert: 0,
          personal: false,
          registries: 1,
          sandboxes_imported: 3,
        });
      }
      if (method === "GET" && path === "/migration/v0/sandboxes") {
        return json(
          pageOf("sandboxes", [{ id: "v0_sbx_1", name: "legacy-box", status: "pending" }]),
        );
      }

      return err(404, "not_found", `Unhandled contract route: ${method} ${path}`);
    },
  });

  baseUrl = `http://127.0.0.1:${server.port}`;

  return {
    url: baseUrl,
    toolboxUrl: `${baseUrl}/toolbox`,
    stats,
    getProjectApiKeys: () =>
      [...projectApiKeys.values()].map((k) => ({
        id: k.id,
        name: k.name,
        sync_to_v0: k.sync_to_v0,
        revoked_at: k.revoked_at ?? null,
        project_permissions: [...k.project_permissions],
      })),
    getSandboxPorts: (sandboxId: string) =>
      [...(sandboxPorts.get(sandboxId)?.values() ?? [])].map((p) => ({
        port: p.port,
        public: p.public,
      })),
    getSandboxSecrets: (sandboxId: string) =>
      [...(sandboxSecrets.get(sandboxId)?.secrets ?? [])].map((s: any) => ({
        name: s.name,
        env: s.env,
      })),
    getOrgMemberRoles: (orgId: string, userId: string) => {
      const m = orgMembers.get(`${orgId}:${userId}`);
      return m ? [...m.roles] : undefined;
    },
    seedSecret: (name: string, value: string, allowedDomains: string[] = ["api.example.com"]) => {
      secrets.set(name, {
        name,
        description: "pre-existing foreign secret",
        env_var_name: name.toUpperCase().replace(/[^A-Z0-9_]/g, "_"),
        placeholder: `{{DAYTONA_SECRET_${name}}}`,
        allowed_domains: allowedDomains,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      secretValues.set(name, value);
    },
    getSecretValue: (name: string) => secretValues.get(name),
    seedForeignProject: (orgId: string, name: string) => {
      const id = nextId("prj");
      projects.set(id, {
        id,
        org_id: orgId,
        name,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      return id;
    },
    seedForeignProjectApiKey: (projectId: string, name: string) => {
      const id = nextId("pk");
      projectApiKeys.set(id, {
        id,
        project_id: projectId,
        name,
        project_permissions: ["read:sandboxes"],
        sync_to_v0: false,
        revoked_at: null,
        created_at: nowIso(),
        expires_at: null,
        service_account_id: null,
      });
      return id;
    },
    seedForeignSandbox: (
      name: string,
      options?: {
        readonly labels?: Record<string, string>;
        readonly ports?: ReadonlyArray<{ readonly port: number; readonly public: boolean }>;
      },
    ) => {
      const id = nextId("sbx");
      sandboxes.set(id, {
        id,
        name,
        status: "running",
        class: "linux",
        persistent: false,
        region_id: defaultRegionId,
        image: { id: "img_node", name: "node:22-slim" },
        image_ref: "node:22-slim",
        snapshot: null,
        labels: options?.labels ?? { owner: "external-team" },
        cpu: 2,
        cores_max: 2,
        memory_mib: 4096,
        disk_mib: 20480,
        toolbox_proxy_url: `${baseUrl}/toolbox`,
        created_at: nowIso(),
        updated_at: nowIso(),
        lifecycle_policy: {
          idle_expiry_seconds: 900,
          on_idle_timeout: "stop",
          wake_on_request: false,
        },
        access_token: `sbxtok_${id}`,
      });
      sandboxNetworkPolicies.set(id, {
        revision: 1,
        policy: { desired: null, effective: null },
        failedOnce: true,
      });
      sandboxSecrets.set(id, { revision: 1, secrets: [], failedOnce: true });
      const portsMap = new Map<number, any>();
      for (const p of options?.ports ?? []) {
        portsMap.set(p.port, {
          port: p.port,
          public: p.public,
          url: `${baseUrl}/preview-echo/${id}/${p.port}`,
        });
      }
      sandboxPorts.set(id, portsMap);
      return id;
    },
    getSandboxLabels: (sandboxId: string) => {
      const s = sandboxes.get(sandboxId);
      return s ? { ...s.labels } : undefined;
    },
    deleteProjectById: (projectId: string) => {
      projects.delete(projectId);
    },
    close: () => server.stop(true),
  };
};
