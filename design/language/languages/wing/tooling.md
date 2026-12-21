# Wing: tooling

Back to [overview](overview.md).

Wing's tooling is one npm package, `winglang`, whose `wing` CLI compiles, runs, tests, packages and documents Wing projects; a language server (`wing lsp`, the same WASM compiler) behind a VS Code extension; and the Wing Console, a local web UI over the simulator. Testing is the strongest part: `test "…" { }` blocks are inflight code that runs against a fresh copy of the application, on the simulator by default or on a real cloud with `-t tf-aws`, and passing cloud runs record a snapshot of the synthesized Terraform so CI can assert "output unchanged" without deploying. Libraries ("winglibs") are npm packages produced by `wing pack`; a set of trusted libraries lives in a separate `winglang/winglibs` repository. There is no formatter, no package manager of its own, and no code store beyond files plus git.

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17` or its docs, path given) or **(sketch)** (written here, not compiled).

---

## 1. The CLI

**(real)** `packages/winglang/src/cli.ts` command list and `docs/api/02-cli-user-manual.md`:

| Command | Does |
| --- | --- |
| `wing new <template>` | Scaffold from `project-templates/wing/`: `empty`, `http-api`, `private-api`, `react-vite`, `slack`; `--language ts` for the TypeScript front end |
| `wing compile [entry] -t <platform>` | Compile and synthesize; default platform `sim`; multiple `-t` stack platforms; `--value key=v` / `--values file` feed platform parameters |
| `wing run` / `wing it [entry]` | Start the Wing Console on the simulator, with hot reload |
| `wing test [entry...] [--test-filter re] [--retry n] [-t platform] [-s mode] [-o out.json]` | Run tests ([section 3](#3-the-test-runner)) |
| `wing pack` | Compile and produce an npm tarball of a Wing library |
| `wing docs` | Generate `API.md` from docstrings |
| `wing secrets [entry]` | Prompt for each `cloud.Secret` and store it the platform's way (`~/.wing/secrets.json` on `sim`) |
| `wing lsp` | Language server on stdio |

Entrypoints are `main.w`, `*.main.w` and `*.test.w` (or `.ts`); top-level statements are allowed only in entrypoints, and only non-entrypoint files export APIs. `.env`, `.env.local`, `.env.[mode]` and `.env.[mode].local` are loaded per command mode and read with `util.env`.

---

## 2. Editor support

The language server runs the same `wingc.wasm` as the compiler, so diagnostics in the editor are the compiler's. Its Rust modules (`wingc/src/lsp/`) implement completions (2 189 lines, the largest), hover, go to definition, rename (with a visitor that respects keyword-argument names, after a 2024 rename bug), signature help, code actions and document symbols. The VS Code extension (`packages/vscode-wing`) starts `wing lsp`, and debugging uses VS Code's JavaScript debugger with source maps.

**(real)** `docs/docs/06-tools/03-debugging.md`:

> Internally Wing uses JavaScript to execute preflight and inflight code, so standard JavaScript debugging tools can be used … Note that inflight code will be executed among multiple child processes, so it's recommended to use a debugger that supports automatically attaching to child processes.

Hover shows phases in signatures (`inflight (message: str): void`), which is where a reader learns which calls emit infrastructure and which run later: a Hacker News commenter found that "function calls using the same syntax either emit terraform code or JS" is not obvious at call sites, and a Wing engineer answered that "the compiler uses type checking to enforce" it.

---

## 3. The test runner

Every `test` block is an inflight closure registered as a `std.Test` construct. Each test gets its own copy of the application.

**(real)** `docs/api/02-cli-user-manual.md`:

```wing
bring cloud;
let b = new cloud.Bucket();

test "put" {
  assert(b.list().length == 0);
  b.put("hello.txt", "world");
  assert(b.list().length == 1);
}

