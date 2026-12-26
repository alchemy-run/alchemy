# Look up a shipment with Nanocode and Workers AI

The Worker asks a clerk in a Durable Object for the tracking code of order 42.
The model calls a typed lookup tool. Repeating the request reads the answer
from the same Nanocode session.

Use a Cloudflare profile with Workers AI and SQLite Durable Objects available.
From this directory, run `pnpm deploy`, then open the printed URL. The response
should include `DELTA-6732`. Run `pnpm destroy` to remove the deployment.
`pnpm test` deploys a test stack, checks the response and tears it down.

The endpoint is public and the order is fixed for the demo. Authenticate callers
and choose a separate session key per customer before using real order data.
