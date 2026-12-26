# Auth0 Log Stream

An Auth0 log stream that delivers failed logins and failed token requests to a Cloudflare Worker, which checks the `Authorization` header and keeps a few fields of each entry in a Durable Object.

| File | What it declares |
| --- | --- |
| `src/WebhookToken.ts` | The token (`Alchemy.Random`), minted once and kept in state |
| `src/LogBook.ts` | The `LogBook` Durable Object that keeps the latest entries (type, date, description, client ID only) |
| `src/LogReceiver.ts` | The Worker: `POST /logs` takes Auth0's batches, `GET /logs` lists the entries; both require `Authorization: Bearer <token>` |
| `alchemy.run.ts` | The `Auth0.LogStream` of type `http`, filtered to `auth.login.fail` and `auth.token_exchange.fail`, delivering JSON arrays to the Worker's URL |

The token is bound to the Worker as a secret and sent to Auth0 as the stream's write-only `Authorization` header; neither the stream's attributes nor the logs show it.

Log streams are a paid Auth0 feature, and a plan allows a few per tenant.

## Run

Set up Auth0 credentials ([Setup](https://alchemy.run/auth0/setup)) and Cloudflare credentials, then from this directory:

```sh
pnpm run deploy
```

Read what arrived (the `token` output is the token):

```sh
curl -H "Authorization: Bearer $TOKEN" "$URL/logs"
# {"entries":[{"logId":"…","type":"feccft","date":"…","description":"Unauthorized","clientId":"…"}]}
```

## Test

`bun test` deploys the stack, checks that the Worker refuses a caller without the token, requests a token as an application that doesn't exist (Auth0 logs a failed client credentials exchange, `feccft`), and polls the Worker for up to three minutes until the entry arrives. Then it destroys the stack, which deletes the log stream.

## Cleanup

```sh
pnpm run destroy
```
