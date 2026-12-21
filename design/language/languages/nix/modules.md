# Nix: the module system

The NixOS module system is a library, written in plain Nix (`lib/modules.nix`, `lib/types.nix` and `lib/options.nix`, about 6,400 lines), that turns a dynamically typed lazy language into a typed, documented, composable configuration language. A **module** declares **options** (typed slots with defaults and documentation) and **defines** values for options that any module declared. `lib.evalModules` merges every definition of every option according to the option's **type**, resolves priorities (`mkDefault`, `mkForce`), and passes the merged result back into every module as `config`: the whole configuration is the **fixed point** of all modules. Types are checked at evaluation time, not before. It is the most successful deployed example of "configuration as a fixed point of many partial definitions", runs NixOS, Home Manager, nix-darwin, NixOS tests and now portable "modular services", and is the closest existing thing to Alchemy's Layers for configuration. This page shows how it works, what its errors look like, what it costs, and what a statically typed version would need (Nickel's contracts and merge are the main comparison).

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. A module

A module is a function from module arguments to `{ imports; options; config; }`. **(real, NixOS manual, "Writing NixOS Modules", abridged)**

```nix
{ config, lib, pkgs, ... }:
let
  inherit (lib) mkIf mkOption types;
  cfg = config.services.locate;
in
{
  options.services.locate = {
    enable = mkOption {
      type = types.bool;
      default = false;
      description = "If enabled, NixOS will periodically update the database of files used by the locate command.";
    };
    interval = mkOption {
      type = types.str;
      default = "02:15";
      example = "hourly";
      description = "Update the locate database at this interval.";
    };
  };

  config = {
    systemd.timers.update-locatedb = mkIf cfg.enable {
      description = "Update timer for locate database";
      wantedBy = [ "timers.target" ];
      timerConfig.OnCalendar = cfg.interval;
    };
  };
}
```

The module reads `config.services.locate` (its own options, after everyone's definitions are merged) and defines `systemd.timers.*` (an option declared by another module). Neither module knows about the other's file. A module that only defines options can drop `options`/`config` and write definitions at top level; that is what a user's `configuration.nix` is.

| Term | Meaning |
| --- | --- |
| Declaration | `options.x = mkOption { type; default; ... }`: exactly one per option path |
| Definition | `config.x = value`: any number, from any module |
| Merge | Combining all definitions of one option using its type's `merge` function |
| `config` | The merged value of every option, passed back to every module |
| `imports` | Other modules to include; resolved before `config` exists |

## 2. Evaluation is a fixed point

`evalModules` collects modules (following `imports`), merges declarations into an option tree, merges definitions per option, and returns `{ options; config; type; extendModules; graph; ... }`. The `config` it passes *into* modules is the `config` it returns. **(real, `lib/modules.nix`, abridged)**

```nix
merged  = mergeModules prefix (reverseList (doCollect { }).modules);
options = merged.matchedOptions;
config  =
  let
    declaredConfig = recurse options;          # each option's merged .value
    freeformConfig = ...;                      # definitions with no option, via freeformType
  in ...;
```

This only works because Nix is lazy: a module may read `config.networking.hostName` while `config` is still being computed, as long as that particular option does not depend on itself. The NixOS paper put it this way. **(real, NixOS JFP §6.3)**

> the input of a module depends on its own output – a circular definition. This feature allows modules to reflect on the full system configuration [...] Thanks to the laziness of the Nix expression language, this kind of circularity is fine as long as there is no circularity between the definitions of individual options.

The same mechanism, one level down, is Nixpkgs itself: `lib.fix` and overlays (see [metaprogramming](metaprogramming.md#overlays-late-binding-through-a-fixed-point)).

### Not lazy enough: `mkIf`

The canonical trap is a conditional on the whole `config` block. **(real, NixOS manual, "Option Definitions")**

```nix
{
  config =
    if config.services.httpd.enable then
      { environment.systemPackages = [ /* ... */ ]; }
    else
      { };
}
```

This fails with `infinite recursion encountered`: to know which options this module defines, the system must evaluate the `if`, which needs `config`, which needs to know which options this module defines. `mkIf` fixes it by "pushing the conditional down" into each definition, so the *shape* (which option paths are defined) is known without evaluating the condition. **(real)**

```nix
{
  config = mkIf config.services.httpd.enable {
    environment.systemPackages = [ /* ... */ ];
  };
}
```

The lesson for a designer: in a fixed-point configuration, the set of keys a module touches must be computable before any values are. The module system enforces that by convention (`mkIf`, `mkMerge`) and an error message, not by a type. modules.nix adds a hint to one common case: **(real, `lib/modules.nix`)**

```
if you get an infinite recursion here, you probably reference `config` in `imports`. If you are trying to achieve a conditional import behavior dependent on `config`, consider importing unconditionally, and using `mkEnableOption` and `mkIf` to control its effect.
```

So `imports` cannot depend on `config`: the module graph is fixed before the values. Arguments that `imports` may use come from `specialArgs`, passed from outside.

## 3. Option types are runtime merge rules

An option type is a value with a `check` predicate, a `merge` function over a list of definitions, a description, and functions for sub-options. Types are built by combinators. **(real, list of exported names in `lib/types.nix`, grouped)**

| Group | Types |
| --- | --- |
| Basic | `bool`, `int`, `ints.between`, `ints.unsigned`, `port`, `float`, `number`, `str`, `nonEmptyStr`, `singleLineStr`, `strMatching`, `path`, `pathInStore`, `package`, `enum`, `anything`, `raw` |
| Joining strings | `lines` (join with `\n`), `commas`, `separatedString sep`, `envVar` |
| Containers | `listOf`, `nonEmptyListOf`, `attrsOf`, `lazyAttrsOf`, `nullOr`, `functionTo` |
| Sums | `either`, `oneOf`, `attrTag` (tagged union), `coercedTo` |
| Modules as types | `submodule`, `submoduleWith`, `deferredModule`, `optionType` |
| Data formats | `json`, `toml`, `serializableValueWith` |
| Refinement | `addCheck t pred` |

The type decides **how definitions combine**, which is the point. `listOf` concatenates every module's list; `attrsOf` merges keys and recurses; `lines` joins strings; `bool` and `str` require all definitions to be equal (or one to win by priority); `submodule` evaluates a nested module system over all definitions. A firewall port list built from ten modules is just ten definitions of a `listOf port` option.

### `submodule`: typed nested records

**(sketch)**, following the manual's freeform example:

```nix
{ lib, ... }:
{
  options.services.web.vhosts = lib.mkOption {
    type = lib.types.attrsOf (lib.types.submodule ({ name, ... }: {
      options = {
        root = lib.mkOption { type = lib.types.path; };
        port = lib.mkOption { type = lib.types.port; default = 80; };
        serverName = lib.mkOption { type = lib.types.str; default = name; };
      };
    }));
  };
}
```

Each attribute of `vhosts` is a small module system of its own; `name` is the attribute name. This is how NixOS models "a map of named things, each with its own schema", the same shape as Alchemy's resources keyed by logical ID.

### Tagged unions arrived late

`either` picks the first type whose shallow `check` accepts the value, so `either (attrsOf int) (submodule ...)` always takes `attrsOf`. The docs say so and point to the newer sum type. **(real, `lib/types.nix`)**

> `either` and `oneOf` eagerly decide the active type based on the passed types' shallow check method. [...] This behavior is a trade-off that keeps the implementation simple and the evaluation order predictable, avoiding unexpected strictness problems such as infinite recursions. When proper type discrimination is needed, consider using a sum type like `attrTag` instead.

`attrTag` is a one-key attribute set whose key is the tag. **(real, `lib/types.nix` doc comment, abridged)**

```nix
type = types.attrsOf (types.attrTag {
  bounce  = mkOption { type = types.submodule { options.errorMessage = mkOption { … }; }; };
  forward = mkOption { type = types.submodule { options.destination = mkOption { … }; }; };
  drop    = mkOption { type = types.submodule {}; };
});
# config.toyRouter.rules.ssh = { drop = {}; };
```

### Freeform modules

A submodule can accept undeclared keys with a `freeformType`, while still typing the keys it declares. This is how `settings = { ... }` options map to arbitrary upstream config files (RFC 42). **(real, NixOS manual, "Freeform modules")**

```nix
options.settings = lib.mkOption {
  type = lib.types.submodule {
    freeformType = with lib.types; attrsOf str;
    options.port = lib.mkOption { type = lib.types.port; default = 8080; };
  };
};
# settings.logLevel = "debug";   # allowed by the freeform type
# settings.port = "443";         # rejected: port is declared as types.port
```

The manual notes the limit: freeform attributes "cannot depend on other attributes of the same set without infinite recursion".

## 4. Priorities and ordering

Each definition carries an **override priority**; lower numbers win, and only definitions at the lowest priority present survive. **(real, NixOS manual)**

| Function | Priority |
| --- | --- |
| `mkOptionDefault` (an option's `default`) | 1500 |
| `mkDefault` | 1000 |
| plain definition | 100 |
| `mkForce` | 50 |
| `mkOverride n` | n |

Order inside a merged list is a separate number: `mkBefore` = `mkOrder 500`, default 1000, `mkAfter` = 1500. "Setting an order does not affect whether the definition is included or not."

```nix
{ services.openssh.enable = mkOverride 10 false; }   # (real) beats every definition above 10
{ hardware.firmware = mkBefore [ myFirmware ]; }      # (real) goes first in the merged list
```

`mkMerge [ a b ]` lets one module return several definition sets, typically mixing `mkIf` blocks. Nickel's merge has the same idea with numbers, `default` and `force` (section 8).

## 5. Assertions and warnings

Cross-option invariants are options too: modules add to `assertions` and `warnings`, and the top-level system build fails if any assertion is false. **(real, NixOS manual)**

```nix
{ config, lib, ... }:
{
  config = lib.mkIf config.services.syslogd.enable {
    assertions = [
      {
        assertion = !config.services.rsyslogd.enable;
        message = "rsyslogd conflicts with syslogd";
      }
    ];
  };
}
```

These are runtime checks over the merged configuration, written as data, collected from every module. They are the module system's stand-in for refinement types and relational invariants.

## 6. Error messages

All checks happen during evaluation, and every message names the option path and the file of each definition. Templates from the source (real; `${…}` is filled at run time):

```
The option `${optText}' does not exist. Definition values:${defText}

Did you mean `services.openssh.enable'?
```

```
A definition for option `${showOption loc}' is not of type `${type.description}'. Definition values:${showDefs allInvalid}
```

```
The option `${showOption loc}' has conflicting definition values:${showDefs [ first def ]}
Use `lib.mkForce value` or `lib.mkDefault value` to change the priority on any of these definitions.
```

```
The option `${showOption loc}' was accessed but has no value defined. Try setting the option.
```

A complete message from the manual's free-floating definitions example. **(real)**

```
error: Cannot merge definitions of `foo'. Definition values:
- In `file.nix': 13
- In `custom place': 42
```

Type descriptions are generated from the combinators, so the message for a submodule list reads like `non-empty (list of (submodule))` (from the module tests' expected-output regexes). The quality is high for what it is: the message says which option, which files, which values, and suggests near-miss names (Levenshtein distance ≤ 2). The weak spot is the generic `infinite recursion encountered` when a module is not lazy enough; Nix 2.36 added "Start of infinite recursion is now visible" to the core evaluator's trace.

## 7. What it costs

The fixed point is recomputed from scratch for each `evalModules` and each `extendModules`. **(real, Nixpkgs manual, "Module System")**

> If you do reference multiple `config` (or `options`) from before and after `extendModules`, evaluation performance is the same as with multiple `evalModules` invocations, because the new modules' ability to override existing configuration fundamentally requires constructing a new `config` and `options` fixpoint.

No measured NixOS-evaluation numbers for the module system alone were found in the sources read. The evaluator improvements that mention "full NixOS configurations" are in [runtime](runtime.md#performance-evidence). The thesis-era observation that large lazy programs are hard to debug still applies: a type error surfaces only when that option is forced, which may be during a build long after evaluation began.

## 8. Toward a statically typed version

The module system gives typed configuration without a static type system: types exist only as runtime values. What would a statically typed language need to express the same thing?

| Module system feature | What a static version needs |
| --- | --- |
| `config` passed into every module | A recursive record type over all declared options, or a row-polymorphic view of it (each module sees "at least these options") |
| Options declared in one module, defined in others | Open, extensible record types assembled from many declarations (one declaration per key, checked globally) |
| Type-directed merge (`listOf` concatenates, `bool` must agree) | A merge operation that is a method of the type: a monoid or semilattice instance per type, and a failure case |
| Priorities | Values annotated with a priority; merge keeps the minimum; a lattice of (priority, value) |
| `mkIf` laziness requirement | Separating shape (which keys) from values, so keys are known before the fixed point is taken |
| Assertions | Refinement types or proof obligations over the merged record, discharged by evaluation or a solver |
| `submodule` | Nested open records; `attrsOf submodule` is a map type with per-element module evaluation |
| `attrTag` | Ordinary sum types |
| Freeform | Records with a typed "rest" (row variable with a constraint) |

### Nickel: contracts plus merge

Nickel, designed by Tweag as a successor configuration language, puts merge into the language and splits checking into **contracts** (runtime assertions with blame) and optional **static types** (gradual typing, with row polymorphism). Records are recursive by default, so overriding one field updates fields that depend on it. **(real, Nickel manual, "Merging records")**

```nickel
let security = {
  firewall.open_proto.http | default = true,
  firewall.open_proto.https | default = true,
  firewall.open_proto.ftp | default = true,
  firewall.open_ports =
    []
    @ (if firewall.open_proto.ftp then [21] else [])
    @ (if firewall.open_proto.http then [80] else [])
    @ (if firewall.open_proto.https then [443] else []),
}
in
security & { firewall.open_proto.ftp = false } # => firewall.open_ports = [80, 443]
```

Merging two different values at the same priority is an error with three locations. **(real, Nickel manual)**

```
> {foo = 1} & {foo = 2}
error: non mergeable terms
  ┌─ <repl-input-5>:1:9
  │
1 │  {foo = 1} & {foo = 2}
  │  -------^-----------^-
  │  │      │           │
  │  │      │           with this expression
  │  │      cannot merge this expression
  │  originally merged here
  │
  = Merge operands have the same merge priority but they can't be combined.
```

Contracts are lazy: a record contract checks the shape immediately and pushes field contracts inside, so the error blames the field, not the record. **(real, Nickel manual, "Blame locations")**

```
> let Schema = { server_port | Number } in { server_port = "8080" } | Schema
error: contract broken by the value of `server_port`
  ┌─ <repl-input-48>:6:19
  │
2 │     server_port | Number
  │                   ------ expected type
  ·
6 │     server_port = "8080"
  │                   ^^^^^^ applied to this expression
```

Nickel's own guidance is that types are for functions and contracts are for data. **(real, "Type vs contract")**

> Most of the time, you should use a **type annotation** for functions. [...] Conversely, you should use **contracts** for data inside configuration code. Types are not adding much for configuration data, while contracts are more flexible and expressive.

Its "Correctness" page states the argument against static types for configuration: "a configuration is a terminating program run once on fixed inputs, so basic type errors will show up right away, even without static typing", and "statically checking that an expression will always evaluate to a valid port number requires very advanced machinery". Nickel 1.18.0 was released 2026-09-19. It has no NixOS-scale deployment; its manual says "Nickel might get a first-class notion of modules one day".

### Comparison

| | NixOS modules | Nickel | CUE (see [cue](../cue/overview.md), may be in progress) |
| --- | --- | --- | --- |
| Where merge lives | Library (`evalModules`) | Language (`&`) | Language (unification) |
| Checking | Runtime option types | Runtime contracts + optional static types | Types are values; unification checks |
| Override | Priorities 50/100/1000/1500 | `default` < numbers < `force` | No override: unification is commutative and idempotent (from general knowledge; not checked for this page) |
| Recursive overriding | Through `config` fixed point | Records recursive by default | — |
| Scale proven | NixOS, Home Manager, nix-darwin | Small | Used in industry configs (not checked here) |

### Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Type-directed merge as a language feature (each type says how two definitions combine) | Many partial definitions compose without glue; the NixOS model, statically checked | Every type needs a merge law; equality-based merge for scalars needs priorities |
| Separate "shape" from "values" in a fixed point | No `mkIf`-style recursion traps; keys known before evaluation | A two-phase evaluation, or a type system that tracks which keys are defined |
| Priorities as part of a definition's type | Overrides become checkable ("this `mkForce` beats nothing") | More concepts than plain records |
| Assertions as refinements over the merged record | Cross-module invariants checked once, proved where possible | Needs a prover or runtime check after the fixed point |
| Contracts with blame for data, types for functions (Nickel) | Precise errors on data without heavy types | Two mechanisms; contracts are runtime only |
| A module as the unit of deploy configuration, like Alchemy Layers | Same composition story for runtime services and infrastructure options | Fixed points over effectful construction are harder than over pure data |

## Sources

Nixpkgs, `master` at `dbdebca8` (2026-12-21 UTC), files fetched raw from https://github.com/NixOS/nixpkgs:

- `lib/modules.nix` (2,693 lines): `evalModules`, the `config` fixed point, `mergeDefinitions`, error templates, the `imports`/`config` recursion hint (relevant parts read; not every line)
- `lib/types.nix` (2,761 lines): the list of types, `either`/`oneOf` caveat, `attrTag` docs, `submodule` (type list and doc comments read; bodies skimmed)
- `lib/options.nix`: `mergeEqualOption` conflict message, `prioritySuggestion`, `showDefs`
- `lib/fixed-points.nix`: `fix`, `extends`
- `lib/tests/modules.sh`: expected error-message regexes
- `doc/module-system/module-system.chapter.md`: `evalModules` parameters and return values, `extendModules` performance note (read in full)
- `nixos/doc/manual/development/{writing-modules.chapter,option-declarations.section,option-def.section,assertions.section,freeform-modules.section,modular-services}.md`: read in full

Nickel, shallow clone of https://github.com/tweag/nickel at `ad5669bf` (2026-12-16; release 1.18.0 on 2026-09-19 per GitHub releases): `doc/manual/{merging,contracts,typing,types-vs-contracts,correctness,modular-configurations}.md` (merging, types-vs-contracts, correctness read in full; contracts and typing read in the sections cited)

Papers: Dolstra, Löh, Pierron, *NixOS: A Purely Functional Linux Distribution*, JFP 2010, §5.1 and §6.3–6.4.
