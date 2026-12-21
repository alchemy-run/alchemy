# Unison: tooling

The content-addressed codebase, the UCM workflow, Share, transcripts, testing and MCP. Back to [overview](overview.md). How hashes are computed is on [type-system](type-system.md#what-goes-into-a-hash); UCM's commands as AST-database queries and typed rewrite rules on [metaprogramming](metaprogramming.md#7-the-codebase-as-the-metaprogram).

---

## 1. The content-addressed codebase

### Names are pointers; the store is append-only

`foo → #1krif5`. Editing `foo` adds `#amrl61` and moves the name. The old hash stays in the store forever. Typecheck results are cached in the codebase format, and the codebase lives in SQLite (since 2021, about a 100× size reduction over the earlier git-style files). The docs also note that `.unison` can simply be zipped.

```
before edit         after update            after propagation
foo → #1krif5       #1krif5  ← bar #doq7s1   (unused) #1krif5
bar → #doq7s1       foo → #amrl61            bar → #q2x… → foo #amrl61
```

### Watch expressions instead of a REPL

UCM watches `*.u` scratch files. A line starting with `>` is evaluated on save, and the result is cached by the expression's hash.

```unison
> List.map (x -> x * 10) [1, 2, 3]
--  ⧩ [10, 20, 30]
```

A watch must be pure. Results are cached "like spreadsheet cells": only expressions whose dependencies changed are recomputed.

### The edit loop (UCM transcript)

```
tour/main> find : [a] -> [a]          -- search by type
tour/main> view List.reverse          -- pretty-printed from the AST, precise `use`s inserted
tour/main> edit mySquare              -- prepends source to scratch.u (put --- above old work)

  -- scratch.u saved:
  ⍟ These names already exist. You can `update` them to your new definition:
      mySquare : Nat -> Nat

tour/main> update
  ⍟ I've updated these names to your new definition:
      mySquare : Nat -> Nat
tour/main> move mySquare square       -- rename: no hashes change, test cache survives
tour/main> dependents square          -- exact reverse index
```

### How updates propagate

When the new definition has the same (or a compatible) type, UCM rewrites every transitive dependent to point at the new hash. When the type changes, it opens a temporary branch and puts **every** affected dependent, direct and indirect, into the scratch file. The codebase never enters a broken state.

```
scratch/main> edit Box                 -- type Box = Box Nat  →  type Box = Box Int
scratch/main> update
  Some definitions don't typecheck with your changes. I've updated the file
  scratch.u with the definitions that need fixing...
  I've also switched you to a new branch update-main for this work.
scratch/update-main>                   -- fix Box.toText; delete Box.print from the
scratch/update-main> update            --   file to delete it in the same change set
  ~ type Box   ~ Box.toText   - Box.print
scratch/main>                          -- temp branch merged and removed
scratch/main> todo                     -- "edit frontier" + suggested order when work remains
```

### Projects, branches, merge, conflicts

One codebase holds many projects. A project has branches, and dependencies live in `lib`. A merge conflicts only when both sides edited the **same definition** (a new merge algorithm shipped in 2024). Formatting, import order and definition order cannot conflict.

```
scratch/main> project.create helloProjects         -- installs lib.base
helloProjects/main> branch myFeature
helloProjects/myFeature> update
helloProjects/myFeature> merge /myFeature /main
helloProjects/main> merge /topic                   -- conflict:
  -- scratch file, conflicted terms labeled by branch:
  -- tmp/main          term1 = 1 + 2 + 4000
  -- tmp/updateTerm1   term1 = 1 + 2 + 5000
tmp/merge-topic-into-main> update
tmp/merge-topic-into-main> merge.commit
helloProjects/main> reflog                         -- every change is a namespace hash
helloProjects/main> reset 3                        -- or undo / redo (2.0)
```

`UCM_MERGETOOL` sends conflicts to a 3-way tool as `$LOCAL`/`$REMOTE`/`$BASE`/`$MERGED` `.u` files. `history` is the counterpart of `git log`, and `reflog.project` of `git reflog`.

### Dependencies and Unison Share

Because a library is just hashes in `lib`, two versions of it can coexist. A "conflict" becomes two `Email` types you consolidate when it suits you. `upgrade` repoints dependents from the old version to the new one, using the same propagation machinery.

```
myProject/main> lib.install @unison/base/releases/7.21.0
myProject/main> upgrade unison_base_7_20_0 unison_base_7_21_0   -- temp branch if non-type-preserving
myProject/main> upgrade.commit
myProject/main> auth.login
myProject/main> push                                -- → @me/myProject/main (private by default)
scratch/main> clone @unison/json/topic json/my-topic
myProject/main> release.draft 1.0.0                 -- /releases/drafts/1.0.0; Share squashes history
```

A project can carry `README` and `ReleaseNotes` Doc terms, which Share renders. A contributor branch is `@owner/project/@me/branch`, and Share renders PRs as definition-level diffs.

---

## 2. Transcripts

Markdown transcripts script UCM: `unison` and `ucm` fences run top to bottom against a fresh (or forked) codebase, writing a `.output.md`. They are the test format for UCM itself, for the serialization builtins, for the specializer (where residual code diffs show up in review), and for bug reports and docs.

````markdown
```ucm :hide
scratch/main> builtins.mergeio
```
```unison
myTerm = "hi"
```
```ucm
scratch/main> add myTerm
scratch/main> edit myTerm
scratch/main> load scratch.u
```
```ucm :error
scratch/main> add failureExpected
```
````

The language research's copy of this example used `builtins.merge` and `myTerm = "Hello world"` with only `add myTerm`. `ucm transcript.fork t.md --codebase ./cb` runs against a copy; `transcript.in-place` mutates it.

---

## 3. Testing

### `test>` watches and cached results

A test is a term of type `[Result]`. Pure tests are cached by hash, so `test` re-reports old results without running anything. After a rename the cache still holds. After an edit, exactly the dependents of the changed definitions run again. The `test` command runs on a sandboxed runtime since 1.1 ([metaprogramming](metaprogramming.md#sandboxing-by-reflecting-dependencies)).

```unison
test> square.tests.ex1 = check (square 4 == 16)

test> square.tests.prop1 = verify do
  Each.repeat 100
  a = Random.natIn 0 100
  b = Random.natIn 0 100
  labeled "multiplicative" do
    ensure (square a * square b == square (a * b))
```

```
tour/main> test
  Cached test results (`help testcache` to learn more)
  ◉ square.tests.ex1      : Passed
  ◉ square.tests.prop1    : Passed
```

`test.verify : '{g, Exception, Each, Random, Label} () ->{g} [Result]` gives property testing and test cases from abilities: `Each.repeat`, `each list`, `nats`/`ints`/`floats` (corner cases first), `ensureEqual`/`ensureLess` and friends. A test that uses `IO` is a thunk run by `io.test` or `io.test.all`, and it is never cached.

---

## 4. MCP: agents run transcripts

UCM ships an MCP server (`ucm mcp`). Since 2.0 it has five tools, four of which run transcripts at increasing privilege (covering typecheck-code, search-by-type and view-definitions), so an agent can do anything a transcript can. The `learn` topics were tuned against 59 benchmark tasks until an unprompted agent succeeded.

| Tool | Allows |
| --- | --- |
| `transcript-read-only` | find, view, docs, history, diffs, Share search |
| `transcript` | typecheck, update, merge, rename, branches, `lib.install` |
| `transcript-io` | `run`, `io.test` |
| `transcript-all` | push, delete |
| `learn` | lazily loaded help topics |

The tiering is an effect hierarchy for the metaprogram: read the store, edit it reversibly, run arbitrary code, act externally.

---

## 5. Trade-offs

### Codebase-as-database vs files

| | Unison store | Text files + git |
| --- | --- | --- |
| Rename | Instant, no diff, no downstream breakage | A diff in every file that uses it, and broken users downstream |
| Build | None. Typechecked once per hash, forever | Incremental caches that drift |
| Merge | Per definition. Formatting can't conflict | Per line |
| Dependency versions | Coexist by hash | Diamond conflicts |
| Mid-refactor | Always runnable. `todo` shows the frontier | Broken until it is finished |
| Editors, grep, GitHub review, agents | Need UCM, LSP or MCP. Comments are lost | Work as they are |
| Tooling cost | Unison built Share, LSP, MCP, a Desktop app, merge-tool glue | Exists already |

### Hash identity vs stable ids

| | Hash only (Unison terms) | Stable id + hash (Ship, our §13) |
| --- | --- | --- |
| Caching, deploy diff, proofs | Exact | Exact (via the hash ladder) |
| "The same thing, edited" | Not expressible for terms. Names fill in, and Cloud adds `ServiceName` | `@id` survives edits |
| Types | `unique` GUID survives edits by name | `@id` |
| Durable data typed by hash | Old values can't be read once the type changes ([effects](effects.md#the-schema-evolution-problem)) | Can version by `@id` |

## What we take

- **Hashes are the identity of anything durable**: definitions, proofs, test results, deploy artifacts ([§3 Principles](../../design.md#3-principles)). Unison shows the payoff in practice: renames that touch nothing, no builds, test caches that survive renames and re-run exactly the affected tests, per-definition merges, and coexisting dependency versions. Our proof cache ([§9.3](../../design.md#93-caching-and-early-cutoff)) is the same mechanism.
- **Update propagation with a frontier**: type-preserving edits propagate automatically, while type-changing edits open a temporary branch with every affected dependent and a `todo` frontier. This is the UX for "an `effect` release changed a contract", and the codebase is never broken in the meantime.
- **Transcripts as executable bug reports**, alongside typechecked docs ([metaprogramming](metaprogramming.md#5-docs-as-structured-syntax)). Together they make a reasonable model for `LAWS`/verdict reports.
- **MCP tools tiered by effect** (read, reversible edit, run, external). The same ladder fits our store's agent API and our gates.

## What we leave

- **Hash-only identity for terms.** Unison itself had to add `ServiceName`, string-named tables (`OrderedTable.named db "users-v2"`), and GUIDs for `unique` types to get stable identity. Alchemy's Logical IDs, Domain aggregates and state need a stable `@id` beside the hash ([§13.1](../../design.md#131-identity)).
- **The UCM-only editing loop.** Comments are discarded, source is re-printed, edits go through scratch files, and git and GitHub are bypassed. This supports [option C](../../design.md#open-question-18-where-code-lives): the store is the source of truth and checkouts project editable files.

## Questions for us

1. Unison's update propagation re-points dependents only when types are compatible. Should ours also re-check proofs, and stop at the frontier when only a `sig_hash` changed ([§9.3](../../design.md#93-caching-and-early-cutoff))?
2. Gates over structural diffs ([§13.3](../../design.md#133-gates)): Unison's per-definition merge and `diff.update` preview are the data we would gate on. What does a gate over a definition-level diff look like in a UCM-style tool?

## Sources

- Docs (`https://www.unison-lang.org/docs/…`): quickstart, install-instructions, tour, tour/_scratch-files, projects; usage-topics/{workflow-how-tos/update-code, resetting-codebase-state, testing, general-faqs, editor-setup, mcp-setup}; tooling/{transcripts, projects-codebase-organization, project-workflows (+ subpages), project-f-a-qs, projects-library-migration, unison-share, ucm-desktop, ucm-env-vars, merge-tool-support, author-license}; ucm-commands (full reference) and its subpages
- unisonweb/unison trunk: `docs/mcp/learn/*`; release notes 1.0.0–2.0.2
- Full list: [overview](assessment.md#sources)
