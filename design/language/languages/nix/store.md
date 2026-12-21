# Nix: the store

The Nix store is the part of Nix that has outlived every argument about the language. It is a directory (`/nix/store`) of immutable **store objects** (a file, directory or symlink tree plus a set of references to other store objects), each named by a hash. A **derivation** is a build step written down as data: an executable, its arguments, its environment and its inputs. Building a derivation runs it in a sandbox and registers its outputs. References between outputs are not declared but **found by scanning** the output bytes for the hashes of the inputs, which is conservative garbage collection applied to files. Profiles are symlinks to closures, so upgrades and rollbacks are one atomic `rename`. Garbage collection deletes what no root reaches. This page explains each mechanism with the manual's own definitions and then states, as plainly as the sources do, what the model cannot express: mutable state, secrets, and external resources with identity. That last part is where Nix meets Alchemy.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run). Nothing was installed or run.

## 1. One derivation, end to end

A derivation in the language is an attribute set passed to the built-in `derivation`. **(real, Nix manual, "Import From Derivation")**

```nix
derivation {
  name = "hello";
  builder = "/bin/sh";
  args = [ "-c" "echo -n hello > $out" ];
  system = builtins.currentSystem;
}
```

Evaluating it *instantiates* (writes) a store derivation file; *realising* it runs the builder and produces the output. The manual's sequence diagram shows the two separate steps:

```
evaluate  ──instantiate──▶  /nix/store/348q…-hello.drv   (a store object, text)
                                   │ realise (build in sandbox)
                                   ▼
                            /nix/store/<hash>-hello      (the output, contents "hello")
```

The store holds three kinds of thing. **(real, `store/index.md`)**

| Part | Definition |
| --- | --- |
| Store objects | "the immutable file system data", a map from store paths to store objects |
| Derivations | "instructions for building store objects", also a map from store paths (ending `.drv`) |
| Build trace | "a record of which derivations have been built and what they produced" (experimental, part of `ca-derivations`) |

## 2. Store objects, store paths, references

A store object is a **file system object** (regular file with an executable bit, directory, or symlink; no timestamps, owners or permissions) plus a set of **references**, which are store paths. **(real, `store/store-object.md`)**

> References other than a self-reference must not form a cycle. The graph of references excluding self-references thus forms a directed acyclic graph.

