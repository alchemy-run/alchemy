# Ship: tooling and the codebase store

The codebase is a content-addressed database of definitions (CAD) instead of files plus git. Back to [overview](overview.md); the Surface/Tree pair of one definition is in [overview.md](assessment.md#one-definition-two-views-stored-by-hash).

## Where the code lives on disk

A workspace keeps its CAD database in `.ship/` beside the project; global state follows XDG.

```bash
ship paths
ship paths --json
ship serve start | status | databases | stop
```

The download page: "workspace CAD databases stay workspace-local in `.ship/`". The databases chapter says the workspace store in `ship-serve` uses SQLite's `Single` connection kind: "opens files through the `unix-excl` VFS with `locking_mode=EXCLUSIVE`, so no other connection or process can open them", with 32-byte hashes bound and read without allocation (`Single.Stmt.hash32`). So the store is one exclusive SQLite file owned by the daemon; every tool talks to the daemon over a Unix socket (`$XDG_RUNTIME_DIR/ship`, or `.ship/serve.sock`). Engine details are in [domain.md](domain.md#engine-level).

## How editors and agents edit code

There is no file to save. An edit is an S-expression batch sent to the daemon, with a reason:

```bash
ship edit def add apps/demo@live --into App '(fn scale (doc "Scale a value by an optional factor defaulting to 2") ((value Int) (?factor Int (= 2))) (returns Int) (* value factor))' --why "Functions and pipes"
ship test apps/demo@live --mode both
```

The same batch language (`(mount Std) (add …)`) appears in every "rejected" example in the book, and `;>` annotations are the daemon's verdicts. Surface syntax is a projection; Tree is canonical. The daemon names definitions by `ship:` URI, never by bare `@id`:

```
duplicate definition: M.Point (declared in the contract at ship:app@live#M and again in the body at ship:app@live#M/Point; keep only the contract declaration)
```

| Front end | Role |
| --- | --- |
| `ship-lsp` | Language server |
| `ship-studio` | Web workbench |
| `ship-tui` | Terminal UI |
| `ship book search`, `ship symbols Std`, `ship query` | CLI lookup and structural query |
| "Agent skills" | Shipped in the install, per a third-party summary; not documented on the site (**unverified**) |

Addresses look like `apps/demo@live` (path + topic) and `ship:apps/book#BookApp/Chapters/Records/Rgb/green` (definition). The code reference shows each definition's address, signature, and "Uses / Used by" edges.

## Git and GitHub

The site documents no git integration. What is visible:

- Topics replace branches and worktrees; merges are Ship-native (`ship merge --into=@live`).
- Topic rules carry an `Export.Auto | Export.Manual` setting whose target is not documented.
- Ship's own compiler appears to live in a git checkout of `.sexp` files: the tools page benchmarks "a Ship checkout at commit 9920a01d3870-dirty"; a nightly failure points at `compiler/jvm-classfile.sexp`.
- Releases ship `Std` as "reproducible source snapshot, no git history".

Our reading, unconfirmed: the store exports canonical S-expression files that git can track, but review and merge happen in the store.

## The hash ladder

| Stratum | Role | Contents |
| --- | --- | --- |
| 1 | Permanent history | `@id`, `ChangeId`, `BlobHash` |
| 2 | Canonical semantic state | `content_hash`, `def_sig_hash`, `type_hash`, Merkle `state_root`, `SnapshotDigest` |
| 3 | Rebuildable caches | `check_key`, `closure_hash`, `evaluation_key`, `pin_hash`, native archives |

`content_hash` "hashes canonical AST structure without doc comments or path spelling". `def_sig_hash` "is the early-cutoff barrier". `closure_hash` covers "checked types, `#observe` mode, `Std.Name` path reads, and comptime file reads".

### `Std.Codebase`: hashes as values

The ladder is reified: snapshots of per-symbol hashes and a diff (`Std.Codebase.hash_delta_diff`) that says what changed and what a cache did.

```ship
#expect tax_delta.content_changed,
#expect Std.Bool.not(tax_delta.def_sig_changed),
#expect Std.Bool.not(
    caller_delta.check_key_changed
  ),
#expect caller_delta.closure_changed,
```

A body edit with a stable signature changes the callee's `content_hash`, keeps the caller's `check_key` (no re-typecheck) and changes the caller's `closure_hash` (tests re-run). A rename or doc edit changes nothing. `Std.Codebase.Read.fsck` checks store integrity; `Std.Codebase.Read.Service` is readable from `comptime` ([metaprogramming.md](metaprogramming.md#what-a-comptime-may-perform)).

## Verified squash merges

Every merge is one `Squash.Plan` that reconciles identities ("exact CAD IDs always win"), classifies moves separately from content edits, and is replayed and checked by `VerifiedSquash.verify`, the only constructor of the sealed token `VerifiedSquash.commit` accepts. A mismatch "fails closed with `:archive.invalid` without mutating the target". New definitions keep intended ids with `(pin-id ...)`.

## Topics and diff gates

Topics are workspaces (`@live`, `@docs/guide`, `@feat/x`). Policies live in `workspace.sexp`, written as Ship:

```ship
Std.Workspace.gate(
  topic =
    Std.Workspace.Topic.Under(
      Std.Workspace.TopicName("docs")
    ),
  gates =
    [
      Std.Workspace.Gate.Reject(
        Std.Workspace.QueryRef.Inline(
          Std.NonEmptyString("(!only (doc _*))")
        )
      )
    ]
);
```

```ship
  Std.Workspace.gate(
    topic =
      Std.Workspace.Topic.Under(
        Std.Workspace.TopicName("refactor")
      ),
    gates =
      [
        Std.Workspace.Gate.Warn(
          Std.Workspace.QueryRef.Inline(
            Std.NonEmptyString(
              "(!added (#todo _*))"
            )
          )
        )
      ]
  )
```

Patterns match trees: `_` is one node, `_*` any sequence.

| Matcher | Matches |
| --- | --- |
| `(#todo _*)` | Unfinished contract stubs |
| `(!diff)`, `(!diff .kind test)` | Any changed definition, optionally by kind |
| `(!added pat)`, `(!removed pat)` | Subtrees introduced or deleted (e.g. `(!added (#todo _*))`: newly introduced stubs) |
| `(!changed before after)` | Subtrees modified |
| `(!only pat ...)` | Any change outside the allowed patterns (`(!only (doc _*))`: any change that is not a doc edit) |

`(topic ...)` sets mode (`Whole`/`Partial`) and export; `(gate ...)` layers `Reject`/`Warn`/`Allow` additively, so a narrower topic never silently drops an inherited gate. Gates run in O(#changed defs) and preview from the CLI:

```bash
ship query apps/tasks '(!only (doc _*))' -t @docs/guide --diff=@live
ship query <scope> "(#todo _*)" -t @feat/...
```

Gates are Ship code with an effect (`Std.Workspace.Graph`) collected by a handler; queries are strings inside a `NonEmptyString`:

```ship
    let g =
      match Std.Workspace.collect(
        fn() { build_policy_workspace() }
      ) {
        | error :invalid_batch(m) ->
          Std.Defect.panic(m)
        | v -> v
      },
```

The workspace file is parsed and type-checked by `Std.Workspace.Manifest.parse`, so policy is code that is itself tested.

### Contract-first stubs and the `@live` gate

A module-level `#todo` lets callers type-check, traps at run time, and blocks `ship merge --into=@live` until removed. The `Channel` example is in [overview.md](assessment.md#contract-first-stubs).

## Testing

```ship
let observe_test =
  test(
    "Responsive #observe and #observe.display",
    let rel = Release { version = "0.9.0", channel = "nightly", targets = ["linux-x86_64", "macos-arm64", "wasm32-browser"], verified = true },
    #observe rel,
    #observe.display(summarize(rel)),
    #expect rel.verified
  );
```

- Tests are definitions with CAD identity (`Std.Test.Ref`, sharing identity with its `let`), so book chapters reference them by `ship:` URI and never go stale; renames never orphan docs.
- `#observe` renders values (via derived `Std.Inspect`) as `Std.Format.Doc` at 72 and 40 columns, byte-identical from interpreter and native under `--observe`. Outside `--observe` it evaluates and discards with no formatting cost.
- `#expect.type`, `#expect.error`, `#expect.expand` and `#expect.allocates(..., heap: n)` test types, errors, macro output and allocation (`n` counts heap words including headers; [memory](memory.md#3-who-frees-and-when)).
- A pending test needs a task note that exists, or the run fails.
- `ship test --mode both` runs interpreter and native.

## Sources

Book: [cad-and-hashing](https://ship-lang.dev/book/cad-and-hashing/), [topic-policies](https://ship-lang.dev/book/topic-policies/), [testing](https://ship-lang.dev/book/testing/), [databases](https://ship-lang.dev/book/databases/), [introduction](https://ship-lang.dev/book/introduction/). Code reference: [cad-and-hashing](https://ship-lang.dev/code/cad-and-hashing/). Site: [download](https://ship-lang.dev/download/), [tools](https://ship-lang.dev/tools/). Third party: [shippy](https://github.com/wayneblink/shippy) (`.ship/serve.sock`, `compiler/jvm-classfile.sexp`). All read 2026-12-20; full list in [overview.md](assessment.md#sources).
