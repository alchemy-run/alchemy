/**
 * A minimal POSIX ustar writer: regular files and their parent
 * directories, no compression. Enough for a Docker build context.
 */
export interface TarEntry {
  /** `/`-separated, relative. */
  readonly path: string;
  readonly mode: number;
  readonly bytes: Uint8Array;
}

const BLOCK = 512;
const encoder = new TextEncoder();

const octal = (value: number, width: number) => value.toString(8).padStart(width - 1, "0") + "\0";

/**
 * A PAX extended record (`"<len> path=<value>\n"`, where `<len>` counts the
 * whole record in bytes, its own digits included).
 */
const paxRecord = (key: string, value: string) => {
  const body = ` ${key}=${value}\n`;
  const bodyBytes = encoder.encode(body).length;
  let len = bodyBytes + 1;
  while (String(len).length + bodyBytes !== len) len = String(len).length + bodyBytes;
  return encoder.encode(`${len}${body}`);
};

const header = (name: string, mode: number, size: number, type: "0" | "5" | "x") => {
  const block = new Uint8Array(BLOCK);
  const write = (offset: number, text: string) => block.set(encoder.encode(text), offset);
  write(0, name);
  write(100, octal(mode & 0o7777, 8));
  write(108, octal(0, 8));
  write(116, octal(0, 8));
  write(124, octal(size, 12));
  write(136, octal(0, 12));
  write(148, "        ");
  write(156, type);
  write(257, "ustar\0");
  write(263, "00");
  let sum = 0;
  for (const byte of block) sum += byte;
  write(148, octal(sum, 7) + " ");
  return block;
};

const padding = (size: number) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK);

/**
 * Header blocks for `path`. A path over the 100-byte name field (long, or
 * multibyte) is carried in a PAX extended header, which Docker reads, with a
 * plain ASCII placeholder in the name field.
 */
const headersFor = (path: string, mode: number, size: number, type: "0" | "5") => {
  if (encoder.encode(path).length <= 100) return [header(path, mode, size, type)];
  const record = paxRecord("path", path);
  return [
    header("././@PaxHeader", 0o644, record.length, "x"),
    record,
    padding(record.length),
    header(type === "5" ? "long-dir/" : "long-file", mode, size, type),
  ];
};

/** The archive bytes for `entries`, with a directory entry for every parent. */
export const tar = (entries: ReadonlyArray<TarEntry>): Uint8Array => {
  const parts: Uint8Array[] = [];
  const dirs = new Set<string>();
  for (const entry of entries) {
    const segments = entry.path.split("/").slice(0, -1);
    for (let i = 1; i <= segments.length; i++) {
      const dir = segments.slice(0, i).join("/");
      if (dirs.has(dir)) continue;
      dirs.add(dir);
      parts.push(...headersFor(`${dir}/`, 0o755, 0, "5"));
    }
    parts.push(...headersFor(entry.path, entry.mode, entry.bytes.length, "0"));
    parts.push(entry.bytes);
    parts.push(padding(entry.bytes.length));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
