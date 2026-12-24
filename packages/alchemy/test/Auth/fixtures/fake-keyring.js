// A stand-in for the OS keyring's CLIs, `secret-tool` (Linux) and
// `security` (macOS), over a JSON file at FAKE_KEYRING. FAKE_KEYRING_MODE is
// "broken" (no D-Bus: every call fails), "forgetful" (stores succeed but
// keep nothing), "failing-clear" (a clear deletes, then exits 1, as an
// interrupted helper would), "one-way" (failing-clear, and stores keep
// nothing) or unset.
import * as fs from "node:fs";

const file = process.env.FAKE_KEYRING;
const mode = process.env.FAKE_KEYRING_MODE;
const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
const save = (entries) => fs.writeFileSync(file, JSON.stringify(entries));
const tool = process.env.FAKE_KEYRING_TOOL;
const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
if (mode === "broken") {
  process.stderr.write("Cannot autolaunch D-Bus without X11 $DISPLAY\n");
  process.exit(1);
}
const stdin = () => fs.readFileSync(0, "utf8");
const entries = load();
if (tool === "secret-tool") {
  const account = after("account");
  if (args[0] === "lookup") {
    if (entries[account] === undefined) process.exit(1);
    process.stdout.write(entries[account]);
  } else if (args[0] === "store") {
    const secret = stdin().trim();
    if (mode !== "forgetful" && mode !== "one-way") save({ ...entries, [account]: secret });
  } else if (args[0] === "clear") {
    delete entries[account];
    save(entries);
    if (mode === "failing-clear" || mode === "one-way") process.exit(1);
  }
} else if (tool === "security") {
  if (args[0] === "-i") {
    const command = stdin();
    const account = /-a "([^"]*)"/.exec(command)[1];
    const secret = /-w (\S+)/.exec(command)[1];
    if (mode !== "forgetful" && mode !== "one-way") save({ ...entries, [account]: secret });
  } else if (args[0] === "find-generic-password") {
    if (entries[after("-a")] === undefined) process.exit(44);
    process.stdout.write(`${entries[after("-a")]}\n`);
  } else if (args[0] === "delete-generic-password") {
    if (entries[after("-a")] === undefined) process.exit(44);
    delete entries[after("-a")];
    save(entries);
    if (mode === "failing-clear" || mode === "one-way") process.exit(1);
  }
}
