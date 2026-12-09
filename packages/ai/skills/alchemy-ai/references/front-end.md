# Serving agents to a front end

A page talks to two things: an Api over the Domain model, for commands and the board's views, and a route the Worker serves from the session, for the agent's status and transcript. Domain knows nothing of a session, so the model never holds either.

For the model's blocks (aggregate, view, stream, projection, Api), use the `alchemy-domain` skill's `references/building-blocks.md`. For the page (client, Commands, Subscriptions, stories, hosting), use its `references/frontend/` files. This file covers only what is specific to sessions.

## Read a session from the Worker

The session's client reads it from outside its object: `status` is `{ status, queued, live }`, and `history({ after, take })` is the items stored after `after`. Serve both on one route, keyed like the session (the id of what it works on), and give the answer one Schema that the page decodes with.

```typescript
// src/SessionRead.ts
export const SessionRead = Schema.Struct({ ...SessionState.fields, ...SessionPage.fields });

// src/Worker.ts
const session = triage.get(number);
const after = Number(url.searchParams.get("after") ?? 0);
const read: SessionRead = {
  ...(yield* session.status),
  ...(yield* session.history({ after, take: 100 })),
};
return yield* HttpServerResponse.json(read);
```

The page polls it with the `seq` of the last item it has, so each answer holds only what is new. The value Schemas (`SessionState`, `SessionPage`, `SessionEntry`, `QueuedMessage`) are in `@alchemy.run/ai/Session`; a browser can bundle them. In the page, make the read a service (`Sessions`) so a test can give the session itself in place of the network.

`live` is the answer as far as the model has written it and the tools that are running: a snapshot a harness updates a few times a second, never stored, and absent when nothing is in flight. `events()` works from outside the object too, by asking it every second.

More: [Read a session from the Worker](https://alchemy.run/ai/front-end#read-a-session-from-the-worker), [Read a session from outside](https://alchemy.run/ai/hosting#read-a-session-from-outside).

## Two Apis: one verified, one for the page

- The page's Api lists only the commands a person may send (`ReportIssue`, `CommentOnIssue`) and serves every view. Leave out the commands only an agent sends.
- Keep the Api you pass to `Verify` to the commands that change the business.

Acting on a session is a command too: a policy passes it to the session with the process's client. A page never calls `send` or `steer`.

More: [Serve what the front end may use](https://alchemy.run/ai/front-end#serve-what-the-front-end-may-use), [Act on the session with commands](https://alchemy.run/ai/front-end#act-on-the-session-with-commands).

## Build the page so it never waits

Follow [Integrate with Foldkit](https://alchemy.run/domain/foldkit) for the client, `DomainFoldkit.make`, and hosting with `Cloudflare.Website.Foldkit`. On top of it, for a page over sessions:

- Keep what was read of each thing the page opened, keyed by its id, and resume each transcript from the `seq` of its last item.
- Show a new issue or a reply the moment it is submitted, in a `pending` list. Drop it when the board's copy arrives (the item in the transcript), and take it back with its words when the command fails.
- While something the page sent is pending, show the agent as working, whatever status last arrived: a command reaches the session a moment after the page sends it.
- Keep the open thing in the address, so a refresh or a shared link opens it again.

More: [Read it in a Foldkit app](https://alchemy.run/ai/front-end#read-it-in-a-foldkit-app), [Optimistic updates](https://alchemy.run/domain/optimistic-updates).

## Push instead of poll

`session.serve(request)` answers a WebSocket upgrade with a socket the session's object holds, which pushes every event (`status`, `item`, `live`). Read it in the page with `SessionClient.events(url, { after })`. It only reads unless `serve` is given `allow`; with `allow` and cookie auth, pass `origins`. `tail` starts a long session from its last items, `reconnect: true` on `SessionClient.connect` keeps a chat open through a lost network, and an `idle` status says how the turn ended (`stopReason`, as the Agent Client Protocol names it). Every stream reports one `live` as it starts, so a page that reconnects drops a stale draft.

```typescript
// src/Worker.ts
return yield* triage.get(number).serve(request);

// web
SessionClient.events(`/live/${number}`, { after: lastSeq });
```

For an interface of your own, serve an Effect RPC group from a `Cloudflare.RpcDurableObject` that yields the process.

More: [Push a session over a socket](https://alchemy.run/ai/front-end#push-a-session-over-a-socket), [Or serve the session over RPC](https://alchemy.run/ai/front-end#or-serve-the-session-over-rpc).
