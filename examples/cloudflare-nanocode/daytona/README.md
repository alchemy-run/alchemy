# A shared workspace for Nanocode and Daytona v2

Copy this directory into your stack. Use the Daytona **v2** provider with its matching Distilled client. This example needs `Daytona.Image`, `CreateSandbox`, `MountVolume` and bucket volumes. Include the Cloudflare and Daytona providers in the stack. Deploy with a Daytona project login and Cloudflare permissions to create Workers, R2 buckets and bucket-scoped account tokens.

```ts
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import * as Config from "effect/Config";
import Runner from "./daytona/Runner.ts";
import { resources } from "./daytona/resources.ts";

// Inside your stack
const { bucket } = yield* resources;
const runner = yield* Runner;
const agent = yield* Agent("Assistant", {
  token: yield* Config.Redacted("ASSISTANT_TOKEN"),
  provider: "claude",
  model: "claude-haiku-5-5",
  workspace: { storage: "r2", bucket, runner, network: true },
  instructions: "Use python3 with PyMuPDF and Pillow on files in /workspace. Inspect a small overview before rendering a detailed crop. Keep documents on disk.",
  deleteSessions: true,
});
```

The example opts into internet access for both Bash and CPython. Omit `network` to block it. Keep the runner private. Give the workspace its own bucket and use the application's existing authority for multi-user access. A single bearer token gives its holder access to all sessions in its account.

## Move a file-based client

1. Start a new session. Switching storage does not copy files from the SQLite workspace. Keep old sessions on their original backend until you have copied any files they need.
2. Upload the raw body to `POST /sessions/{encodedSession}/files?name=plan.pdf` with the agent's usual authorization and a known content length. Keep the returned path. A repeated filename may be renamed.
3. Put that path in the prompt. Leave the PDF out of inline document inputs. Select direct orchestration on the first turn unless the agent is configured with a Worker Loader for Code Mode. Nanocode remembers orchestration for the session.

```ts
const turn = {
  request_id: crypto.randomUUID(),
  provider: "claude",
  model: "claude-haiku-5-5",
  claude_orchestration: "direct",
  prompt: `Inspect ${upload.path} with python3. Render the relevant page and check the title block.`,
};
```

For Codex, use `codex_orchestration: "direct"` with your Codex model. Keep the usual turns and events transport. Read an artifact with `GET /sessions/{encodedSession}/files/workspace/report.html`. The client should apply its own policy before rendering generated HTML.

The workspace holds files up to 20 MiB per PDF upload and 5 MiB for other uploads. Those limits do not change a model's inline attachment budget. A fresh sandbox runs each Python command, including heredocs, with the session's R2 prefix mounted at `/workspace`. Only paths under that mount survive between commands. Use Python subprocesses for Linux programs in the image. Bash outside Python runs in WASM. The bucket has object storage semantics, so avoid concurrent edits to the same file and operations requiring atomic directory renames.

Alchemy creates the image once per build. The runner deletes each sandbox on exit and sets a two-minute deletion deadline. Deleting the session through the agent also deletes its workspace prefix. Destroying the stack with files left in the bucket requires the usual R2 retention decision.
