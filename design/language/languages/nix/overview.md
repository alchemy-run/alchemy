# Nix

> A lazy, pure, dynamically typed language whose programs do not run: they evaluate to **derivations**, build steps written down as data, which a content-addressed store then builds, caches, ships and garbage-collects. NixOS adds a module system on top, so a whole machine is the fixed point of many small typed configuration fragments.

Made by Eelco Dolstra (thesis 2006), now the NixOS Foundation's Nix team · project started 2003; Nix 2.36.1 (2026-12-13), NixOS 26.11 "Zokor" (2026-12-03) · evaluator runs on Linux, macOS, FreeBSD; builds anywhere a matching builder exists · mature and very widely deployed; flakes and the `nix` command are still officially experimental upstream; forks Lix and Determinate Nix, Rust rewrite Snix.

Snippets are labelled **(real)** (copied or lightly abridged from the source named) or **(sketch)** (written for this page from documented forms, not run). Nix was not installed or run.

## The pitch in one program

A flake (a directory with `flake.nix`: pinned inputs and an `outputs` function) that defines a package, a NixOS module that runs it as a service, and a machine that enables it. **(sketch, from the flake format in the Nix manual and the NixOS module chapter)**

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";  # locked by hash in flake.lock

  outputs = { self, nixpkgs }:
    let pkgs = nixpkgs.legacyPackages.x86_64-linux; in {

      # A package: a derivation. Interpolating cowsay and coreutils into the script
      # records both as build inputs; nobody lists dependencies by hand.
      packages.x86_64-linux.greeter = pkgs.writeShellScriptBin "greet" ''
        ${pkgs.cowsay}/bin/cowsay "hello from $(${pkgs.coreutils}/bin/hostname)"
      '';

      # A module: declares an option, and defines options other modules declared.
      nixosModules.greeter = { config, lib, ... }: {
        options.services.greeter.enable = lib.mkEnableOption "the greeter";
        config = lib.mkIf config.services.greeter.enable {
          systemd.services.greeter = {
            wantedBy = [ "multi-user.target" ];
            serviceConfig.ExecStart = "${self.packages.x86_64-linux.greeter}/bin/greet";
          };
          networking.firewall.allowedTCPPorts = [ 8080 ];   # merged with every other module's list
        };
      };

      # A machine: the fixed point of every NixOS module plus these.
      nixosConfigurations.box = nixpkgs.lib.nixosSystem {
        modules = [
          self.nixosModules.greeter
          { services.greeter.enable = true; nixpkgs.hostPlatform = "x86_64-linux"; }
          ./hardware-configuration.nix
        ];
      };
    };
}
```

`nixos-rebuild switch --flake .#box` evaluates all of this purely, builds every derivation it reaches in a sandbox (or downloads it from a binary cache, because each output's path is known from its recipe before building), produces one store path for the whole operating system, and atomically switches a symlink to it. The previous system is still on disk, so rollback is choosing the old boot entry. The module never imported systemd's or the firewall's module and they never imported it: all of them read the same final `config`. Getting that combination (exact dependency tracking, binary caching, whole-system atomic upgrades, open composition) elsewhere takes a package manager, a configuration-management tool and an image builder.

## What makes it different

### Evaluation produces a plan, not effects

A derivation is a set handed to the `derivation` builtin; evaluating it writes a `.drv` file, building it runs the builder later.

```nix
derivation {                                   # (real, Nix manual "Import From Derivation")
  name = "hello";
  builder = "/bin/sh";
  args = [ "-c" "echo -n hello > $out" ];
  system = builtins.currentSystem;
}
# evaluate → /nix/store/348q…-hello.drv   realise → /nix/store/<hash>-hello
```

