import { strict as assert } from "node:assert";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";

const schema = process.argv[2]!;
const key = crypto.randomUUID();
const children = new Set<ChildProcess>();
async function runner(phase: string, ready: string) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  socket.close();
  await once(socket, "close");
  const child = fork(new URL("./ClusterRunner.ts", import.meta.url), [
    key,
    phase,
    String(address.port),
    schema,
  ]);
  children.add(child);
  const exit = once(child, "exit");
  const result = await Promise.race([once(child, "message"), exit]);
  assert.equal(result[0], ready, "Runner exited before " + ready);
  return { child, exit };
}

try {
  const owner = await runner("kill", "in-model");
  const replacement = await runner("recover", "joined");
  assert.ok(owner.child.kill("SIGKILL"));
  assert.deepEqual(await owner.exit, [null, "SIGKILL"]);
  assert.deepEqual(await replacement.exit, [0, null]);
} finally {
  for (const child of children)
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
