# Auth0 Event Stream

An Auth0 event stream that POSTs user lifecycle events to a Cloudflare Worker, which checks the bearer token and keeps each event in a Durable Object.

| File | What it declares |
| --- | --- |
| `src/WebhookToken.ts` | The bearer token (`Alchemy.Random`), minted once and kept in state |
| `src/Inbox.ts` | The `Inbox` Durable Object that keeps the latest events |
| `src/Receiver.ts` | The Worker: `POST /events` takes Auth0's deliveries, `GET /events` lists them; both require the token |
| `alchemy.run.ts` | The `Auth0.EventStream` on `user.created`, `user.updated` and `user.deleted`, delivering to the Worker's URL with the token |

The token is bound to the Worker as a secret and sent to Auth0 as the stream's write-only webhook secret; neither the stream's attributes nor the logs show it.

Event streams are a paid Auth0 feature.

## Run

Set up Auth0 credentials ([Setup](https://alchemy.run/auth0/setup)) and Cloudflare credentials, then from this directory:

```sh
pnpm run deploy
```

Read what arrived (the `token` output is the bearer token):

```sh
curl -H "Authorization: Bearer $TOKEN" "$URL/events"
# {"events":[{"id":"evt_…","type":"user.created","time":"…","userId":"auth0|…"}]}
```

## Test

`bun test` deploys the stack, checks that the Worker refuses a caller without the token, asks Auth0 to send a `user.created` test event through the stream, and polls the Worker until the event is there. Then it destroys the stack.

## Cleanup

```sh
pnpm run destroy
```