A store path is the store directory, a 20-byte digest in Nix32 (Nix's base-32 variant, 32 characters), and a readable name. **(real, `store/store-path.md`)**

```
  /nix/store/q06x3jll2yfzckz2bzqak089p43ixkkq-firefox-33.1
  |--------| |------------------------------| |----------|
store directory            digest                 name
```

Two invariants carry the whole design:

| Invariant | Statement (real, manual) |
| --- | --- |
| Immutability | "Once created, they do not change nor can any store object they reference be changed." |
| Closure property | "A store can only contain a store object if it also contains all the store objects it refers to." |

A **closure** is a store object plus everything it transitively references. Copying a closure to another machine with the same store directory is a complete deployment of that program; nothing else needs to exist there. Relocation to a different store directory is not possible without a rebuild, because paths are baked into binaries: "It is in general not enough to replace the store directory string in file contents, as this may render executables unusable by invalidating their internal offsets or checksums."

## 3. Input-addressed vs content-addressed

The digest is computed in one of two ways. **Input addressing** names an output by the recipe that made it; **content addressing** names it by its bytes.

| | Input-addressed | Content-addressed (fixed) | Content-addressed (floating) |
| --- | --- | --- | --- |
| Path known before build | Yes, from the derivation hash | Yes, the expected hash is in the derivation | No |
| Builder may be impure (network) | No | Yes: this is the point | No (yes with `impure-derivations`) |
| Status in Nix 2.36 | Stable, the default | Stable ("fixed-output derivations") | Experimental (`ca-derivations`) |

Fixed-output derivations are the **controlled impurity**: a fetcher gets the network because whatever it does, only bytes matching a hash written in advance can flow downstream. **(real, `derivation/outputs/content-address.md`)**

> In abstract terms, the answer is carefully controlled impurity. Unlike a regular derivation, the builder executable of a derivation that produced fixed outputs has access to the network. [...] it cannot influence downstream builds in unanticipated ways because all information it passed downstream flows through the outputs whose content-addresses are fixed.

The same page gives the reason fetchers must not be input-addressed: changing a mirror URL of glibc's source would rename every package on Linux. "Masking" in the input-address computation replaces a fixed-output input by its content hash, so a URL change upstream rebuilds nothing.

### The hash scheme

The digest is SHA-256 of a **fingerprint** string, compressed to 160 bits and printed in Nix32. **(real, `protocols/store-path.md`)**

```ebnf
store-path  = store-dir "/" digest "-" name
fingerprint = type ":sha256:" inner-digest ":" store ":" name
type        = "text" { ":" store-path }                 (* drv files *)
            | "source" { ":" store-path } [ ":self" ]   (* NAR + SHA-256, e.g. copied sources *)
            | "output:" id                              (* derivation outputs, other CA methods *)
```

For an input-addressed output, the inner fingerprint is the ATerm text of the "fully masked derivation": its own output paths blanked, and each input derivation replaced by its (recursively computed) hash. The algorithm is mutually recursive and memoised. **(real, abridged, `derivation/outputs/input-address.md`)**

```
function hashInputMaskedDerivation(drv) -> Hash:
    drv′ ← drv with {
        inputDrvOutputs = ⋃( case hashOutputsOrInputMaskedDerivation(readDrv(drvPath)) of
                                drvHash      → (drvHash.toBase16(), output)
                                outputHashes → (outputHashes[output].toBase16(), "out")
                           | (drvPath, output) ∈ drv.inputDrvOutputs ) }
    return hashSHA256(printDrv(drv′))
```

The manual now describes masking as a quotient (an equivalence relation that says which differences between derivations do not matter), with inference rules. A reader who knows quotient types from Lean will recognise the move: two derivations that differ only in *how* a fixed input was produced are the same derivation.

### Self-references

A content address cannot contain itself (that would be a hash fixed point, "computationally infeasible"), so self-references are replaced with a sentinel before hashing and rewritten afterwards. Nix 2.35 fixed a bug in exactly this: "Fix hash collision between store paths with self-references and their zeroed-out equivalents" ([#15837](https://github.com/NixOS/nix/issues/15837)). The fix is evidence that the hashing details are subtle enough to have been wrong for years.

## 4. Derivations and deriving paths

A store derivation has a name, inputs, an outputs specification, a system type, and the three fields of an `execve`: builder, arguments, environment. **(real, `store/derivation/index.md`)**

```typescript
type OutputName = String;
type ConstantPath = { path: StorePath };
type OutputPath   = { drvPath: StorePath; output: OutputName };
type DerivingPath = ConstantPath | OutputPath;
```

A **deriving path** names something that may not exist yet: either a store path or "output `out` of that `.drv`". It is written `/nix/store/…-firefox-98.0.2.drv^out`. This is the store's own way to write a reference to a value from a later stage.

Inputs are not inferred from the environment strings; the evaluator must list them: "Nix requires that all inputs be explicitly collected in the inputs field. It is instead the responsibility of the creator of a derivation (e.g. the evaluator) to ensure that every store object referenced in another field [...] is included." The language does this through [string context](type-system.md#strings-carry-dependencies-string-context).

### Dynamic derivations (higher-order)

With the experimental `dynamic-derivations` feature, a derivation's output may itself be a `.drv`, and a deriving path may nest. **(real, `store/derivation/index.md`)**

```diff
 type OutputPath = {
-  drvPath: StorePath;
+  drvPath: DerivingPath;
   output: OutputName;
 };
```

```
/nix/store/lxrn…-firefox-98.0.2.drv^foo.drv^bar.drv^out
```

The manual says so directly: "In the parlance of 'Build Systems à la carte', we are generalizing the Nix store layer to be a 'Monadic' instead of 'Applicative' build system." The price is stated too: for dynamic graphs, resolution "is not guaranteed to terminate". RFC 92 motivates it with a quote from the thesis about the "one gigantic build graph" being "the most desirable solution because of its conceptual simplicity" but too large to hold. Nix 2.36 added `builder-rpc-v0`, a protocol for builders to add store objects one at a time while running, under this feature.

## 5. Building: sandbox, scanning, determinism

The build page states its design goal first. **(real, `store/building.md`)**

> The chief design consideration for the building process is *determinism*. [...] We want builds that succeed once to continue succeeding, to encourage fearless modification of old build recipes.

What a sandboxed builder sees:

| Resource | Value |
| --- | --- |
| File system | The closure of the inputs in the store directory, a fresh empty working directory (`/build`), basic devices, `/proc` on Linux |
| Environment | Cleared, then the derivation's attributes; `PATH=/path-not-set`, `HOME=/homeless-shelter` |
| Network | Loopback only; fixed-output derivations additionally get DNS and TLS certificates |
| Users | Minimal identity; outputs written as an unprivileged build user |

### References are found, not declared

After the build, Nix canonicalises permissions and timestamps, then **scans each output for the digests of its inputs**. Every input whose 32-character digest appears anywhere in the output bytes becomes a reference. **(real, `store/building.md`)**

> Nix scans each output path for references to input store objects by looking for the digest of each input. [...] Since these are potential runtime dependencies, Nix will register them as references of the output store object they occur in.

The thesis derives this from memory management. A path is a pointer, the file system is memory, a missing dependency is a dangling pointer, and Unix deployment is "assembler" with no pointer discipline. Hash-prefixed store paths impose just enough discipline for a **conservative** scan (one that treats anything that looks like a pointer as a pointer). **(real, thesis §3.4, Figure 3.1, abridged)**

```
Programming Language Domain          Deployment Domain
memory                        ⇔      disk
objects (values)              ⇔      components
addresses                     ⇔      path names
pointer dereference           ⇔      I/O
pointer arithmetic            ⇔      string operations
dangling pointer              ⇔      reference to absent component
object graph                  ⇔      dependency graph
languages with enough pointer discipline
to support conservative GC (C, C++)  ⇔  Nix
languages with full pointer discipline
(Java, Haskell)               ⇔      an as-yet unknown deployment style
```

The failure mode is the same as in C: **pointer hiding**. A hash split across a compressed file or written in UTF-16 is not found, and the closure is incomplete. The thesis reports that Nixpkgs "have not yielded a single example of a hidden pointer" at that time. The escape hatch today is `unsafeDiscardReferences`, which registers an output as having none.

The scan gives Nix one of its best properties for free: a build-time dependency that does not appear in the output (a compiler, a static library) is not part of the runtime closure, and `allowedReferences = []` lets a derivation assert that.

### Reproducibility evidence

Determinism is a goal; bit-for-bit reproducibility is measured, not enforced.

| Measurement | Result | Source |
| --- | --- | --- |
| Two builds of 485 derivations on two machines (2010) | 3.4% of regular files differed, almost all timestamps; "only 42 (or 0.03%) had different file sizes" | NixOS JFP paper §6.2 |
| 709,816 rebuilds of 17 Nixpkgs snapshots, 2017–2023 | Bitwise reproducibility "between 69 and 91% with an upward trend", rebuildability "over 99%"; build dates cause about 15% of failures | Malka, Zacchiroli, Zimmermann, MSR 2025 |
| Journal extension, 29 snapshots 2015–2024 | Peak 93% bitwise in 2024 | Same authors (secondary report via search; not read) |
| Minimal ISO runtime closure, eval #28, 2026-09-24 | 781 paths: 776 / 1 / 4 (the page does not label the columns; read as reproducible / unreproducible / not checked) | reproducibility.nixos.social |

So "Nix builds are reproducible" is true of the store paths' *names* (input addressing) and mostly, not always, true of their *bytes*.

## 6. Substitution, binary caches, signatures

A **substitute** is a prebuilt store object fetched instead of built. Because the input-addressed path is known before building, a client can ask a cache "do you have `q06x…`?" and skip the build. A binary cache is a directory of `<hash>.narinfo` files and compressed NARs (Nix ARchive: a canonical, deterministic serialisation of a file system object). **(real, `protocols/binary-cache/narinfo.md`, example)**

```
StorePath: /nix/store/n5wkd9frr45pa74if5gpz9j7mifg27fh-foo
URL: nar/1w1fff338fvdw53sqgamddn1b2xgds473pv6y13gizdbqjv4i5p3.nar.xz?sha256=1w1f…
Compression: xz
NarHash: sha256:09ymwqf5i9q7d4dm7x4pjjcqqj0qrcp5lnznbh42gfsci5hcbqqm
NarSize: 34878
References: g1w7hy3qg1w7hy3qg1w7hy3qg1w7hy3q-bar n5wkd9frr45pa74if5gpz9j7mifg27fh-foo
Deriver: g1w7hy3qg1w7hy3qg1w7hy3qg1w7hy3q-bar.drv
Sig: asdf:AAAA…==
CA: fixed:r:sha256:1lr187v6dck1rjh2j6svpikcfz53wyl3qrlcbb405zlh13x0khhh
```

### Trust is a policy, not a proof

For input-addressed paths, the path says what was *supposed* to be built; only a signature from a trusted key says it *was*. The manual's build-trace page is candid. **(real, `store/build-trace.md`)**

> In general, there is no way to audit a build trace entry except for by performing the build again from scratch. And even in that case, a different result doesn't mean the original entry was a "lie", because the derivation being built may be non-deterministic. As such, the decision of whether to trust a counterparty's build trace is a fundamentally subject policy choice.

Content addressing changes the trust model for the bytes (anyone can check that the bytes match the name), but not for the claim "this derivation produced these bytes". RFC 62 describes the resulting hazard, the "two-glibc issue": with non-deterministic builds, a client can end up with two different glibc outputs for the same derivation in one closure, and the fix is to make realisations carry their dependencies and refuse incompatible ones. **(real, RFC 62)**

```python
class Realisation:
    id : DrvOutput
    outputPath : StorePath
    dependencies : Map[DrvOutput, StorePath]
```

Nix 2.35 changed this again ("Realisations keyed by store path instead of hash modulo", "Removed support for 'deep' realisations"). CA derivations have been experimental since RFC 62 was written in 2019.

## 7. Garbage collection, profiles, rollback

GC is reachability from roots, like a tracing collector. Roots are symlinks under `/nix/var/nix/gcroots` (and, indirectly, every `result` link a build leaves, every profile generation, and on Linux the files open in running processes). **(real, thesis §5.6)**

> There is a pointer graph defined by the references relation, and there is a set of roots. The closure of the set of roots under the references relation is the set of live store objects [...] All store objects that are not live are dead—these can be deleted safely.

The thesis names the one way this differs from a heap: **resurrection**. A dead path can become live during collection, because "pointers (paths) are computed deterministically, so they can be recreated", for example by a concurrent `nix-env -i hello`. A heap object with no pointers can never be pointed to again. Nix handles it with locks; deletion order must also preserve the closure property if the collector is interrupted.

A **profile** is a symlink to a **generation**, which is a symlink to a store path (a "user environment" or a whole NixOS system). Switching is one symlink replacement, which is atomic on Unix. **(real, Nix manual, "Profiles")**

```console
$ ls -l /nix/var/nix/profiles/
lrwxrwxrwx  1 eelco ... default-42-link -> /nix/store/0c1p5z4kda11...-user-env
lrwxrwxrwx  1 eelco ... default-43-link -> /nix/store/3aw2pdyx2jfc...-user-env
lrwxrwxrwx  1 eelco ... default -> default-43-link
$ nix-env --rollback
```

Old generations are GC roots, so rolling back is always possible until you delete them; deleting old generations is what lets GC reclaim space. NixOS adds bootloader entries per generation, so a broken kernel is fixed by picking an older entry at boot.

| Concept | Heap analogue |
| --- | --- |
| Store object | Immutable heap object |
| Store path | Pointer (unforgeable only by convention and hash length) |
| Reference scan | Conservative stack/heap scan |
| GC root (`gcroots/`, profiles, `result`) | Root set (globals, stack) |
| Closure | Reachable subgraph |
| Generation switch | Atomic pointer swap |
| `nix-store --optimise` | Hash-consing of identical files via hard links |

## 8. The daemon and multi-user trust

On a multi-user machine, the store is owned by a daemon running as root; clients send it derivations and paths. Builds run as dedicated build users. "Trusted users" may add unsigned paths and set substituters; untrusted users get the closure property and sandbox but cannot inject arbitrary bytes under a name. 2026 brought several fixes on this boundary: Lix 2.96 disclosed three security issues including "a store path being altered too early via an unprivileged repair request" (secondary report), and Determinate Nix 3.23.2 patched "a local privilege escalation via the Nix daemon". The daemon is a large trusted base, unlike a small kernel.

## 9. What the store cannot express

Everything above is about immutable files. Three things real systems need are outside it.

### Mutable state

The NixOS paper says it in one sentence. **(real, NixOS JFP §6.2 and §8)**

> NixOS does not have any mechanism to deal directly with mutable state, such as the contents of /var. These are managed by the activation script and the system services in a standard, stateful way. Of course, this is to be expected: the running of a system (as opposed to the configuration) is inherently stateful.

> if an upgrade requires a database schema to be updated, then a subsequent rollback requires the schema change to be undone. This is clearly a difficult problem.

Fifteen years later NixOS copes with conventions, not mechanisms: `system.stateVersion` freezes defaults that affect on-disk formats (so a new release does not silently change PostgreSQL's default for an existing machine), and the manual now asks modules to declare a `stateRevision` integer instead of reading `stateVersion` directly. Activation scripts and systemd units create `/var` directories imperatively.

### Secrets

The store is world-readable, and caches copy everything. **(real, `store/secrets.md`)**

> The store is readable to all users on the system. For this reason, it is generally discouraged to allow secrets to make it into the store. [...] Organize your derivations so that secrets are read from the filesystem (with appropriate access controls) at run time.

The community answer (agenix, sops-nix and others on the wiki's comparison page) is to put only *encrypted* secrets or *paths* in the store and decrypt at activation. The language has no secret type; a secret interpolated into a string ends up in a `.drv` file in the store, visible to every user.

### External resources with identity

A store path is named by what it is. A cloud bucket, a DNS zone or a database is named by *who it is*, exists outside the store, can drift, and cannot be rebuilt by re-running a recipe. Nix has no derivation type for "ensure this exists". The tools that cross that line all bring their own state:

| Tool | How it handles external resources | State |
| --- | --- | --- |
| NixOps (classic) | Resource types in Python (EC2, Route 53…) driven by Nix expressions | A state file; now "low-maintenance mode and is not recommended for new projects" |
| NixOps4 | Rust core; resources speak a JSON protocol; `requireState`, `state` options | A JSON state file with a sequence of events; no release as of 2026-11; "Protocol v0 lacks plan and read operations" (third-party provider README) |
| Terranix | NixOS module system that emits Terraform JSON | Terraform's/OpenTofu's state (inferred: the site does not discuss state) |
| Colmena, deploy-rs | Push NixOS closures to existing hosts over SSH and activate | Stateless for Nix; the hosts' generations are the state |

deploy-rs's **magic rollback** shows how far the profile model stretches: after activating, the tool reconnects; if it cannot within `confirmTimeout` (30 s default), the target reverts itself. **(real, deploy-rs README)**

> by connecting to the machine after profile activation to confirm the machine is still available

That works because the previous generation is still on disk. Nothing equivalent exists for a deleted S3 bucket.

### Placement against Alchemy

Alchemy's engine ([AGENTS.md "Reconciler doctrine"](../../../../AGENTS.md)) is exactly the part Nix lacks: `read` observes a live resource, `reconcile` converges it, state stores attributes, and `diff` says when to replace. Nix contributes what Alchemy has no general answer for: immutable, content-named artifacts with closures.

| | Nix store | Alchemy engine |
| --- | --- | --- |
| Unit | Store object (immutable bytes + references) | Resource (identity + props + attributes) |
| Identity | Hash of inputs or content | Logical ID + instance ID; physical name |
| Change | New object; old one stays until GC | Update in place or replace |
| Dependencies | Found by scanning bytes | Outputs passed as inputs; bindings |
| Deletion | GC from roots | Explicit delete, idempotent |
| Drift | Impossible by construction (immutability) | Expected; `read` observes it |
| Rollback | Switch symlink | Re-apply old props (data may not come back) |

An option a new language could take is to make both kinds of thing first-class: an immutable, hash-named artifact type whose dependencies are tracked like Nix's string context, and a resource type whose lifecycle is a reconciler. The open question is how a closure (the runtime code of a Lambda) can be a content-addressed artifact *and* capture a resource identity that is only known after deploy. Nix's answer for the analogous problem inside the store is the deriving path (`drv^out`) and placeholders; Alchemy's is `Output<T>`.

## Sources

Nix source repository, shallow clone of https://github.com/NixOS/nix at `2984107c` (2026-12-20, version string 2.37.0), read under `doc/manual/source/`:

- `store/index.md`, `store/store-object.md`, `store/store-path.md`, `store/file-system-object.md`, `store/store-object/content-address.md`: the data model, invariants, relocation, self-references (read in full)
- `store/derivation/index.md`, `store/derivation/outputs/{index,content-address,input-address}.md`: derivations, deriving paths, dynamic derivations, fixed vs floating, masking algorithm and its quotient rules (read in full)
- `store/building.md`, `store/resolution.md`, `store/build-trace.md`, `store/secrets.md`: sandbox, reference scanning, IPC outputs, resolution rules and termination, trust, secrets (read in full)
- `protocols/store-path.md`, `protocols/binary-cache/narinfo.md`: hash scheme, narinfo format (read in full)
- `package-management/{garbage-collection,garbage-collector-roots,profiles}.md`: GC and profiles (read in full)
- `release-notes/rl-2.30.md` through `rl-2.36.md`: CA derivation changes, self-reference hash fix, daemon changes (headlines read in full, bodies where relevant)
- `src/libutil/experimental-features.cc`: which features are still experimental

Papers:

- Eelco Dolstra, *The Purely Functional Software Deployment Model*, PhD thesis, Utrecht, 2006, https://edolstra.github.io/pubs/phd-thesis.pdf: chapter 3 (deployment as memory management) and §5.6 (garbage collection) read in full; chapters 4–6 in part (see [overview](assessment.md#sources))
- Dolstra, Löh, Pierron, *NixOS: A Purely Functional Linux Distribution*, JFP 2010, https://edolstra.github.io/pubs/nixos-jfp-final.pdf: §6 (purity experiment, mutable state, laziness, types, security) and §8 read in full
- Malka, Zacchiroli, Zimmermann, *Does Functional Package Management Enable Reproducible Builds at Scale? Yes.*, MSR 2025, https://arxiv.org/abs/2501.15919: abstract only
- RFC 62 (content-addressed paths) and RFC 92 (plan dynamism), https://github.com/NixOS/rfcs/tree/master/rfcs: motivation, realisations, two-glibc issue, examples

Web pages, fetched 2026-12-20:

- https://reproducible.nixos.org/ and https://reproducibility.nixos.social/jobsets/1: r13y reports (latest eval numbers)
- https://github.com/nixops4/nixops4, https://nixops.dev/manual/development/schema/state-v0, https://nixops.dev/manual/development/schema/resource-v0 via search summary: NixOps4 state and status
- https://terranix.org/: Terranix
- https://github.com/serokell/deploy-rs: magic rollback
- https://github.com/zhaofengli/colmena: Colmena
- https://lix.systems/blog/2026-10-13-lix-2.96-release/ and https://linuxsecurity.com/features/privilege-escalation-linux-build-services-nix-lix (via search summary): 2026 daemon security issues
- https://determinate.systems/blog/changelog-determinate-nix-3-23-3/: Determinate Nix security fixes

In this repo: [AGENTS.md](../../../../AGENTS.md) (Alchemy's concepts and reconciler doctrine).
