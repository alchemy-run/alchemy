import type { Files, SandboxExec } from "alchemy/Sandbox";
import * as Effect from "effect/Effect";
import * as Response from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

export const PdfRange = Schema.Struct({ first: Schema.Int, last: Schema.Int });

// Run both Poppler programs in one sandbox. Binary output stays off the
// command log and outside the mounted workspace.
const render = String.raw`
import base64, json, math, os, pathlib, shutil, subprocess, sys, tempfile

path = pathlib.Path(sys.argv[1]).resolve()
if not path.is_relative_to("/workspace") or not path.is_file():
    sys.exit("PDF not found. Check the file path under /workspace.")
if not shutil.which("pdfinfo") or not shutil.which("pdftoppm"):
    sys.exit("PDF pages require poppler-utils in the sandbox image.")
size = path.stat().st_size
info = subprocess.run(["pdfinfo", path], capture_output=True, env={**os.environ, "LC_ALL": "C"})
if info.returncode:
    sys.exit("Cannot open this PDF with pdfinfo. Check whether it is encrypted or damaged.")
fields = dict(line.split(b":", 1) for line in info.stdout.splitlines() if b":" in line)
count = int(fields[b"Pages"])
if count < 1:
    sys.exit("PDF has no pages")
budget = 2 * 1024**2
if len(sys.argv) == 2 and count <= 10 and size <= budget:
    with path.open("rb") as f:
        data = f.read(budget + 1)
    if len(data) != size:
        sys.exit("PDF changed during Read. Open it again.")
    result = dict(document=base64.b64encode(data).decode("ascii"))
else:
    first, last = map(int, sys.argv[2:]) if len(sys.argv) > 2 else (1, min(10, count))
    if not 1 <= first <= last <= count or last - first >= 20:
        sys.exit(f"PDF has {count} pages. Select up to 20 pages within 1-{count}.")
    with tempfile.TemporaryDirectory() as temp:
        prefix = pathlib.Path(temp) / "page"
        pages = last - first + 1
        edge = 1600 if pages == 1 else min(1200, math.isqrt(10 * 1200**2 // pages))
        rendered = subprocess.run(["pdftoppm", "-f", str(first), "-l", str(last), "-scale-to", str(edge),
                                 "-jpeg", "-jpegopt", "quality=70", path, prefix], stderr=subprocess.DEVNULL)
        if rendered.returncode:
            sys.exit(f"Could not render PDF pages {first}-{last} of {count}.")
        files = sorted(prefix.parent.glob("page-*.jpg"), key=lambda f: int(f.stem.split("-")[1]))
        if len(files) != pages:
            sys.exit("Poppler did not produce every requested page")
        rendered_size = sum(f.stat().st_size for f in files)
        if rendered_size > budget:
            sys.exit(f"Pages {first}-{last} use {rendered_size} JPEG bytes, over the {budget}-byte limit. "
                     "Request fewer pages or use Python to crop the original.")
        result = dict(images=[base64.b64encode(f.read_bytes()).decode("ascii") for f in files])
with open("/tmp/nanocode-pages.json", "x") as out:
    json.dump(dict(pageCount=count, **result), out)
`;

export const poppler = <E>(
  box: SandboxExec<E> & { files: Partial<Pick<Files<E>, "read">> },
  path: string,
  range?: typeof PdfRange.Type,
) =>
  Effect.gen(function* () {
    if (!box.files.read)
      return Response.text("PDF rendering requires sandbox file reads", { status: 501 });
    const result = yield* box.exec(
      [
        "python3",
        "-I",
        "-c",
        render,
        path,
        ...(range ? [String(range.first), String(range.last)] : []),
      ],
      { cwd: "/tmp", timeout: "60 seconds" },
    );
    if (result.exitCode !== 0)
      return Response.text(result.stderr.trim().slice(-512) || "Unable to render PDF", {
        status: 422,
      });
    return Response.uint8Array(yield* box.files.read("/tmp/nanocode-pages.json"), {
      contentType: "application/json",
    });
  });
