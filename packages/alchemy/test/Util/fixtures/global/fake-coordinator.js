// A stand-in for the coordinator's launcher. `global serve --stdio` speaks
// the global RPC protocol (effect/rpc, NDJSON) over an in-memory store,
// serving the alchemy/Profiles versions in its package.json's
// `stubProfiles` (default [1]); reading "die" exits without answering and
// reading "fail" answers with an error. With `stubNoGlobal` it predates
// global services (2.0.0-beta.88): `global` is an unknown command. Any other
// command prints what ran, so a launcher test can see the handoff.
import * as fs from "node:fs";
import path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
const args = process.argv.slice(2);
if (pkg.stubNoGlobal && args[0] === "global") {
  fs.appendFileSync(path.join(process.env.ALCHEMY_HOME, "coordinator-starts"), "x");
  console.log("USAGE\n  alchemy <subcommand> [flags]");
  process.exit(1);
}
if (args[0] !== "global" || args[1] !== "serve") {
  console.log(
    JSON.stringify({ ran: "coordinator", version: pkg.version, cwd: process.cwd(), args }),
  );
  process.exit(0);
}
fs.appendFileSync(path.join(process.env.ALCHEMY_HOME, "coordinator-starts"), "x");
const store = new Map();
const versions = pkg.stubProfiles ?? [1];
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message._tag === "Ping") return process.stdout.write(`${JSON.stringify({ _tag: "Pong" })}\n`);
  if (message._tag !== "Request") return;
  const exit = (exit) =>
    process.stdout.write(`${JSON.stringify({ _tag: "Exit", requestId: message.id, exit })}\n`);
  const succeed = (value) => exit({ _tag: "Success", value });
  const fail = (text) =>
    exit({
      _tag: "Failure",
      cause: [{ _tag: "Fail", error: { _tag: "GlobalError", message: text } }],
    });
  const { tag, payload } = message;
  if (tag === "alchemy/Global.hello") {
    return succeed({ version: pkg.version, services: { "alchemy/Profiles": versions } });
  }
  const call = tag.slice(tag.indexOf(".") + 1);
  switch (call) {
    case "read":
      if (payload.key === "die") process.exit(3);
      if (payload.key === "fail") return fail("the stub refused");
      return succeed(
        store.has(payload.key)
          ? { _tag: "Found", text: store.get(payload.key) }
          : { _tag: "Missing" },
      );
    case "write":
      store.set(payload.key, payload.text);
      return succeed(null);
    default:
      return fail(`unsupported ${call}`);
  }
});
