# Deploy a Nanocode session

Run these commands from `examples/nanocode` after installing the workspace dependencies.
Each stack keeps its own local Alchemy state. Save the deployment output URL as
`URL` for the Cloudflare examples. Both examples can incur inference charges.

## Give each account its own notebook

Configure Cloudflare credentials and `ANTHROPIC_API_KEY`. Generate a bearer
token and give the private authority its SHA-256 digest.

```sh
export TOKEN=$(openssl rand -hex 32)
digest=$(printf %s "$TOKEN" | openssl dgst -sha256 -r | cut -d' ' -f1)
export TENANTS=$(printf '[{"account":"team-a","digest":"%s"}]' "$digest")
pnpm run saas
```

Send a note, then read its history. Reuse an idempotency key only for a retry.

```sh
curl -fsS "$URL/notes/demo" -H "Authorization: Bearer $TOKEN" \
  -H 'Idempotency-Key: first' --data 'Remember that the launch is Friday.'
curl -fsS "$URL/notes/demo" -H "Authorization: Bearer $TOKEN"
```

Add another account and token digest to the `TENANTS` array and redeploy.
Each account has a separate history for `demo`. Tokens for the same account
share all its notes. Remove a digest and redeploy to revoke that grant.
Use `DELETE /notes/demo` with the same bearer to delete the notebook.

## Give a coding agent an E2B sandbox

Configure Cloudflare with Workers AI access. Set `E2B_ACCESS_TOKEN` and
`E2B_TEAM_ID`, or configure both in your Alchemy profile. Alchemy uses
the access token to mint a separate API key for the Worker.
The coding bearer grants access to every project and lets its holder run code.
Keep it private and keep secrets out of the sandbox.

```sh
export CODING_TOKEN=$(openssl rand -hex 32)
pnpm run coding
```

Use the coding deployment's URL. The first request can take longer while E2B starts the sandbox.

```sh
curl -fsS "$URL/projects/demo" -H "Authorization: Bearer $CODING_TOKEN" \
  -H 'Idempotency-Key: first' --data 'Write a test for addition and run node --test.'
curl -fsS -X DELETE "$URL/projects/demo" -H "Authorization: Bearer $CODING_TOKEN"
```

## Run two Effect Cluster runners on PostgreSQL

Use a Docker Swarm manager on an isolated test network. This example publishes
port 8080 without authentication. The model echoes the conversation locally.

```sh
pnpm run cluster
curl -fsS http://localhost:8080/notes/demo -H 'Idempotency-Key: first' --data 'one'
curl -fsS http://localhost:8080/notes/demo -H 'Idempotency-Key: second' --data 'two'
curl -fsS http://localhost:8080/notes/demo
```

The history should contain both turns. The runners share PostgreSQL tables.
When the entity moves to another runner, the database rejects further writes
from the old owner.

## Remove a deployment

Run the command for each stack you deployed. Keep its credentials available
until the destroy command finishes.

```sh
(cd saas && pnpm exec alchemy destroy)
(cd coding && pnpm exec alchemy destroy)
(cd cluster && pnpm exec alchemy destroy)
```

## Read a turn from a native runner

Use the URL and bearer token for an existing Nanocode runner. Set
`NANOCODE_SESSION` and `NANOCODE_REQUEST_ID` to the values used when
submitting the prompt. The example prints the saved status without resubmitting.

```sh
NANOCODE_URL="$URL" NANOCODE_TOKEN="$TOKEN" \
  NANOCODE_SESSION=notes NANOCODE_REQUEST_ID=ticket-123 bun remote.ts
```
