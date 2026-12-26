// A stand-in for the coordinator's launcher. `profile serve --stdio` speaks
// the coordinator protocol over an in-memory store, with the protocols in
// its package.json's `stubProtocols` (default [1]); reading "die" exits
// without answering and reading "fail" answers with an error. Any other
// command prints what ran, so a launcher test can see the handoff.
import * as fs from "node:fs";
import path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
const args = process.argv.slice(2);
if (args[0] !== "profile" || args[1] !== "serve") {
  console.log(
    JSON.stringify({ ran: "coordinator", version: pkg.version, cwd: process.cwd(), args }),
  );
  process.exit(0);
}
fs.appendFileSync(path.join(process.env.ALCHEMY_HOME, "coordinator-starts"), "x");
const store = new Map();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const reply = (body) => process.stdout.write(`${JSON.stringify({ id: request.id, ...body })}\n`);
  switch (request.op) {
    case "hello":
      return reply({
        ok: true,
        result: { protocols: pkg.stubProtocols ?? [1], version: pkg.version },
      });
    case "read":
      if (request.key === "die") process.exit(3);
      if (request.key === "fail")
        return reply({ ok: false, error: { message: "the stub refused" } });
      return reply({
        ok: true,
        result: store.has(request.key)
          ? { _tag: "Found", text: store.get(request.key) }
          : { _tag: "Missing" },
      });
    case "write":
      store.set(request.key, request.text);
      return reply({ ok: true, result: null });
    default:
      return reply({ ok: false, error: { message: `unsupported ${request.op}` } });
  }
});
