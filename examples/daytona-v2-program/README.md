# daytona-v2-program

An Effect HTTP program that runs inside a [Daytona v2](https://daytona.io) sandbox and runs the Python code it is sent in job sandboxes of its own.

- [`src/Runner.ts`](./src/Runner.ts) — `DaytonaV2.Sandbox` in its class form: the program, bundled at deploy and served from the sandbox's public preview URL. `POST /run` creates a job sandbox from the `Python` image through `DaytonaV2.CreateSandbox`, with no network and a 10-second limit, runs the code, and deletes the sandbox.
- [`src/Images.ts`](./src/Images.ts) — the `Node` image the program runs on, and the `Python` image each job boots from.
- [`alchemy.run.ts`](./alchemy.run.ts) — the stack.

The posted code never runs next to the Runner's Daytona key: each job sandbox is a separate machine. The Runner runs only this program, so it keeps its key in its own sandbox with `Gateway.Unprotected`. `/run` has no authentication: anyone who can reach the URL can start job sandboxes in your project. Put it behind your own auth before deploying it anywhere public.

## Commands

```sh
pnpm alchemy profile edit --add DaytonaV2   # once: log Alchemy in to Daytona v2
pnpm --filter daytona-v2-program deploy
curl -X POST --data 'print(6 * 7)' <url>/run
pnpm --filter daytona-v2-program test
pnpm --filter daytona-v2-program destroy
```