The language computes data; the store acts on it. Evaluation, build and activation are three separate stages ([effects](effects.md#4-three-stages-evaluation-build-activation)).

### Strings carry their dependencies

Every string has a hidden **context**: the set of store paths it mentions. Interpolation unions contexts, and `derivation` turns them into inputs.

```nix
pkgs.writeShellScript "hello" ''              # (sketch, from type-system.md)
  ${pkgs.coreutils}/bin/echo "hello from ${pkgs.bash}"
''
# context = { bash.drv^out, coreutils.drv^out }: both are built first and become inputs
builtins.getContext "${pkgs.hello}"           # inspect it (real builtin)
```

The runtime saw every reference; forgetting a dependency is not possible through interpolation, only through `builtins.unsafeDiscardStringContext` ([type-system](type-system.md#strings-carry-dependencies-string-context)).

### Outputs are named by the hash of their recipe

A store path is `/nix/store/<hash>-<name>`; the hash covers the builder, arguments, environment and (recursively) every input. Different flags, different path; same recipe, same path on every machine.

```
/nix/store/q06x3jll2yfzckz2bzqak089p43ixkkq-firefox-33.1      (real, manual "Store Path")
|--------| |------------------------------| |----------|
store dir             digest                    name
```

Because the path is known before building, a client asks a cache "do you have `q06x…`?" and usually never builds. Only fixed-output derivations (fetchers, which must state the hash of what they download) may use the network ([store](store.md#3-input-addressed-vs-content-addressed)).

### Configuration is a fixed point of typed partial definitions

A NixOS module declares options (typed slots) and defines values for options anyone declared. `evalModules` merges all definitions by each option's type and passes the result back in as `config`.

```nix
{ lib, ... }: {                                # (sketch, two modules' worth)
  options.services.web.ports = lib.mkOption { type = lib.types.listOf lib.types.port; default = [ ]; };
  config.services.web.ports = [ 80 ];          # another module adds [ 443 ]: merged result [ 80 443 ]
  config.networking.hostName = lib.mkDefault "web";   # priority 1000: any plain definition (100) wins
}
```

The type decides the merge (`listOf` concatenates, `attrsOf` recurses, `bool` must agree), and a conflict names both files ([modules](modules.md#3-option-types-are-runtime-merge-rules)):

```
The option `networking.hostName' has conflicting definition values:     (real template, lib/options.nix)
Use `lib.mkForce value` or `lib.mkDefault value` to change the priority on any of these definitions.
```

### Laziness makes self-reference cheap, and dangerous

Nothing is evaluated until needed, so a set can refer to its own final value. All of Nixpkgs is one lazy set; you pay only for the packages you touch.

```nix
rec { x = y; y = 123; }.x      # 123                                    (real)
rec { x = y; y = x; }.x        # error: infinite recursion encountered  (real)

{ config = if config.services.httpd.enable then { /* … */ } else { }; }   # (real) infinite recursion
{ config = lib.mkIf config.services.httpd.enable { /* … */ }; }         # (real) fine
```

The second pair is the module system's famous trap: which keys a module defines must be computable before any values ([modules](modules.md#not-lazy-enough-mkif)).

### Overlays: late binding without objects

An **overlay** is `final: prev: { … }`: `prev` is the package set so far, `final` the set after every overlay. Replacing one package replaces it for everything that depends on it.

```nix
final: prev: {                                 # (real, Nixpkgs manual "Overlays")
  boost = prev.boost.override { python = final.python3; };
  rr = prev.callPackage ./pkgs/rr { stdenv = final.stdenv_32bit; };
}
```

`callPackage` reads a package function's parameter names (`{ stdenv, openssl, zlib }:`) with `builtins.functionArgs` and fills them from the set: dependency injection by name, untyped ([metaprogramming](metaprogramming.md#3-late-binding-fix-overlays-overrides)).

### Upgrades are atomic and rollbacks are free

Nothing in the store changes once written. A profile is a symlink to a generation; switching is one `rename`.

```console
$ ls -l /nix/var/nix/profiles/                            # (real, manual "Profiles", abridged)
default-42-link -> /nix/store/0c1p5z4kda11...-user-env
default-43-link -> /nix/store/3aw2pdyx2jfc...-user-env
default -> default-43-link
$ nix-env --rollback
```

Old generations are garbage-collection roots; `nix-collect-garbage` deletes whatever no root reaches ([store](store.md#7-garbage-collection-profiles-rollback)).

### Pinned, pure evaluation

Flakes evaluate in pure mode: no `$NIX_PATH`, no clock, no environment, and every fetch needs a revision or hash.

```nix
inputs.nixpkgs.follows = "dwarffs/nixpkgs";   # (real, flake.md) reuse another input's pin
builtins.fetchTarball { url = "https://…/nixpkgs.tar.gz"; sha256 = "…"; }   # (sketch) hash required in pure mode
```

`flake.lock` records each input's `rev` and `narHash`, and the evaluation cache is keyed by the locked flake ([effects](effects.md#2-the-few-impurities)).

### Guix does the same with quoted Scheme

GNU Guix has the same store model; its build scripts are **G-expressions**, quoted Scheme whose splices track dependencies like Nix's string context, but over code instead of text.

```scheme
(gexp->derivation "the-thing"                 ; (real, Guix manual "G-Expressions")
  #~(begin (mkdir #$output)
           (symlink (string-append #$coreutils "/bin/ls") "list-files")))
```

`#~` quotes build-stage code, `#$` splices a host value (a package becomes its path and an input), `#+` splices the native build when cross-compiling ([metaprogramming](metaprogramming.md#guix-g-expressions-quoted-build-code)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Builds that depend only on declared inputs | Sandboxed builders see only their input closure | Packaging work for anything that assumes `/usr` or network |
| Most builds never run locally | Paths are hashes of recipes, so caches can be queried before building | Trust in the cache's signing keys |
| Whole-system atomic upgrade and rollback | Immutable store, profiles as symlinks | Disk space for old generations |
| Many modules composing into one machine | Typed options with merge rules and priorities, a lazy fixed point | Runtime-only type errors; `mkIf` traps; slow evaluation |
| Exact runtime closures | Interpolation records inputs; reference scanning finds runtime deps | Conservative scanning can miss hidden paths |
| Reproducible planning | Pure evaluation, hash-pinned inputs | Lock maintenance; flakes still "experimental" upstream |

## Where it falls short

- No static types: errors surface deep inside lazy evaluation, sometimes far from the cause ([type-system](type-system.md#9-typing-efforts)).
- Later-stage code is strings: Nix, Bash and systemd escaping meet in one literal, unchecked ([metaprogramming](metaprogramming.md#5-macros-quoting-staging)).
- No model for mutable state, secrets or external resources with identity; activation scripts and conventions fill the gap ([store](store.md#9-what-the-store-cannot-express)).
- Evaluating NixOS or Nixpkgs is memory- and time-heavy; releases keep shipping 5–20% fixes ([runtime](runtime.md#performance-evidence)).
- Flakes became the de facto entry point while staying experimental, and implementations now diverge on them ([tooling](tooling.md#3-flakes)).
- There is no language specification; Nix, Lix and Snix negotiate behaviour through tests ([type-system](type-system.md#implementation-behaviour-is-the-specification)).
- Bit-for-bit reproducibility is measured (69–93% across Nixpkgs history), not guaranteed ([store](store.md#reproducibility-evidence)).

## Try reading this

A Nixpkgs-style package and a NixOS module for it, with a VM test, as they would sit in a flake. **(sketch, following the stdenv chapter, the module chapter and the NixOS test chapter)**

```nix
# pkgs/hello-server/package.nix — dependencies are the parameter list
{ lib, stdenv, fetchurl, openssl, pkg-config }:

stdenv.mkDerivation (finalAttrs: {
  pname = "hello-server";
  version = "1.4.0";
  src = fetchurl {
    url = "https://example.org/hello-server-${finalAttrs.version}.tar.gz";
    hash = "sha256-tWxU/LANbQE32my+9AXyt3nCT7NBVfJ45CX757EMT3Q=";
  };
  nativeBuildInputs = [ pkg-config ];      # runs on the build machine
  buildInputs = [ openssl ];               # links into the output
  installPhase = ''
    runHook preInstall
    install -Dm755 hello-server $out/bin/hello-server
    runHook postInstall
  '';
  meta = { description = "Says hello over HTTP"; license = lib.licenses.mit; };
})

# modules/hello-server.nix
{ config, lib, pkgs, ... }:
let
  cfg = config.services.hello-server;
  inherit (lib) mkEnableOption mkOption mkIf types;
in {
  options.services.hello-server = {
    enable = mkEnableOption "hello-server";
    port = mkOption { type = types.port; default = 8080; description = "Port to listen on."; };
    package = lib.mkPackageOption pkgs "hello-server" { };
  };
  config = mkIf cfg.enable {
    assertions = [ { assertion = cfg.port != 22; message = "hello-server must not use the SSH port"; } ];
    systemd.services.hello-server = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        ExecStart = "${lib.getExe cfg.package} --port ${toString cfg.port}";
        DynamicUser = true;
      };
    };
    networking.firewall.allowedTCPPorts = [ cfg.port ];
  };
}

# tests/hello-server.nix — a derivation that boots two VMs
{
  name = "hello-server";
  nodes.server = { imports = [ ../modules/hello-server.nix ]; services.hello-server.enable = true; };
  nodes.client = { };
  testScript = ''
    server.wait_for_unit("hello-server.service")
    client.succeed("curl --fail http://server:8080/")
  '';
}
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the language, plus derivation attributes, flakes, module syntax and Guix gexps |
| [assessment](assessment.md) | Status as of 2026-12, what to take and leave, open questions, sources |
| [store](store.md) | Store objects, input vs content addressing, the hash scheme, sandboxing, reference scanning, caches and trust, GC, what the store cannot express |
| [modules](modules.md) | Options, types as merge rules, submodules, priorities, the fixed point and `mkIf`, errors, Nickel as a typed comparison |
| [type-system](type-system.md) | The ten kinds of value, string context, paths, attribute sets, conventions instead of types, soundness holes |
| [metaprogramming](metaprogramming.md) | `fix` and overlays, `callPackage`, overrides, import from derivation, dynamic derivations, Guix gexps |
| [effects](effects.md) | Purity and pure mode, errors and `tryEval`, the three stages, import from derivation, concurrency |
| [runtime](runtime.md) | C++ Nix, Lix and Snix evaluators, 16-byte values, call-by-need, cross-compilation, caching, performance numbers |
| [memory](memory.md) | The evaluator's Boehm heap and the store as a heap, with six worked tasks |
| [verification](verification.md) | Hashes and signatures, reproducibility checks, NixOS VM tests, formal semantics |
| [tooling](tooling.md) | Two CLIs, flakes and their status, Nixpkgs and Hydra, REPL, debugger, profiler, formatter, AI policy |