test "get" {
  b.put("hello.txt", "world");
  assert(b.get("hello.txt") == "world");
}
```

```sh
$ wing test test_bucket.test.w
pass | test_bucket.test.w | root/test:get
pass | test_bucket.test.w | root/test:put
```

| Mode | What runs | Isolation |
| --- | --- | --- |
| `sim` (default) | Simulator; permissions enforced as in [phases.md](phases.md#8-the-simulator) | A separate simulated environment per test (`root/env0`, `env1`, …) |
| `-t tf-aws` (also `tf-*`, `awscdk`) | `terraform init/apply`, a cloud `TestRunner`, `destroy` | "the test framework will deploy a separate copy of your application for each test" |
| Cloud snapshots (`-s deploy`/`assert`/`update`/`never`/`auto`) | After a passing cloud run, `main.tf.json` is stored in `<test>.tf-aws.snap.md`; under `CI`, only the snapshot is compared | Lets CI check synthesized infrastructure without deploying |
| Custom harness (2025-01, #7249) | A platform can supply its own test harness | — |

`--retry` defaults to 3 for cloud tests "when running tests on the cloud there could be intermittent issues". The repository's own test suite is the same mechanism at scale: `tests/valid/*.test.w` run on `sim` and `tf-aws`, with every compiler output snapshotted under `tools/hangar/__snapshots__/` (the source of the generated code shown in [phases.md](phases.md#68-the-generated-javascript-for-one-program)), and `tests/invalid/*.test.w` snapshot the error messages.

---

## 4. The Wing Console

`wing it` opens a web UI over the simulator: an explorer of the construct tree, a map of resources with their lift connections, per-resource panels (send to a queue, download from a bucket, call an API route), logs and traces, the test list, and "Expose" for an HTTPS tunnel (`https://{ID}.endpoints.wingcloud.dev/`). Resource panels are extensible through the `ui` module (`ui.Button`, `ui.Field`, `ui.Section` in `docs/api/04-standard-library/ui`). The Console's license is source-available ("you can't use it for commercial purposes"); the rest of the repository is MIT. A 2025-10 commit removed the sign-in requirement after the company closed. Tunnels depend on a Wing Cloud endpoint whose availability after the shutdown was not checked.

---

## 5. Libraries and packaging

A Wing library is an npm package whose public API is every `pub` declaration in its non-entrypoint files, namespaced by directory.

**(real)** `docs/docs/04-winglibs/01-what-are-winglibs.md`:

```wing
bring "my-wing-payments-library" as payments;
new payments.charges.Charge();
new payments.customer.Customer();
```

| Fact | Detail |
| --- | --- |
| Format | npm tarball from `wing pack`; publish with npm or GitHub Packages |
| Import | `bring "pkg" as x;`; trusted libraries under the `@winglibs` scope also import as `bring containers;` |
| Trusted ecosystem | `github.com/winglang/winglibs`: openai, cognito, dynamodb, redis, containers and others |
| Exports | Classes, structs, interfaces, enums; constants not yet (#3606); no explicit export statement (#129) |
| Package manager | npm; `wing install` was planned (#1037); the compiler warns when dependencies were installed with pnpm/yarn/bun (`lib.rs`) |
| Versioning, lock files | npm's |

---

## 6. Documentation and learning material

`docs/` in the repository holds the language reference, concepts, 43 "Wing by example" pages, platform guides, FAQ, contributor docs and RFCs; `wing docs` renders library docs from docstrings; standard-library references are generated from JSII (`packages/@winglang/jsii-docgen`). A browser playground (`play.winglang.io`) and an interactive preflight/inflight tutorial (`winglang.io/learn`) are linked from the docs; their state after the shutdown was not checked. The website is up as of 2026-12 (the fix-sprint posts were published there in 2026-08/09).

---

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Tests as runtime-stage closures that run against a fresh copy of the application | The same test checks local emulation and the real cloud | A real-cloud run per test is slow (docs show 1m31s for one test) |
| Snapshot the synthesized infrastructure after a passing cloud run, assert it in CI | Cheap CI check that infrastructure did not change | Snapshot churn on every legitimate change |
| Run the editor's language server from the same compiler artifact | No divergence between editor and build diagnostics | WASM start-up and memory cost per editor session (not measured in sources) |
| A visual console over the local emulator showing lift connections | Makes the inferred permission graph visible | A product to maintain; Wing's became source-available and company-dependent |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- `docs/api/02-cli-user-manual.md` (full), `docs/docs/02-concepts/04-tests.md`, `06-tools/02-wing-console.md`, `06-tools/03-debugging.md`, `04-winglibs/*`, `999-faq/041-is-the-console-open-source.md`, `docs/typescript/00-index.md`
- `packages/winglang/src/cli.ts`, `src/commands/` (file list), `src/commands/lsp.ts`; `packages/winglang/project-templates/wing/` (directory list); `packages/vscode-wing/src/` (file list); `packages/@winglang/wingc/src/lsp/` (file list and sizes), `src/lib.rs` (package-manager warning)
- `tools/hangar/README.md`, `tools/hangar/__snapshots__/` (directory list)
- Commit log via the GitHub API (#7249 custom test harnesses, #7264/#7269 console sign-in, #7017 rename fix)
- [Show HN: Winglang](https://news.ycombinator.com/item?id=38545538) (read via a summary)

Not verified: the playground, the interactive tutorial and Console tunnels after 2025-04; the `ui` module's Console integration (headings only).
