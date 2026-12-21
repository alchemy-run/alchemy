import { root, workspaceKey } from "../Cloudflare/Workspace.ts";

const error = (status: number, message: string) => Response.json({ error: message }, { status });

async function mediaType(request: Request) {
  const reader = request.clone().body?.getReader();
  if (!reader) return "application/octet-stream";
  let header = "";
  try {
    while (header.length < 12) {
      const chunk = await reader.read();
      if (chunk.done) break;
      header += String.fromCharCode(...chunk.value.subarray(0, 12 - header.length));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (header.startsWith("%PDF-")) return "application/pdf";
  if (header.startsWith("\x89PNG")) return "image/png";
  if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (header.startsWith("GIF8")) return "image/gif";
  if (header.startsWith("RIFF") && header.endsWith("WEBP")) return "image/webp";
  return "application/octet-stream";
}

async function upload(bucket: R2Bucket, session: string, request: Request, query: URLSearchParams) {
  const length = request.headers.get("content-length");
  if (!length || !request.body) return error(411, "Upload requires a known length");
  const size = Number(length);
  if (!Number.isSafeInteger(size) || size < 0 || size > 20 * 1024 * 1024)
    return error(413, "Maximum upload size is 20 MiB");
  const type = await mediaType(request);
  if (type !== "application/pdf" && size > 5 * 1024 * 1024)
    return error(413, "Only PDFs can exceed 5 MiB");
  const base = (query.get("name") ?? "").split(/[\\/]/).pop()!;
  const safe =
    base
      .normalize("NFKC")
      .replace(/[^\w.-]+/g, "_")
      .replace(/^[._-]+/, "")
      .slice(0, 96) || "file";
  const directory = workspaceKey(session, root + "/uploads") + "/";
  const existing = await bucket.list({ prefix: directory, limit: 65 });
  const taken = new Set(existing.objects.map((o) => o.key.slice(directory.length)).filter(Boolean));
  const replace = query.get("replace") === "1" && taken.has(safe);
  if (!replace && (existing.truncated || taken.size >= 64)) return error(409, "Too many uploads");
  let name = safe;
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const extension = safe.slice(stem.length);
  if (!replace) for (let n = 2; taken.has(name); n++) name = stem + "-" + n + extension;
  const object = await bucket.put(directory + name, request.body, {
    httpMetadata: { contentType: type },
    ...(replace ? {} : { onlyIf: { etagDoesNotMatch: "*" } }),
  });
  if (!object) return error(409, "Concurrent upload. Retry with another name");
  return Response.json({ name, path: root + "/uploads/" + name, type, size: object.size });
}

/** Serve Nanocode's authenticated file transport directly from the workspace. */
export async function workspaceFiles(
  bucket: R2Bucket,
  session: string,
  request: Request,
  rest: string,
) {
  const query = new URL(request.url).searchParams;
  if (request.method === "POST" && !rest) return upload(bucket, session, request, query);
  if (request.method !== "GET") return error(405, "Method not allowed");
  let path: string;
  try {
    path = decodeURIComponent(rest).replace(/\/+$/, "");
  } catch {
    return error(400, "Invalid workspace path");
  }
  if (
    !(path === root || path.startsWith(root + "/")) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    return error(400, "Invalid workspace path");
  const key = path === root ? session : workspaceKey(session, path);
  if (query.has("list")) {
    const prefix = key + "/";
    const entries = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, delimiter: "/", cursor });
      for (const { key, uploaded, size } of page.objects)
        if (key !== prefix)
          entries.push({
            name: key.slice(prefix.length),
            kind: "file",
            mtime: uploaded.getTime(),
            size,
          });
      for (const dir of page.delimitedPrefixes)
        entries.push({ name: dir.slice(prefix.length, -1), kind: "directory", mtime: 0, size: 0 });
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return Response.json({ path, entries });
  }
  if (path === root) return error(400, "Not a file");
  const file = await bucket.get(key);
  if (!file) return error(404, "No such file");
  return new Response(file.body, {
    headers: {
      "cache-control": "private, no-store",
      "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
    },
  });
}
