# Python: type system

The run-time value model, then the static type system that sits beside it: gradual typing, the four checkers, generics, protocols, unions and literals, records, narrowing, overloads, shape typing and where the whole thing is unsound. Back to [overview](overview.md). Type-level computation, runtime type reflection (`annotationlib`, Pydantic, `TypeForm`) and `dataclass_transform` are on [metaprogramming](metaprogramming.md).

Snippets marked **(from the spec)** or **(from the docs)** are copied or trimmed from typing.python.org or docs.python.org; **(sketch)** means written for this page and not run (no Python was executed). Versions: CPython 3.13–3.15 (3.15.3 docs), typing spec "latest" as of December 2026.

---

## 1. Runtime value model

### Objects: identity, type, value

"Every object has an identity, a type and a value." Identity and type never change; value may, depending on the type. In CPython "`id(x)` is the memory address where `x` is stored", and `is` compares identity.

```python
a = 1; b = 1;  a is b     # (sketch) "may or may not" be the same object: implementation-dependent
c = []; d = [];  c is d   # always False: "guaranteed to refer to two different ... lists"
e = f = [];  e is f       # always True
t = ([1], 2); t[0].append(3)   # t is "still considered immutable", but its value changed
```

| Fact | Consequence for us |
| --- | --- |
| Mutability "is determined by its type": numbers, `str`, `tuple` immutable; `list`, `dict` mutable | Immutability is shallow: a tuple of lists is not a value |
| Identity is observable (`is`, `id`), and its result for equal immutables is unspecified (CPython caches small ints from -5 to 1024 per the 3.15 C API docs; [memory](memory.md#2-where-values-live)) | Two equal values can be distinguishable; exactly the problem in [§1.1](../../design.md#11-javascripts-value-model) |
| "Even code is represented by objects" | Functions, classes, modules are values you can inspect ([metaprogramming](metaprogramming.md#4-runtime-code-and-syntax-reflection)) |
| Classes and instances are namespaces "implemented by a dictionary"; method binding happens only for functions found on the *class* | Attribute access is a dictionary lookup plus a C3 MRO search plus descriptors |
| Objects are never explicitly destroyed; CPython refcounts plus a cycle collector ([runtime](runtime.md#memory)) | "Do not depend on immediate finalization" |

### Truthiness and boolean operators

An object is true "unless its class defines either a `__bool__()` method that returns `False` or a `__len__()` method that returns zero". False: `None`, `False`, zero of every numeric type (`0`, `0.0`, `0j`, `Decimal(0)`, `Fraction(0, 1)`), and empty collections. `and`/`or` "always return one of their operands". This is the hook pandas uses to make `if series:` raise ([metaprogramming](metaprogramming.md#operators-that-return-non-booleans)).

### Numbers

| Type | Semantics (from the docs) | Notes |
| --- | --- | --- |
| `int` | "unlimited range, subject to available (virtual) memory only"; shifts and masks act on an infinite two's-complement "illusion" | A bignum; `str(i)`/`int(s)` in base 10 limited to 4300 digits by default (below) |
| `bool` | Subtype of `int`; `True`/`False` behave like 1/0 "in almost all contexts" | `~True` deprecated in 3.12, "will raise an error in Python 3.16" |
| `float` | "machine-level double precision"; "Python does not support single-precision floating-point numbers" | `sys.float_info` describes the platform |
| `complex` | Pair of doubles | |
| `decimal.Decimal` | Arbitrary-precision decimal floating point, context-controlled | stdlib, C `libmpdec` |
| `fractions.Fraction` | Exact rational, always in lowest terms | stdlib, pure Python |
| `math.integer` | New module in 3.15 (PEP 791) | Not read beyond the what's-new headline |

Rules that hold across the built-in numbers:

```python
1 + 2.0          # (sketch) 3.0: "the operand with the 'narrower' type is widened"
(-1) // 2        # -1: floor division, "always rounded towards minus infinity"
1 == 1.0         # True; mixed comparison "as though the exact values ... were being compared"
{1, 1.0}         # {1}: equal numbers collide in sets and dict keys
hash(1) == hash(1.0) == hash(Fraction(1)) == hash(Decimal(1))   # required: equal ⇒ equal hash
```

Numeric hashing is "reduction modulo `P` for a fixed prime `P`" (CPython: `2**61 - 1` on 64-bit), defined on all rationals so `int`, `Fraction` and finite `float`/`Decimal` agree.

**Integer/string conversion limit.** Converting a decimal string to `int` (and back) is not quasilinear in CPython, so since 3.11 there is a global 4300-digit limit (CVE-2020-10735). Powers-of-two bases are unlimited.

```python
int('2' * 5432)                  # (from the docs) ValueError: Exceeds the limit (4300 digits) ...
len(hex(i_squared))              # 7144: hexadecimal is unlimited
sys.set_int_max_str_digits(0)    # disable; also PYTHONINTMAXSTRDIGITS, -X int_max_str_digits
```

The limit also applies to decimal literals in source passed to `eval`/`exec`/`compile`, so a low limit can break imports.

**`Decimal`.** Exact decimal arithmetic under a mutable **context** (precision, rounding, exponent limits, sticky flags, traps). Significance is kept: "`1.30 + 1.20` is `2.50`".

```python
Decimal('0.1') + Decimal('0.1') + Decimal('0.1') - Decimal('0.3')   # (from the docs) Decimal('0.0')
Decimal(0.1)          # Decimal('0.1000000000000000055511151231257827021181583404541015625'): float is exact binary
getcontext()          # Context(prec=28, rounding=ROUND_HALF_EVEN, ..., traps=[Overflow, DivisionByZero, InvalidOperation])
Decimal('7.325').quantize(Decimal('.01'), rounding=ROUND_DOWN)       # Decimal('7.32'): fixed scale
Decimal('3.214').quantize(TWOPLACES, context=Context(traps=[Inexact]))   # raises Inexact: reject excess digits
Decimal('NaN') == Decimal('NaN')   # False; <, <=, >, >= on NaN signal InvalidOperation
```

| Fact | |
| --- | --- |
| Precision is per context, default 28 digits; eight rounding modes; nine signals (`Inexact`, `Rounded`, `FloatOperation`, …) each with a flag and a trap | The scale of a result is not in any type |
| `Decimal + float` raises `TypeError`; comparisons across types are exact; trapping `FloatOperation` makes `Decimal('3.5') < 3.7` raise | Mixing is explicit for arithmetic, implicit for comparison |
| The context is per thread, and coroutine-local (`contextvars`) unless built `--without-decimal-contextvar` | Ambient state that changes results |
| `-0` and `+0` are distinct; `Infinity`, `NaN`, signalling `NaN` exist | |

**`Fraction`.** Always normalized with a positive denominator; built from `"3/7"`, `float` (exact), `Decimal`, or (3.14) anything with `as_integer_ratio()`.

```python
Fraction(16, -10)                        # (from the docs) Fraction(-8, 5)
Fraction(1.1)                            # Fraction(2476979795053773, 2251799813685248)
Fraction(1.1).limit_denominator()        # Fraction(11, 10)
Fraction.from_number('1/2')              # TypeError: 3.14 constructor rejects strings
Fraction(1, 2) + 0.25                    # 0.75, a float (sketch: stated by the fetch summary, not on the page)
```

**The numeric tower** (`numbers`: `Number ⊃ Complex ⊃ Real ⊃ Rational ⊃ Integral`) is a set of ABCs with the `NotImplemented` / `__radd__` protocol for mixed arithmetic. Static checkers mostly ignore it and use the typing spec's promotion rule instead ([§2](#special-types-any-never-type)); that "mostly ignore" is general knowledge, not stated on the page.

```python
def __add__(self, other):                # (from the docs, trimmed) numbers module pattern
    if isinstance(other, MyIntegral): return do_my_adding_stuff(self, other)
    return NotImplemented                 # give other.__radd__ a chance
```

### Text and bytes

"A string (`str`) is a sequence of ... Unicode code points. All the code points in the range `0` to `0x10FFFF` can be represented". There is no character type: `s[0] == s[0:1]`, and `ord`/`chr` convert. `len` counts code points (implied by the sequence definition). Because *all* code points are allowed, a `str` can hold lone surrogates, which our `Text` (scalar values, [§5.3](../../design.md#53-text)) cannot.

```python
'straße'.lower()      # (from the docs) 'straße'
'straße'.casefold()   # 'strasse': Unicode "Default Case Folding"
```

`bytes` is an immutable array of ints `0 <= x < 256`. 3.15 makes UTF-8 the default encoding regardless of locale (PEP 686, [runtime](runtime.md#release-timeline)).

### Collections

| Type | Notes |
| --- | --- |
| `tuple`, `list` | Arbitrary objects; tuple immutable (shallowly) |
| `set`, `frozenset` | "unordered, finite sets of unique, immutable objects"; `frozenset` hashable |
| `dict` | Insertion-ordered since 3.7 (3.6 as a CPython detail); re-inserting a deleted key moves it to the end |
| `frozendict` (3.15, PEP 814) | Not a `dict` subclass; hashable if keys and values are; insertion-ordered but "comparison does not take order into account" |
| `sentinel` (3.15, PEP 661) | `MISSING = sentinel('MISSING')`; usable in annotations (`int \| MISSING`), narrowed by `is` |

---

## 2. Gradual typing and the checkers

### What the spec says it is

The typing spec is "a full description of the Python type system", grown out of PEP 484 and still being filled in. Its non-goals: run-time checking (left to third parties), performance ("left as an exercise for the reader"), and, in bold, "**Python will remain a dynamically typed language**", with "no desire to ever make type hints mandatory, even by convention". It never mentions soundness. MUST/SHOULD/MAY follow RFC 2119, and much of the spec is SHOULD or MAY, which is where checkers diverge.

### Types as sets, `Any` outside the order

| Concept | Definition (spec) |
| --- | --- |
| Fully static type | No gradual form inside; "denotes a set of potential runtime values" (`bool` = `{True, False}`, `object` = everything) |
| Gradual forms | `Any`, `...` in `Callable[..., R]`, `tuple[Any, ...]` |
| Subtype | Subset of values; for gradual types the analogue is **assignable** |
| Materialization | Replace `Any` (or `...`) with a static type; `tuple[int, str]` materializes `tuple[Any, Any]` |
| Consistent | Some static type materializes both; symmetric, reflexive, **not transitive** |
| Assignable (consistent subtyping) | Some materialization of B is a subtype of some materialization of A |
| Nominal vs structural | Classes by inheritance; `Protocol` and `TypedDict` by shape; both are "a subset of those values" |

```python
x: object;  x.foo        # (sketch) error: not every object has foo
y: Any;     y.foo        # fine: some materialization might have it
tuple[int, Any]    # assignable to tuple[int, int];  tuple[int, object] is not
tuple[int, int] ~ tuple[Any, int] ~ tuple[str, int]   # yet tuple[int, int] ≁ tuple[str, int]
```

`T | Any` "is not reducible": an unknown type with lower bound `T`. The **gradual guarantee** (removing annotations never adds errors) is "a useful guideline", not a rule; ty is built around it, pyright breaks it in places.

### Annotations and unannotated code

"Any function without annotations can be treated as having Any annotations on all arguments and the return type", and "Type checkers may choose to entirely ignore ... the bodies of functions with no annotations" (mypy does by default). Strings in annotations must `compile(..., 'eval')` and resolve names "as they would be looked up at runtime in Python 3.14 and higher".

The **type-expression language is a whitelist**. The spec separates **type expressions** from **annotation expressions** (a type expression optionally wrapped in qualifiers like `Final`, `ClassVar`, `Required`, `ReadOnly`, `InitVar`, or `Annotated`). The grammar: names of classes/aliases/TypeVars, subscripted names, `Literal[...]`, `X | Y`, `type[...]`, `Callable`, tuples, `Annotated`, `TypeGuard`, `TypeIs`, `TypeForm`, `Self`, `LiteralString`, `Never`, and strings. Calls, arithmetic and variables are not type expressions, although "the Python language itself makes no such restriction: any expression is allowed" in an annotation. So there is no type-level computation at all: no conditional types, no mapped types, no `keyof` ([metaprogramming](metaprogramming.md#6-derived-structural-types)).

### Special types: `Any`, `Never`, `type[]`

| Form | Rule |
| --- | --- |
| `Any` | Assignable both ways with everything; unannotated parameters and bare generics (`Mapping`, `tuple`, `Callable`) default to it |
| `None` | Means `type(None)` |
| `Never` / `NoReturn` | Bottom type, "the empty set of Python objects"; interchangeable |
| `type[C]` | Subclasses of `C`; covariant; `type[A \| B]` = `type[A] \| type[B]`; calling it uses `C`'s constructor, which the spec says "could be unsafe" |
| `float`, `complex` | Not subtypes of each other, but a parameter `float` accepts `int` and `complex` accepts `float` and `int` (numeric promotion) |

Directives: `cast(T, x)` "always returns the expression unchanged – it does not check the type"; a bare `# type: ignore` "must always suppress all type errors"; `TYPE_CHECKING` is `True` only for checkers; `reveal_type`/`assert_type` talk to the checker; `@deprecated` (3.13, PEP 702) warns statically and at run time; `@disjoint_base` (3.15, PEP 800) records that two classes can't share a subclass (layout conflicts in builtins and C extensions), which checkers use for reachability.

### Four checkers, one spec

| Checker | Who, language | Character |
| --- | --- | --- |
| mypy | PSF/Dropbox lineage, Python | Reference implementation; multi-pass; **plugins**; skips unannotated bodies by default; joins |
| pyright | Microsoft, TypeScript | Lazy "just-in-time" evaluator; checks everything; unions; no plugins (pushes features like `dataclass_transform` into the spec instead) |
| Pyrefly | Meta, Rust (docs 1.5.3) | Aggressive inference (parameters, returns, first-use containers), built-in Pydantic/Django/attrs, experimental **tensor shapes** ([§8](#pyrefly-tensor-shapes)) |
| ty | Astral, Rust | Gradual guarantee as a design rule, `Unknown` ≠ `Any`, first-class **intersections**, type-based reachability; "10x - 100x faster" |

Documented differences (pyright's mypy comparison, Pyrefly's compare page, ty's type-system page):

```python
def func1(val: object):                    # (from the docs) unions vs joins
    if isinstance(val, str): pass
    elif isinstance(val, int): pass
    else: return
    reveal_type(val)                       # mypy: object      pyright: str | int

v2: Sequence[int] = [1, 2, 3]
reveal_type(v2)                            # mypy: Sequence[int]  pyright: list[int] (narrows declared vars on assignment)

def f(a: Literal[1, 2], b: Literal[2, 3]):
    reveal_type(a + b)                     # pyright: Literal[3, 4, 5]  ("literal math"); spec: int

x = [1, 3.4, ""]                           # mypy: list[object]  pyright: list[int | float | str] or list[Unknown]
x = (1, "stop"); reveal_type(x[1])         # pyright: Literal["stop"]  mypy: str

x = []; x.append(1); x.append("two")       # mypy, Pyrefly: error (first use fixes list[int]); pyright: list[Any], silent

reveal_type(func1(val_any))                # overload on int->int, str->float: mypy Any, pyright float
```

| Topic | mypy | pyright | Pyrefly | ty |
| --- | --- | --- | --- | --- |
| Unannotated bodies | Skipped (`--check-untyped-defs`) | Checked | Checked, inferred | Checked, permissive |
| Return inference | Never (unannotated ⇒ `Any`) | From `return`s | Yes, can write back (`pyrefly infer`) | Yes |
| Implicit unknown | Not distinguished | `Unknown` vs `Any`, strict mode reports `Unknown` | | `Unknown` vs `Any` |
| Narrowing extras | Fewer | `==` literal, `in`, `bool(x)`, aliased conditions | | Intersections, `hasattr` |
| Constructors | `__init__` first, ignores `__new__` return | Metaclass `__call__` → `__new__` → `__init__` (the spec's order) | | |
| Frameworks | Plugins (Pydantic, Django) | `dataclass_transform`, stubs | Built in | Without plugins (third-party claim) |
| Spec conformance (Pyrefly's docs) | 74.8% | 93.4% | 96.9% | not listed |

A third-party comparison (danilchenko.dev, late 2026, unverified) reports Pyrefly 1.5.0 146/146, ty 1.0.0 142/146, pyright 1.1.414 140.5/146, mypy 2.4.0 110.5/146 on the conformance suite. Pyrefly's docs: "code that passes one tool's strict mode will not necessarily pass another's".

---

## 3. Generics

### Type parameters, bounds, constraints

```python
def first[T](l: Sequence[T]) -> T: ...                          # (from the spec) PEP 695, 3.12
def concat[AnyStr: (str, bytes)](x: AnyStr, y: AnyStr) -> AnyStr: ...   # constrained: solves to str or bytes exactly
def longer[ST: Sized](x: ST, y: ST) -> ST: ...                  # bounded
class Box[T: Hashable]: ...;  type Pair[T] = tuple[T, T];  class Foo[T = int]: ...   # 3.13 defaults (PEP 696)
```

| Rule | |
| --- | --- |
| Constraints | At least two; not parameterized; a subtype solves to the listed base (`MyStr` → `str`) |
| Bounds | Not parameterized by type variables; can't combine with constraints |
| `Any` | A valid value for every type variable |
| Mixing | Old `TypeVar`s and PEP 695 parameters can't mix in one class (`class ClassA[V](dict[K, V])` is an error) |
| Defaults | No non-default after a default; a TypeVar right after a TypeVarTuple can't have one; outer-scope parameters can't be defaults |
| Metaclasses | "Generic metaclasses are not supported" |

### Variance

Old-style TypeVars are invariant unless declared `covariant=True`/`contravariant=True` (the `_co`/`_contra` convention). PEP 695 parameters always have **inferred** variance: replace the parameter by `object` (upper) and by itself (lower); if lower is assignable to upper it is covariant, the reverse contravariant, otherwise invariant.

```python
class ClassA[T1, T2, T3](list[T1]):        # (from the spec)
    def method1(self, a: T2) -> None: ...   # T2 contravariant
    def method2(self) -> T3: ...            # T3 covariant; T1 invariant (list is mutable)
```

### `ParamSpec`, `Concatenate`, callables

`ParamSpec` types decorators that preserve signatures (`Callable[P, R]`, `Concatenate[str, P]`). `P.args`/`P.kwargs` only annotate `*args`/`**kwargs`, together. Prepended `Concatenate` parameters are positional-only, "not an implementation convenience, but a soundness requirement". Decorators that add or remove keyword-only parameters, and `functools.partial`, remain "untypable".

```python
def decorator[**P](f: Callable[P, int]) -> Callable[P, None]:   # (from the spec)
    def foo(*args: P.args, **kwargs: P.kwargs) -> None:
        f(*args, **kwargs)
    return foo
```

`Callable[[A, B], R]` has positional-only parameters and can't express keywords or defaults; a **callback protocol** (a `Protocol` with `__call__`) can. Callable assignability: returns covariant, parameters contravariant, keyword-only parameters matched by name in any order, `*args`/`**kwargs` can absorb unmatched parameters, an overloaded source needs one matching signature and an overloaded target needs all. A signature with `*args: Any, **kwargs: Any` is treated as `...`.

```python
class Combiner(Protocol):                                  # (from the spec)
    def __call__(self, *args: bytes, max_len: int | None = None) -> list[bytes]: ...
```

### `Self`, erasure, aliases, `NewType`

`Self` is "a `TypeVar` bound to the class"; it prevents the unsound `next: LinkedList[T]` override and rejects `return Foo()` from `-> Self`. Not allowed in staticmethods, metaclasses, aliases or `Self[int]`.

Generic instances are **erased**: for `Node[int]()` "the runtime class of the objects ... doesn't record the distinction". `Node()` is `Node[Any]` unless arguments or defaults solve `T`.

```python
type ListOrSet[T] = list[T] | set[T]      # (from the spec) 3.12 type statement; RHS limited to annotation forms
Url: TypeAlias = str                      # PEP 613; a bare `Url = str` is also an alias
UserId = NewType('UserId', int)
name_by_id(42)                            # ✗ needs UserId(42)
UserId(5) + 1                             # int: one-way conversion; NewType "is not a class" (no isinstance)
```

---

## 4. Protocols: structural typing

`Protocol` is structural subtyping for classes: anything with the right members is accepted, inheritance optional. The spec chose the name because "iterator protocol" was already common usage.

```python
class SupportsClose(Protocol):          # (from the spec)
    def close(self) -> None: ...
close_all([open("f"), Resource()])      # both fine; close_all([1]) fails: 'int' has no 'close' method
```

| Rule | |
| --- | --- |
| Members | Every method, and annotated class-body attributes; `self.x = ...` alone in a method is not allowed |
| Explicit subclassing | Gets default implementations "for free"; a non-protocol subclass is "downgraded" to an ABC; a protocol can't extend a regular class |
| Variance | Inferred (PEP 695) or declared and checked; a mutable attribute makes it invariant |
| Recursion | Allowed; a self-dependent check succeeds |
| Modules | A module satisfies a protocol if its public names do (`self` dropped) |
| `type[Proto]` | Accepts only concrete classes |
| Intersections | Only by multiple inheritance (`class C(Iterable[float], Hashable, Protocol)`) |
| `@runtime_checkable` | `isinstance` checks only that members **exist**; `issubclass` only for method-only protocols; narrowing non-unions by protocol is "intentionally unspecified, since a precise specification would require intersection types" |

`get_protocol_members(P) == frozenset({"a", "b"})` (3.13) reflects one at run time ([metaprogramming](metaprogramming.md#decomposing-types-get_type_hints-get_origin-get_args)).

---

## 5. Unions, literals, enums

### Unions

`X | Y` is set union. `B | A` collapses to `A` only when `B` is a subtype. Optional must be explicit (`e: Employee | None = None`). Sentinels are typed as one-member enums (or, in 3.15, `sentinel`):

```python
class Empty(Enum):                                   # (from the spec)
    token = 0
_empty = Empty.token
def func(x: int | None | Empty = _empty) -> int:
    if x is _empty: return 0
    elif x is None: return 1
    else: return x * 2                               # narrowed to int: enums can't be subclassed further
```

There are no intersection types in the spec; ty has them as an extension (`A & B`, `~A`, or `ty_extensions.Intersection`), which break code that evaluates annotations at run time on ≤3.13.

### `Literal`

`Literal` takes `int`, `str`, `bytes`, `bool`, enum members and `None`; unions flatten and nest.

```python
Literal[26]; Literal[-4]; Literal[b"x"]; Literal[Color.RED]; Literal[None]
Literal[Literal[1, 2], "foo"]      # == Literal[1, 2, "foo"]
Literal[3 + 4]                     # ✗ "Arbitrary expressions ... are not allowed"
Literal[0] != Literal[False]       # not equivalent: type and value must both match

foo: Literal[3]
reveal_type(foo + 5)               # int: arithmetic never stays literal (pyright's literal math is an extension)
x: Final = 3                       # bare Final is "effectively Literal": Literal[3]
```

Literal inference is left to checkers ("No particular strategy is mandated"); narrowing `status == "PENDING"` or `status in ("A", "B")` to literals is optional. Literals do power "intelligent indexing": `tup[Literal[0]]` is `int`, `tup[Literal[5]]` an error, `getattr(t, Literal["blah"])` an error, and TypedDict keys. The spec says numeric libraries "will almost certainly likely find Literal types as described here to be insufficient". `Final = 1 + 2` passed as `Literal[3]` "May or may not be accepted".

### `LiteralString`

`LiteralString` (3.11, PEP 675) tracks literal-*ness* through `+`, `join`, f-strings and `format` without tracking the value, for SQL-injection safety. It is assignable to `str`, never the reverse, and can't appear inside `Literal[...]`.

```python
def run(q: LiteralString): ...           # (sketch)
run("SELECT * FROM t WHERE id = ?")      # ok
run(f"SELECT {table}")                   # ok only if table: LiteralString
run("SELECT " + user_input)              # ✗ str
def literal_identity[T: LiteralString](s: T) -> T: ...   # (from the spec) keeps Literal["hello"]
```

### Enums

Enum members get literal types; an enum with members is implicitly final; an enum "is equivalent to the union of the literal members" (except `Flag`), so `match` over all members makes `case _` `Never`, and a complete union of members is the enum.

```python
class Color(Enum):                       # (from the spec)
    _value_: int
    RED = 1          # OK
    GREEN = "green"  # error: _value_ annotated int
    genus: str       # annotation without value: a non-member attribute
    DOG: int = 2     # error: members must not be annotated
```

Optional for checkers: functional syntax, literal types of `.name`/`.value`, `auto()` inference, enum expansion in narrowing. The spec advises library authors not to rely on optional behaviour.

---

## 6. Records: `TypedDict`, tuples, NamedTuple

### `TypedDict`: records with literal keys

A `TypedDict` is a structural type for `dict[str, …]` with per-key types. 3.11 added `Required`/`NotRequired`, 3.13 `ReadOnly` (PEP 705), 3.15 `closed=True` and `extra_items=T` (PEP 728). Indexing requires a literal (or `Final`) key: "A key that is not a literal should generally be rejected."

```python
class Movie(TypedDict, closed=True):
    name: str
    year: ReadOnly[int]
    rating: NotRequired[float]

m["year"]           # int
m["yaer"]           # ✗ unknown key
k: str; m[k]        # ✗ non-literal key (allowed only for closed/extra_items, per checker)
def f(**kw: Unpack[Movie]): ...                         # PEP 692 keyword arguments
def g() -> TypedDict[{"name": str, "year": int}]: ...  # PEP 764 inline: Draft, targeting 3.15
```

Assignability is structural and precise about mutability and requiredness:

| A's item | B must have |
| --- | --- |
| Required | Required |
| Mutable | Mutable, **equivalent** type (no narrowing) |
| Read-only | Assignable type (narrowing allowed) |
| Absent, A closed | Absent |

```python
class A(TypedDict): x: int | None        # (from the spec)
class B(TypedDict): x: int
def f(a: A) -> None: a['x'] = None
f(b)                                     # ✗ 'B' not assignable to 'A'
```

| Operation | Rule |
| --- | --- |
| `in`, `.get(k)` | Any `str`; unknown key gives the union of item types, `object` if open |
| `del d["k"]` | Only non-required, mutable keys |
| `clear()`, `popitem()` | Unsafe on open TypedDicts |
| As `Mapping[str, object]` | Always assignable |
| As `dict[...]` | Generally not: dicts allow `clear()` and arbitrary keys (exception: mutable `extra_items` covering everything) |
| `dict[str, V]` → TypedDict | Never (the value could be a `dict` subclass) |
| `**kwargs: Unpack[TD]` | Required → required keyword-only; others optional; `extra_items` → `**kwargs`; open → `**kwargs: object` |
| Run time | `Movie(...)` returns a plain `dict`; no `isinstance`; no validation |

What does not exist: `Partial`, `Pick`, `Omit`, `keyof`, or any way to compute a TypedDict from another. Inheritance is "strictly additive" (a subclass may narrow a read-only item, make it mutable, or make it required).

### Tuples

`tuple[int, str]` is fixed; `tuple[int, ...]` is "a union of tuples of every length"; `tuple[()]` is empty; at most one unbounded part may be unpacked inside another (`tuple[int, *tuple[str, ...], str]`). Tuples are covariant, and `len` narrows:

```python
def func(val: tuple[int] | tuple[str, str] | tuple[int, *tuple[str, ...], int]):   # (from the spec)
    if len(val) == 2:
        reveal_type(val)  # tuple[str, str] | tuple[int, int]
```

NamedTuple has a chapter of its own (definition, usage, assignability); the keyword form `NamedTuple("P", x=int)` was removed in 3.15.

---

## 7. Narrowing

The spec says narrowing is "currently largely unspecified": `isinstance`, `is None`, `==`, `in`, `len`, `match` and truthiness are left to checkers ([§2](#four-checkers-one-spec)). It specifies only the two user-defined guards.

`TypeGuard[T]` (3.10, PEP 647) narrows the positive branch only and need not be a subtype; `TypeIs[T]` (3.13, PEP 742) must be a subtype and narrows both branches, to the intersection with `T` and with its complement. There are no intersection types otherwise.

```python
def is_str(x: object) -> TypeIs[str]: return isinstance(x, str)
def f(x: str | int):
    if is_str(x): assert_type(x, str)
    else:         assert_type(x, int)
```

| | `TypeGuard` | `TypeIs` |
| --- | --- | --- |
| `R` must be assignable to the input | No (`list[object]` → `list[str]` allowed) | Yes |
| Positive branch | Exactly `R` | `A ∧ R` |
| Negative branch | Unchanged | `A ∧ ¬R` |
| Variance in `R` | Covariant | Invariant (else `is_bool` passed as a `TypeIs[int]` would send `1` to the `str` branch) |
| Body checked against the claim | No | No |

```python
def is_two_element_tuple[T](val: tuple[T, ...]) -> TypeGuard[tuple[T, T]]:   # (from the spec)
    return len(val) == 2

def isawaitable(x: object) -> TypeIs[Awaitable[Any]]: ...
def f(x: Awaitable[int] | int) -> None:
    if isawaitable(x): assert_type(x, Awaitable[int])   # may also be "Awaitable[int] | (int & Awaitable[Any])"
```

ty narrows by intersection, including `hasattr`:

```python
def greet(being: Person | Animal | None):       # (from the docs, ty)
    if hasattr(being, "name"):
        # `being` is now of type `Person | (Animal & <Protocol with members 'name'>)`
        print(f"Hello, {being.name}!")
```

---

## 8. Overloads and dataframe typing

### `@overload` with literals

The only way to make a result type depend on an argument value is overloads keyed by literal types. `open`'s `mode` is the canonical example; pandas-stubs types `df[...]` the same way. Evaluation: filter by arity, try each overload, then **expand** argument types (unions, `bool` → `Literal[True] | Literal[False]`, enums → members, `type[A | B]`, fixed tuples → combinations) and union the results.

| Step | |
| --- | --- |
| 1 Arity | Drop candidates by argument count |
| 2 Check | One passes → it wins; several → step 4; none → step 3 |
| 3 Expand | Expand union-like arguments left to right; union the results if all succeed |
| 4 Variadics | `*val` keeps only overloads with `*args`/`**kwargs` |
| 5 `Any` | If all materializations fit, drop later overloads; differing returns are ambiguous → `Any`, never the plain union |
| 6 | First remaining wins |

Definition rules: at least two overloads, one non-overload implementation (except stubs, protocols, ABCs) whose signature accepts every overload's arguments; prefer a TypeVar when one suffices.

```python
@overload                                          # (sketch, in the style of pandas-stubs)
def __getitem__(self, key: str) -> Series: ...
@overload
def __getitem__(self, key: list[str] | slice | Series) -> DataFrame: ...
```

Overloads can't say *which* column: `df["agee"]` type-checks, and `df["age"]` is `Series` with an unknown dtype.

### Shape typing: `TypeVarTuple`

PEP 646 (3.11) gives variadic generics, motivated by array shapes. A shape is a list of *types* (usually `NewType`s standing in for axis names), not of numbers.

```python
Height = NewType("Height", int); Width = NewType("Width", int)       # (from the docs)
class Array[*Shape]: ...
def add_batch_axis[*Shape](x: Array[*Shape]) -> Array[Batch, *Shape]: ...
x: Array[Height, Width]
type IntTuple[*Ts] = tuple[int, *Ts]
```

Limits from the spec: one TypeVarTuple per parameter list; always unpacked; no constraints (a `bound` is accepted from 3.15 with unspecified semantics, along with `covariant`/`contravariant`/`infer_variance`); it can't be split ("there is no way to 'peer inside'"); lengths must match but "The exact inference behavior is not specified"; and per-axis operations need one overload per rank, which the spec calls "a rather cumbersome solution ... the best we can do without additional type manipulation mechanisms". No integers, so no `Array[n]`, no `n - 1`, no broadcasting rule. A bare `Array` is `Array[*tuple[Any, ...]]`.

### How dataframe and array libraries type columns

**numpy.typing**: `NDArray[np.float64]` is `ndarray[tuple[Any, ...], dtype[float64]]`. `ndarray[ShapeT, DType]` types the *rank* (`tuple[int, int]`) but "Literal ints or other more specific types are not supported"; NumPy's mypy plugin was deprecated in 2.3.

**pandera** declares a frame schema as a class and checks it at function boundaries at **run time**.

```python
class Input(pa.DataFrameModel):                                       # (from the docs)
    year: Series[int] = pa.Field(gt=2000, coerce=True)
    month: Series[int] = pa.Field(ge=1, le=12)
    @pa.dataframe_check
    def ordered(cls, df) -> Series[bool]: ...

@pa.check_types
def transform(df: DataFrame[Input]) -> DataFrame[Output]:
    return df.assign(revenue=100.0)      # validated on return; SchemaError if it fails
```

Its experimental mypy plugin catches only nominal mismatches (passing `DataFrame[A]` where `DataFrame[B]` is expected, or returning a plain `pd.DataFrame`); it does not check `df["col"]` or `df.col`, and "there's no way for mypy to know whether a mutated instance" still conforms. `Input.year` evaluates to the string `"year"` (typed as `str` through a `FieldType` descriptor). With Polars, validating a `LazyFrame` checks **schema-level** facts (names, dtypes) without `collect()`, and **data-level** checks need a collect: the same split our verifier makes between types and per-value refinements.

**jaxtyping** puts dependent shapes in a string, checked at run time per call:

```python
@jaxtyped(typechecker=beartype)                                     # (from the docs)
def outer(x: Float[Tensor, "b c1"], y: Float[Tensor, "b c2"]) -> Float[Tensor, "b c1 c2"]:
    return x[:, :, None] * y[:, None, :]

def remove_last(x: Float[Tensor, "dim"]) -> Float[Tensor, "dim-1"]: ...
def add(x: Float[Tensor, "#n"], y: Float[Tensor, "#n"]) -> Float[Tensor, "#n"]: ...   # broadcastable
def full(size: int) -> Float[Array, "{size}"]: ...                                       # from an argument
```

The grammar has named axes, fixed sizes, `*batch` (variadic), `...`, `#` (size or 1), `_` (unchecked), arithmetic (`dim-1`), and f-string-style references to arguments. Axis sizes bind in a thread-local "dynamic context" per `jaxtyped` call. Under `jax.jit` the checks run "only whilst tracing". To a static checker these are just `Tensor` (except Pyrefly, below).

**Polars** has run-time schemas (`collect_schema()` → `Schema({'foo': String, 'bar': Int64})`) and no static column types.

### Pyrefly tensor shapes

New in this research: Pyrefly (experimental, 1.5.x) puts **integer literals and arithmetic** into array types through shape-aware stubs for NumPy, JAX and PyTorch. This is the first mainstream Python checker with type-level naturals.

```python
features: Tensor[[1000, 3]] = torch.randn((1000, 3))          # (from the docs)
coefficients: Tensor[[3, 1]] = torch.randn((3, 1))
predictions: Tensor[[1000, 1]] = features @ coefficients      # inner dimension checked
results: Tensor[[1000, 4]] = torch.concatenate((features, predictions), axis=1)

def project[Batch: IntVar, In: IntVar, Out: IntVar](
    features: jax.Array[[Batch, In]], weights: jax.Array[[In, Out]],
) -> jax.Array[[Batch, Out]]:
    return features @ weights

def midpoint_vector[A: IntVar, B: IntVar](a: Int[A], b: Int[B]) -> np.ndarray[[(A + B) // 2]]:
    return np.zeros((a + b) // 2)
x: np.ndarray[[3]] = midpoint_vector(2, 4)                    # Int[X] links runtime ints to the type level
```

Shape rules whose output depends on argument values are written in a Python-like DSL that the checker evaluates:

```python
@shape_transform                                              # (from the docs)
def expand_dims_shape(shape: IntTuple, axis: int) -> IntTuple:
    output_rank = len(shape) + 1
    if axis < 0 - output_rank or axis >= output_rank:
        return dsl.Invalid("expand_dims axis out of bounds")
    norm_axis = axis + output_rank if axis < 0 else axis      # (trimmed)
    return dsl.IntTuple(1 if i == norm_axis else shape[i if i < norm_axis else i - 1]
                        for i in range(output_rank))
```

Only function and class boundaries need annotations; locals are inferred. `x.shape` on `ndarray[[3, 4]]` is `tuple[Int[3], Int[4]]`, and `Int[3] * Int[4]` is `Int[12]`. Existing jaxtyping code opts in with `@static_jaxtyping`. 1.5.0 added comment-only annotations (`# shapes: M, N`, `# shaped: [0] = [M, N]`) so shared stubs stay valid for other checkers. Variadic shapes use starred names with an `IntTuple` bound. Coverage is per stubbed operator; the DSL API is expected to change; `reshape` was not shown.

### Where static typing gives up

| Wanted | Python's best | Gap |
| --- | --- | --- |
| `df["age"]` has dtype `int` | overloads on `str` | column name not tracked; typo accepted |
| `df[mask]` keeps the schema | `DataFrame[Model]` nominal tag | any operation returns untagged `DataFrame` |
| `select("a","b")` narrows the schema | nothing | no `Pick` over a record type |
| rows after filter `<= n` | nothing | no type-level integers |
| `Array[n] -> Array[n-1]` | jaxtyping string, run time; Pyrefly `IntVar` arithmetic (experimental, one checker) | no arithmetic in standard types |
| columns by dtype/regex (Polars expansion) | run time | no computation over rows |
| result columns from data (`pivot`) | run time only | needs an existential schema |

---

## 9. Soundness holes

Python's checkers are unsound by design: the spec never claims soundness, and `Any` makes every check succeed. The ones that matter for us:

| Hole | Example | Who catches it |
| --- | --- | --- |
| `Any` / `Unknown` | Any value flows anywhere; unannotated libraries return it | pyright/ty strict modes report `Unknown` |
| `cast`, `# type: ignore` | `cast(str, 3)` returns `3` | Nobody |
| Numeric promotion | `def f(x: float): x.hex()`; `f(1)` passes the checker and fails (`int` has no `hex`) **(sketch)** | Nobody |
| Mutable attribute override | `class C: x: float`; `class D(C): x: int`; write `c.x = 1.1` through a `C` view, then `d.x >> 1` crashes | mypy `mutable-override`, off by default |
| User guards | `TypeGuard`/`TypeIs` bodies aren't checked against the claim | Nobody |
| `@runtime_checkable` | `isinstance` checks member existence, not signatures | Nobody |
| Erasure | `isinstance(x, list[int])` is impossible; `Node[int]()` is a `Node` | Checkers flag the misuse |
| TypedDict discrimination by key | Narrowing on a key's literal value is allowed by pyright "despite the unsoundness, due to it being a common idiom" (PEP 705) | — |
| `type[T]()` | Calls `T`'s bound's constructor; subclasses may change it | Spec: "could be unsafe" |
| Unchecked bodies | mypy skips unannotated functions | `--check-untyped-defs` |
| Gradual consistency | Non-transitive: `int → Any → str` | By design |
| Run-time drift | Annotations never run; Pydantic/pandera/beartype check only what they're given | Run-time libraries |

---

## Scorecard

| Feature | Python |
| --- | --- |
| Run-time values | Everything an object with observable identity; shallow immutability; truthiness everywhere |
| Numbers | Exact bignum `int`, IEEE `float`, `Decimal` (context-dependent), `Fraction`; implicit widening in arithmetic, exact cross-type comparison |
| Text | Code points (surrogates allowed); no char type |
| Static typing | Gradual, optional, unsound; four checkers with different inference |
| Generics | PEP 695 syntax, inferred variance, defaults, `ParamSpec`; erased |
| Structural types | `Protocol` (classes, modules, callables), `TypedDict` (precise mutability/requiredness) |
| Unions / literals | Unions, `Literal`, `LiteralString`, enums as literal unions; no intersections (ty only) |
| Narrowing | Mostly unspecified; `TypeIs` gives two-sided narrowing |
| Dependent types | None in the spec; overloads on literals; Pyrefly's experimental `IntVar` shapes |
| Type-level computation | None: type expressions are a whitelist |

## What we take

- **Gradual vocabulary, precisely.** Materialization, consistency (non-transitive) and assignability are the clearest written account of what an `Any` costs. Our `extern` boundary ([§14](../../design.md#14-compilation-and-interop)) is where these words apply: values from TypeScript are "gradual" until decoded.
- **`TypedDict`'s mutability/requiredness table.** Read-only items are covariant, mutable ones invariant, closed vs open vs `extra_items` is explicit. Our immutable records make most of it moot, but `closed`/`extra_items` maps directly onto closed records vs row extension ([§5.5](../../design.md#55-records-rows-unions-literals)).
- **`TypeIs` semantics** (narrow to `A ∧ R` and `A ∧ ¬R`, invariant in `R`) for user predicates, with the difference that ours are checked: a predicate's body must prove the claim.
- **Enums as unions of literals**, and a complete union of members equal to the enum; `match` exhaustiveness yielding `Never`.
- **`LiteralString`** as the idea of tracking provenance (literal vs computed) without tracking the value. Our template literals ([metaprogramming](metaprogramming.md#t-strings-pep-750-314-structured-input-without-reflection)) subsume it.
- **Exact-value cross-type comparison and one numeric hash** (equal numbers hash equal across `int`/`Fraction`/`Decimal`/`float`). Our types don't compare across kinds implicitly, but a canonical form per value needs the same idea ([§5.2](../../design.md#52-numbers)).
- **`Decimal`'s signals as a checklist**: inexact, rounded, overflow, division by zero, invalid operation. In our `Decimal(s)` each becomes a proof obligation or an effect, never ambient context ([open question 9](../../design.md#open-question-9-decimal)).
- **Pyrefly's shape DSL.** Shape rules written as ordinary total functions over `IntTuple` and evaluated by the checker is our `comptime` row/shape functions in miniature ([§6.2](../../design.md#62-type-level-computation)); its `Int[3] * Int[4] = Int[12]` and `(A + B) // 2` are the index terms we want, with SMT instead of normalization.
- **Named dimensions** (xarray, [metaprogramming](metaprogramming.md#xarray-named-dimensions)). Shapes as rows, `Tensor<{time: t, space: s}, F64>`, with alignment and broadcasting by name as a type-level function. jaxtyping's grammar (`*batch`, `#n` for broadcastable, `dim-1`, sizes from arguments) is a good checklist of what the index language must express, as real `Nat` terms with SMT obligations instead of strings checked per call.
- **Schema-level vs data-level checks** (pandera on `LazyFrame`): schema facts are types, proved statically; per-value refinements (`qty > 0`) are proved, or checked once at the decode boundary where a proof is produced ([§6.4](../../design.md#64-derivation)).

## What we leave

- **Optional, unsound types** with `cast`, `# type: ignore` and `Any` as everyday tools, and a spec that leaves narrowing and inference to each checker, so the same program passes one checker and fails another ([§1.2](../../design.md#12-typescripts-types)).
- **Observable identity and shallow immutability** (`a is b` unspecified for equal ints; tuples holding lists).
- **Truthiness** and `and`/`or` returning operands.
- **Implicit numeric widening** (`1 + 2.0`, `float` accepting `int`) and the bool-is-an-int subtype.
- **Ambient `Decimal` context**: the same expression gives different results under a different thread or coroutine context.
- **Code-point strings with surrogates.**
- **Erased generics** and `NewType`/`TypeVarTuple` placeholders for things that should be values.
- **Shape types as strings** (jaxtyping) and axes as `NewType` placeholders (`TypeVarTuple`).
- **Overloads as the only value-dependent typing.** They cover finite literal cases and stop.

## Questions for us

- **Intersections.** ty shows intersections make narrowing (`isinstance`, `hasattr`) precise and compositional. Requirement 1.6.3 asks for them; do our refinements (`T where p`) already give intersections of predicates, leaving only nominal × structural (`Serializable & Versioned`)? ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language))
- **Structural or nominal records?** Python has both, and the useful structural one (`TypedDict`) is purely static. If ours is structural by default, closedness must be explicit as PEP 728 found ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types)).
- **How much inference?** The four checkers split on joins vs unions, first-use container inference and literal retention. Our choice (unions, keep literals where the expected type wants them?) should be written down, not left to the implementation ([§6.3](../../design.md#63-inference)).
- **Shape rules: types or functions?** Pyrefly needed a DSL for value-dependent shapes (`expand_dims(axis)`). With types as values, is every shape rule just a `comptime` function, and how do we report its failure (`dsl.Invalid("...")`) as a type error at the call site?

## Sources

New research for this page (full URLs in [overview](assessment.md#sources)):

- Typing spec: Type system (purpose, non-goals), Type system concepts, Type annotations, Special types, Generics, Type qualifiers, Class type assignability, Type aliases, Literals, Protocols, Callables, Constructors, Overloads, Dataclasses, Typed dictionaries, Tuples, Enumerations, Type narrowing, Type checker directives, table of contents
- Python docs: Data model §3.1–3.2 (first 100k characters), Built-in types (numeric types, truth testing, str, integer string conversion limit, frozendict), `decimal`, `fractions`, `numbers`; What's new in 3.13, 3.14, 3.15
- Checkers: pyright "Mypy comparison"; Pyrefly docs index, "Typing for Python developers", "Compare type checkers", "Tensor shapes"; ty docs index and "Type system"
- Secondary (search results only, not fetched): danilchenko.dev and pydevtools.com checker comparisons; mypy `mutable-override` docs and issue #18724; python/typing discussions #1516 and #2007; PEP 705 (TypedDict key narrowing); DLS 2020 "Python 3 Types in the Wild"

From the metaprogramming research (the input this page was built from):

- Typing specification: [table of contents](https://typing.python.org/en/latest/spec/index.html); [Type annotations](https://typing.python.org/en/latest/spec/annotations.html); [Type forms](https://typing.python.org/en/latest/spec/type-forms.html); [Generics](https://typing.python.org/en/latest/spec/generics.html) (PEP 695, ParamSpec, TypeVarTuple, defaults, Self, variance, erasure); [Type qualifiers](https://typing.python.org/en/latest/spec/qualifiers.html) (Final, Annotated); [Literals](https://typing.python.org/en/latest/spec/literal.html); [Protocols](https://typing.python.org/en/latest/spec/protocol.html); [Overloads](https://typing.python.org/en/latest/spec/overload.html); [Dataclasses](https://typing.python.org/en/latest/spec/dataclasses.html) (`dataclass_transform`); [Typed dictionaries](https://typing.python.org/en/latest/spec/typeddict.html); [Type narrowing](https://typing.python.org/en/latest/spec/narrowing.html)
- PEPs: [PEP 764 – Inline typed dictionaries](https://peps.python.org/pep-0764/)
- NumPy: [numpy.typing](https://numpy.org/doc/stable/reference/typing.html)
- pandera: [DataFrame Models](https://pandera.readthedocs.io/en/stable/dataframe_models.html); [Mypy integration](https://pandera.readthedocs.io/en/stable/mypy_integration.html); [Polars](https://pandera.readthedocs.io/en/stable/polars.html)
- jaxtyping: [Array annotations](https://docs.kidger.site/jaxtyping/api/array/); [Runtime type checking](https://docs.kidger.site/jaxtyping/api/runtime-type-checking/)
- Not read (general knowledge, unverified): pandas-stubs' exact `__getitem__` overloads.
