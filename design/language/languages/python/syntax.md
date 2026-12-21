# Python: syntax

Describes Python 3.15 (released 9 Oct 2026; docs 3.15.3), noting the version that introduced each form from 3.8 on.
Checked against the [Language Reference](https://docs.python.org/3.15/reference/index.html) ([lexical analysis](https://docs.python.org/3.15/reference/lexical_analysis.html), [expressions](https://docs.python.org/3.15/reference/expressions.html), [simple](https://docs.python.org/3.15/reference/simple_stmts.html) and [compound statements](https://docs.python.org/3.15/reference/compound_stmts.html)), the [full PEG grammar](https://docs.python.org/3.15/reference/grammar.html) and the [typing spec](https://typing.python.org/en/latest/spec/).

Blocks are **(real)** when copied from the reference or a library's docs (named), **(sketch)** when composed from documented forms; no Python was run. Grammar fragments are quoted from the 3.15 reference. Back to [overview](overview.md).

## 1. Lexical structure

```python
# a line comment; there is no block comment syntax
"""A string literal as the first statement of a module, class or function
is its docstring (stored in __doc__); otherwise it is just an expression."""

#!/usr/bin/env python3          # shebang: an ordinary comment on line 1
# -*- coding: latin-1 -*-       # encoding declaration: line 1 or 2 (default UTF-8)
x = 1  # type: ignore           # comments read by type checkers, not the interpreter
```

```python
# Identifiers: Unicode letters/digits/underscore (XID_Start XID_Continue*), NFKC-normalized, case-sensitive
naïve = 1; _private = 2; CONSTANT = 3; ClassName = 4; snake_case = 5
__mangled = 6        # inside a class body: renamed to _ClassName__mangled
__dunder__ = 7       # reserved by convention for the language ("special method names")
_ = 8                # conventional throwaway; the REPL binds _ to the last result
```

Layout: a logical line ends at NEWLINE; indentation (spaces or tabs, inconsistent mixing is a `TabError`) produces INDENT/DEDENT tokens that delimit blocks. **(sketch)**

```python
if x:                    # ':' then an indented suite
    a = 1; b = 2         # ';' separates simple statements on one line
if x: a = 1              # a one-line suite after the colon
total = (1 +             # implicit line joining inside (), [], {}
         2)
total = 1 + \
        2                # explicit joining with a backslash
```

Keywords: hard keywords are reserved everywhere; soft keywords only in one context and remain usable as names. **(real, lexical analysis §2.3)**

```text
Hard (35):
False      await      else       import     pass
None       break      except     in         raise
True       class      finally    is         return
and        continue   for        lambda     try
as         def        from       nonlocal   while
assert     del        global     not        with
async      elif       if         or         yield

Soft:
match, case, _      in a match statement (3.10)
type                in a type statement (3.12)
lazy                before import / from (3.15)
```

Not keywords: `print`, `self`, `cls`, `super`, `NotImplemented`, `Ellipsis` (built-in names; `__debug__` cannot be assigned). `?`, `$` and backquote are errors outside strings and comments.

## 2. Literals

```python
# integers: unlimited precision; '_' between digits (3.6); no leading zeros in decimal
42; 100_000_000; 0b1010_0101; 0o777; 0xDEAD_beef; 0x_1f      # 0123 is a SyntaxError
# floats (IEEE double; no float32 literal) and imaginary literals
3.14; 10.; .001; 1e100; 3.14e-10; 3.14_15_93
3j; 4.2J; 1e100j                 # imaginary; complex values are built as 1 + 2j
# no integer suffixes (no 10u, 10L); no decimal literal: Decimal("0.1"), Fraction(1, 3)
```

```python
'single'; "double"; '''triple
spans lines'''; """also triple"""
"adjacent" " literals " 'concatenate'          # at compile time
r"raw \d+ no escapes"; R'C:\path'              # raw: backslashes kept (can't end in an odd '\')
b"bytes \x00\xff"; rb"raw bytes"; bytearray(b"mutable")  # bytes: ASCII only in the literal
u"same as plain"                               # 'u' accepted for compatibility
"\n \t \\ \' \" \a \b \f \v \r \0 \101 \x41 \u00e9 \U0001F40D \N{SNAKE}"
# unknown escapes like "\d" keep the backslash and give SyntaxWarning (3.12); \N, \u, \U not in bytes
```

```python
# f-strings (3.6): expressions evaluated now; 3.12 (PEP 701) allows any nesting, quotes, backslashes, comments
f"{name!r:>10}"                    # conversion !s !r !a, then format spec after ':'
f"{value:{width}.{prec}f}"         # nested replacement fields in the spec
f"{x = }"                          # debug specifier (3.8): 'x = 42'
f"{a["x"]} {'\n'.join(rows)}"      # same quotes and backslashes inside (3.12)
f"{{literal braces}}"
fr"raw {x}\d"; rf"..."             # combinable with r

# t-strings (3.14, PEP 750): same grammar, but the value is string.templatelib.Template
t"Hello {name}!"                   # Template(strings=('Hello ', '!'), interpolations=(Interpolation(...),))
tr"raw {x}"; rt"..."               # t + r; t cannot combine with f, b or u; templates concatenate only with templates
```

```python
True; False; None; ...             # bool (subclass of int), None, the Ellipsis singleton
NotImplemented                     # returned by binary dunders to defer to the other operand
[1, 2, 3]; []                      # list
(1, 2); (1,); 1, 2; ()             # tuple: the comma makes it; (1) is just 1
{1, 2}; set()                      # set; {} is an empty dict
{"a": 1, **other}; {}              # dict (insertion-ordered since 3.7)
[*a, *b]; {*a, *b}; (*a, *b)       # unpacking in displays (3.5)
frozenset({1}); frozendict(x=1)    # no literal; frozendict is a 3.15 builtin (PEP 814)
range(0, 10, 2); slice(1, 9, 2)    # ranges and slices are objects, not literals (but see a[1:9:2])
MISSING = sentinel("MISSING")      # 3.15 builtin (PEP 661)
```

No literals for regexes (`re.compile(r"\d+")`), chars (a string of length 1), durations (`timedelta`), symbols or atoms (use `enum` or string `Literal`s).

## 3. Bindings and declarations

```python
x = 1                         # bind a name; no declarations, no let/var/const
x: int = 1                    # annotated assignment (3.6); annotation is not enforced
y: str                        # annotation only: no binding is created
a = b = 0                     # chained assignment
a, b = b, a                   # tuple unpacking (swap)
first, *rest = [1, 2, 3]      # starred target: rest == [2, 3]
(p, q), r = (1, 2), 3         # nested targets
obj.attr = 1; d["k"] = 1; s[1:3] = [9]       # attribute, subscript and slice targets
x += 1                        # augmented: += -= *= @= /= //= %= **= >>= <<= &= ^= |=
if (n := len(xs)) > 10: ...   # assignment expression "walrus" (3.8)
del x, d["k"], s[::2]         # unbind names, delete items/slices
```

```python
MAX: Final = 100              # typing.Final: "constant" to checkers only; no const at run time

def outer():
    count = 0
    def inc():
        nonlocal count        # rebind a variable of an enclosing function
        count += 1
    global CACHE              # rebind a module-level name
    CACHE = {}
```

Scoping is LEGB (local, enclosing function, global/module, builtins), decided per function at compile time: assigning anywhere in a function makes the name local throughout (`UnboundLocalError` on earlier reads). Blocks (`if`, `for`, `with`) do not create scopes; loop variables survive the loop. Comprehensions, lambdas, classes, functions and (3.12) annotation/type-parameter scopes do. Class bodies are not enclosing scopes for their methods. Shadowing is allowed everywhere, including builtins (`list = [1]`). `except E as e` unbinds `e` at the end of the handler.

## 4. Functions

```python
def f(a, b=2, *args, c, d=4, **kwargs) -> int:   # positional-or-keyword, defaults, *varargs,
    return a                                      # keyword-only (after *), **keyword varargs

def g(pos_only, /, normal, *, kw_only): ...       # / positional-only (3.8), * keyword-only
def h(*, key): ...                                # keyword-only, no varargs

f(1, 2, 3, c=5, z=6)          # args == (3,), kwargs == {'z': 6}
f(*xs, **opts)                # unpack into a call
def k(x=[]): ...              # default evaluated ONCE at def time (shared mutable default)
```

```python
def area(w: float, h: float = 1.0) -> float:   # annotations: any expression; lazily evaluated (3.14)
    """Docstring."""
    return w * h                                # bare `return` / falling off the end returns None

square = lambda x: x * x                        # lambda: a single expression, no statements
sorted(people, key=lambda p: (p.age, p.name))

def counter():                                  # closure: captures variables (cells), not values
    n = 0
    def inc():
        nonlocal n; n += 1; return n
    return inc
```

```python
from functools import partial, reduce
import operator
inc = partial(operator.add, 1)                # partial application is a library call
reduce(operator.mul, range(1, 6))             # operators as functions: operator.add, itemgetter, attrgetter
(lambda x: x + 1)(2)                          # immediate call
# no pipeline operator; chains are method calls: df.filter(...).group_by(...).agg(...)
# recursion: ordinary calls, no tail-call optimization; sys.getrecursionlimit() (default 1000)
```

```python
def gen(n):                                   # a generator function: contains yield
    for i in range(n):
        x = yield i                           # yield is an expression; send() supplies x
    return "done"                             # becomes StopIteration.value
def delegate(): yield from gen(3)             # delegate to a sub-generator

async def fetch(url) -> bytes: ...            # coroutine function (3.5); see §11
def first[T](xs: list[T]) -> T: ...           # type parameters (3.12); see §5
def call[**P, R](f: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R: ...
def star[*Ts](*args: *Ts) -> tuple[*Ts]: ...  # annotated *args with an unpacked TypeVarTuple (3.11)
def kw(**kwargs: Unpack[Movie]): ...          # typed **kwargs from a TypedDict (3.12, PEP 692)
```

Decorators are in §14; methods and `self` in §6.

## 5. Types

Annotations are ordinary expressions stored on the object; the interpreter never checks them. The forms below are the typing spec's **type expressions**, checked by external tools (mypy, pyright, Pyrefly, ty). **(sketch)**

```python
# primitives and builtins
int; float; complex; bool; str; bytes; bytearray; None; object
# collections (builtin generics since 3.9)
list[int]; dict[str, int]; set[str]; frozenset[int]; tuple[int, str]; tuple[int, ...]; tuple[()]
type[MyClass]                       # the class object itself (or a subclass)
collections.abc.Sequence[int]; Mapping[str, float]; Iterable[T]; Iterator[T]; Awaitable[T]
# unions and optionals
int | str                           # 3.10; also accepted by isinstance(x, int | str)
int | None                          # == Optional[int]
Union[int, str]; Optional[int]      # older spellings, still valid
# literals
Literal["r", "w"]; Literal[1, 2, 3]; Literal[True]; Literal[Color.RED]; Literal[None]
LiteralString                       # any string built only from literals (3.11)
# special types
Any; Never; NoReturn; Self; object
# callables
Callable[[int, str], bool]; Callable[..., Any]; Callable[P, R]; Callable[Concatenate[int, P], R]
# metadata, aliases, newtypes
Annotated[int, Field(gt=0)]         # T plus arbitrary run-time metadata (3.9)
type Url = str                      # type statement (3.12): a lazily evaluated TypeAliasType
type Pair[T] = tuple[T, T]          # generic alias
Url: TypeAlias = str                # PEP 613 spelling (3.10); a plain `Url = str` also works
UserId = NewType("UserId", int)     # a distinct type to checkers; identity function at run time
# narrowing helpers
def is_str(x: object) -> TypeIs[str]: ...     # 3.13 (PEP 742), two-sided narrowing
def is_pair(x: tuple) -> TypeGuard[tuple[int, int]]: ...   # 3.10, positive branch only
TypeForm[int | None]                # the type of a type expression used as a value (3.15, PEP 747)
```

```python
# generics: PEP 695 syntax (3.12) with bounds, constraints and defaults (3.13, PEP 696)
class Box[T]: ...
class Ordered[T: Comparable]: ...                 # upper bound
def concat[S: (str, bytes)](a: S, b: S) -> S: ... # constraints (exactly one of)
class Foo[T = int]: ...                           # default
class Array[*Shape]: ...                          # TypeVarTuple
def deco[**P, R](f: Callable[P, R]) -> Callable[P, R]: ...   # ParamSpec
async def amax[T](args: list[T]) -> T: ...

# the pre-3.12 spelling, still valid
from typing import TypeVar, Generic, ParamSpec, TypeVarTuple
T = TypeVar("T", bound=Hashable); T_co = TypeVar("T_co", covariant=True)
class OldBox(Generic[T]): ...
```

Qualifiers (only in annotations): `Final`, `ClassVar[int]`, `InitVar[int]` (dataclasses), `Required[...]`, `NotRequired[...]`, `ReadOnly[...]` (TypedDict items, 3.13). Variance is inferred for PEP 695 parameters. Generic instances are erased at run time. No kinds, no higher-kinded types, no intersections in the spec (ty adds `&` as an extension), no type-level operators besides `|`, unpacking `*` and subscription. Details: [type-system](type-system.md).

## 6. Data type declarations

```python
class Point:                                   # a class: a namespace object built by running the body
    dims = 2                                   # class attribute
    __slots__ = ("x", "y")                     # fixed attributes, no per-instance __dict__
    def __init__(self, x: float, y: float) -> None:   # initializer; __new__ is the constructor
        self.x, self.y = x, y                  # instance attributes are set on self
    def norm(self) -> float: return (self.x**2 + self.y**2) ** 0.5   # method: explicit self
    @classmethod
    def origin(cls) -> "Point": return cls(0, 0)
    @staticmethod
    def parse(s: str) -> "Point": return Point(*map(float, s.split(",")))
    @property
    def r(self) -> float: return self.norm()   # computed attribute; @r.setter for writes
    def __repr__(self) -> str: return f"Point({self.x}, {self.y})"

class Point3(Point): ...                       # inheritance; super().__init__(...) calls the next in MRO
class C(A, B, metaclass=Meta, flag=True): ...  # multiple inheritance (C3 MRO), metaclass, class keywords
```

```python
from dataclasses import dataclass, field, KW_ONLY
@dataclass(frozen=True, slots=True, order=True, kw_only=False)   # "deriving": __init__, __repr__, __eq__, ...
class Item:
    name: str
    price: float = 0.0
    tags: list[str] = field(default_factory=list)
    _: KW_ONLY
    sku: str = ""

from typing import NamedTuple, TypedDict, NotRequired, Protocol, runtime_checkable
class Pt(NamedTuple):                          # immutable tuple with named fields
    x: int
    y: int = 0
class Movie(TypedDict, closed=True):           # a dict shape; closed= is 3.15 (PEP 728)
    name: str
    year: NotRequired[int]
Movie2 = TypedDict("Movie2", {"name": str})    # functional form

@runtime_checkable
class Drawable(Protocol):                      # structural interface
    def draw(self) -> None: ...

from abc import ABC, abstractmethod
class Shape(ABC):                              # nominal interface: abstract methods must be overridden
    @abstractmethod
    def area(self) -> float: ...

from enum import Enum, IntEnum, Flag, StrEnum, auto
class Color(Enum):                             # sum of named constants
    RED = 1
    GREEN = auto()
```

There are no algebraic data types: a sum type is a union of classes (`type Shape = Circle | Square`) or an `Enum`, matched with `match`. Modules are objects too (`types.ModuleType`) and can satisfy a `Protocol`. Typing-only forms (`TypedDict`, `Protocol`) produce plain run-time classes or dicts.

## 7. Patterns

Patterns appear only in `match`/`case` (3.10); assignment and `for` targets are a separate, simpler destructuring form (§3). **(sketch, grammar from compound statements §8.6)**

```python
match subject:
    case 0 | 1 | -1:            ...  # literal patterns (numbers, strings, None, True, False); or-pattern
    case +1.5 | 3 + 4j:         ...  # signed numbers, complex literals; unary + is 3.15
    case "on" | b"on":          ...  # strings and bytes (not f-/t-strings)
    case None:                  ...  # None/True/False compare with `is`, others with ==
    case x if x > 100:          ...  # capture pattern + guard
    case _:                     ...  # wildcard (irrefutable; must be last)
```

```python
match value:
    case Color.RED:              ...  # value pattern: a dotted name (bare names are captures)
    case (a, b) | [a, b]:        ...  # sequence patterns: (...) and [...] are the same
    case [first, *rest]:         ...  # star pattern (one per sequence); never matches str/bytes
    case [_, _, *_]:             ...  # length >= 2
    case {"id": id, "tags": [*tags], **rest}:  ...  # mapping pattern; extra keys allowed; **rest last
    case Point(x=0, y=yy):       ...  # class pattern with keyword sub-patterns (attributes)
    case Point(0, yy):           ...  # positional sub-patterns via Point.__match_args__
    case int(n) | float(n):      ...  # builtins (int, str, list, ...) take one positional: the subject
    case [Point(x=0), *_] as row: ... # as-pattern binds the whole match
    case (inner):                ...  # group pattern (parentheses only)
```

Rules: all alternatives of an or-pattern bind the same names; names bind on partial success; a class pattern is an `isinstance` test then attribute lookups. No range patterns, no view patterns (use guards), no type-only tests other than class patterns.

## 8. Expressions and control flow

```python
if a: ...
elif b: ...
else: ...

x = "yes" if ok else "no"            # conditional expression (right-associative)

while cond:
    if skip: continue
    if done: break
else:                                # runs if the loop ended without break
    ...

for i, item in enumerate(items):     # iterates any iterable (calls iter(), then next())
    ...
else: ...                            # for...else, same rule as while
for k, v in d.items(): ...
for a, b in zip(xs, ys, strict=True): ...   # strict= (3.10)

pass                                 # empty statement; `...` is also used as a placeholder body
```

```python
[x * 2 for x in xs if x > 0]                       # list comprehension
{x % 3 for x in xs}                                # set comprehension
{k: v for k, v in pairs if v}                      # dict comprehension
(x * x for x in xs)                                # generator expression (lazy)
sum(x * x for x in xs)                             # sole argument: parentheses can be shared
[(i, j) for i in range(3) for j in range(i)]       # nested clauses, left to right
[y for x in xs if (y := f(x)) is not None]         # walrus in the condition (3.8)
[*row for row in rows]; {**d for d in ds}          # unpacking comprehensions (3.15, PEP 798)
[await f(x) async for x in aiter_()]               # async comprehension (inside async def)
```

```python
with open(p) as f, lock: ...                       # context managers (§10, §11)
match command.split(): ...                         # §7
return x; return                                   # early return
raise ValueError("bad")                            # §10
```

No `do`/`while`, no `switch` (use `match` or dict dispatch), no labelled `break`, no block expressions, no `let ... in`; statements are not expressions (except the walrus). There is no do-notation; generators and `async`/`await` are the sequencing sugar.

## 9. Operators

Precedence from highest to lowest; all left-associative except `**` and the conditional expression (right). Comparisons chain: `a < b <= c` means `a < b and b <= c`, evaluating `b` once. **(real, expressions §6.17)**

| Operator | Description | Dunder (reflected, in-place) |
| --- | --- | --- |
| `(...)`, `[...]`, `{k: v}`, `{...}` | Binding/parenthesized expression, list, dict, set display | |
| `x[i]`, `x[i:j]`, `x(args)`, `x.attr` | Subscription and slicing, call, attribute reference | `__getitem__`, `__call__`, `__getattr__`/`__getattribute__` |
| `await x` | Await expression | `__await__` |
| `**` | Exponentiation (`-1**2 == -1`, `2**-1 == 0.5`) | `__pow__` (`__rpow__`, `__ipow__`) |
| `+x`, `-x`, `~x` | Unary plus, minus, bitwise NOT | `__pos__`, `__neg__`, `__invert__` |
| `*`, `@`, `/`, `//`, `%` | Multiply, matrix multiply (3.5), true divide, floor divide, remainder / `%`-formatting | `__mul__`, `__matmul__`, `__truediv__`, `__floordiv__`, `__mod__` (+ `__r*__`, `__i*__`) |
| `+`, `-` | Add, subtract | `__add__`, `__sub__` |
| `<<`, `>>` | Shifts | `__lshift__`, `__rshift__` |
| `&` | Bitwise AND (dataframe "and") | `__and__` |
| `^` | Bitwise XOR | `__xor__` |
| `\|` | Bitwise OR (dataframe "or"; type union; dict merge) | `__or__` |
| `in`, `not in`, `is`, `is not`, `<`, `<=`, `>`, `>=`, `!=`, `==` | Comparisons, membership, identity | `__contains__`, `__lt__`, `__le__`, `__gt__`, `__ge__`, `__ne__`, `__eq__`; `is` has no hook |
| `not x` | Boolean NOT | via `__bool__` / `__len__` |
| `and` | Boolean AND (returns an operand) | none (short-circuits via `__bool__`) |
| `or` | Boolean OR (returns an operand) | none |
| `if` – `else` | Conditional expression | |
| `lambda` | Lambda expression | |
| `:=` | Assignment expression | |

```python
divmod(7, 2); abs(x); round(x, 2); len(x); hash(x); iter(x); next(it); reversed(x); format(x, spec)
# builtins that dispatch to __divmod__, __abs__, __round__, __len__, __hash__, __iter__, __next__,
# __reversed__, __format__; int(x)/float(x)/complex(x)/bool(x)/bytes(x)/str(x)/repr(x) likewise
a == b      # if a.__eq__(b) returns NotImplemented, Python tries b.__eq__(a), then falls back to `is`
x + y       # x.__add__(y), then y.__radd__(x) if that returns NotImplemented;
            # the reflected method goes first if type(y) is a subclass of type(x) that overrides it
```

No user-defined operator symbols and no fixity declarations; only the existing operators can be overloaded. `and`, `or`, `not`, `is`, `=` and `:=` cannot be overloaded.

## 10. Errors

```python
raise ValueError(f"bad value: {v!r}")         # raise an instance (or a class: raise KeyError)
raise RuntimeError("wrap") from err           # explicit chaining: sets __cause__
raise RuntimeError("hide") from None          # suppress the implicit __context__
raise                                         # re-raise the active exception (inside except)

try:
    risky()
except (KeyError, IndexError) as e:           # tuple of types, with a binding
    e.add_note("while loading config")        # notes (3.11)
    raise
except TimeoutError, ConnectionError:         # unparenthesized list without `as` (3.14, PEP 758)
    retry()
except Exception:                             # bare `except:` catches BaseException too
    log.exception("failed")
else:                                         # runs only if no exception
    commit()
finally:                                      # always runs; return/break/continue here: SyntaxWarning (3.14)
    cleanup()
```

```python
try:                                          # exception groups (3.11, PEP 654)
    raise ExceptionGroup("many", [ValueError(1), TypeError(2)])
except* ValueError as eg:                     # handles the ValueErrors; eg is an ExceptionGroup
    ...
except* TypeError:                            # several except* clauses may run; can't mix with except
    ...

class AppError(Exception):                    # custom errors subclass Exception
    def __init__(self, code: int): super().__init__(f"code {code}"); self.code = code

assert x > 0, "x must be positive"            # removed under python -O (__debug__ is False)
with contextlib.suppress(FileNotFoundError):  # a context manager that swallows an error
    os.remove(p)
warnings.warn("old", DeprecationWarning, stacklevel=2)
```

There is no `Result`/`Option` sugar (`?`, `!`): errors are exceptions, absence is `None`, and checkers narrow `x | None` after `if x is not None`. `finally` and `with` are the `defer` equivalents.

## 11. Effects, async and concurrency

No effect declarations or handlers. Generators and coroutines are the suspension forms. **(sketch)**

```python
def countdown(n):
    while n: yield n; n -= 1          # generator; also it.send(v), it.throw(exc), it.close()

async def fetch(session, url):        # coroutine function (3.5)
    async with session.get(url) as r: # async context manager: __aenter__/__aexit__
        return await r.text()         # await an awaitable (__await__)

async def ticks():                    # async generator (3.6)
    for i in range(3):
        yield i
        await asyncio.sleep(1)

async def main():
    async for t in ticks(): ...       # async iteration: __aiter__/__anext__
    async with asyncio.TaskGroup() as tg:          # structured concurrency (3.11)
        a = tg.create_task(fetch(s, "https://a"))
        b = tg.create_task(fetch(s, "https://b"))
    async with asyncio.timeout(10): ...            # cancellation by deadline (3.11)
    results = await asyncio.gather(*coros, return_exceptions=True)

asyncio.run(main())                   # the event loop is a library, not syntax
```

```python
# cancellation is an exception delivered at the next await
try:
    await work()
except asyncio.CancelledError:
    await cleanup(); raise            # re-raise, or TaskGroup/timeout break

# threads, processes, subinterpreters: library APIs
threading.Thread(target=f, args=(x,)).start()
with concurrent.futures.ThreadPoolExecutor() as ex: list(ex.map(f, xs))
interp = concurrent.interpreters.create()          # 3.14 (PEP 734)
queue.Queue(); asyncio.Queue()                     # channels are queue objects
var = contextvars.ContextVar("request_id")         # task-local / thread-local context
```

Parallel threads need the free-threaded build (`python3.14t`, supported since 3.14); see [runtime](runtime.md#the-gil-and-free-threading). There are no actors or channels in the language.

## 12. Ownership and memory syntax

None. Every value is a reference-counted heap object; assignment copies references, never values. The memory-relevant syntax is:

```python
del x                           # unbinds a name; the object is freed when its count reaches zero
with open(p) as f: ...          # deterministic release of a resource (not memory)
class P:
    __slots__ = ("x", "y")      # fixed layout, no per-instance __dict__
r = weakref.ref(obj)            # non-owning reference; r() returns None once obj is gone
m = memoryview(buf)[16:]        # zero-copy view; buffer protocol (__buffer__/__release_buffer__, 3.12, PEP 688)
copy.copy(x); copy.deepcopy(x)  # explicit copies; copy.replace(obj, x=1) (3.13, __replace__)
ctypes.pointer(ctypes.c_int(1)) # raw pointers only through ctypes/cffi
```

No borrows, lifetimes, move semantics, linear types or unsafe blocks; see [memory](memory.md).

## 13. Modules and visibility

```python
import os                                  # module object bound to `os`
import os.path as osp                      # dotted module, alias
from collections import OrderedDict, deque as dq
from typing import (Any,                   # parenthesized list may span lines
                    Protocol)
from . import sibling                      # relative imports (inside a package)
from ..pkg.mod import name
from module import *                       # star import: module scope only; honours __all__
lazy import json                           # 3.15 (PEP 810): loaded on first use; module scope only
lazy from pathlib import Path              # not allowed inside def/class/try, nor with *
from __future__ import annotations         # future statement: must come first (to be deprecated, PEP 749)
import importlib; importlib.import_module("pkg.mod")   # dynamic import
```

```python
# file layout: a module is a .py file; a package is a directory (with __init__.py,
# or without it as a namespace package)
__all__ = ["public_fn", "PublicClass"]     # names exported by `from m import *` (and by convention)
_internal = 1                              # leading underscore: private by convention only
def __getattr__(name): ...                 # module-level __getattr__/__dir__ (3.7, PEP 562)
__lazy_modules__ = ["json"]                # 3.15: names imports to treat as lazy, without the keyword
if TYPE_CHECKING:                          # imports only checkers see
    from heavy import Model
if __name__ == "__main__":                 # script entry point
    main()
```

There are no access modifiers. Visibility is convention (`_x`), name mangling (`__x` in classes), `__all__`, and checker rules (`Final`, `@final`). Distribution packages are declared in `pyproject.toml`, outside the language.

## 14. Metaprogramming syntax

```python
@functools.cache                              # decorator: f = functools.cache(f) after def
@app.route("/users/<id>", methods=["GET"])    # decorator expression with arguments
@buttons[0].clicked.connect                   # any expression since 3.9 (PEP 614)
def handler(): ...

@dataclass                                    # class decorator
class C: ...

class Meta(type):                             # metaclass: controls class creation
    def __new__(mcs, name, bases, ns, **kw): return super().__new__(mcs, name, bases, ns)
    @classmethod
    def __prepare__(mcs, name, bases, **kw): return {}      # namespace the body runs in
class Model(metaclass=Meta): ...

class Plugin:
    def __init_subclass__(cls, /, key: str, **kw):   # hook run for every subclass (3.6)
        super().__init_subclass__(**kw); REGISTRY[key] = cls
class CsvPlugin(Plugin, key="csv"): ...

class Field:                                  # descriptor: owns attribute access on another class
    def __set_name__(self, owner, name): self.name = name        # 3.6
    def __get__(self, obj, owner=None): ...
    def __set__(self, obj, value): ...
```

```python
class Seq:
    def __class_getitem__(cls, item): ...     # Seq[int] on the class (3.7); typing generics use it
type(name, bases, ns)                         # create a class dynamically
eval("1 + 2"); exec("x = 1", ns)              # run source at run time
compile(src, "<file>", "exec")                # source or AST to a code object
tree = ast.parse("a[1:2]"); ast.unparse(tree) # syntax trees as objects
inspect.signature(f); inspect.getsource(f); f.__code__; f.__closure__
annotationlib.get_annotations(f, format=Format.FORWARDREF)   # 3.14 (PEP 649/749)
```

```python
@overload                                     # typing directives as decorators
def get(k: str) -> str: ...
@overload
def get(k: int) -> bytes: ...
def get(k): ...
# other decorators read by checkers: @typing.override (3.12), @typing.final (3.8), @warnings.deprecated("use g") (3.13)
@typing.dataclass_transform(kw_only_default=True)    # tell checkers a class synthesizes __init__ (3.11)
x = cast(int, y); reveal_type(x); assert_type(x, int)  # checker directives (no-ops at run time)
# type: ignore[attr-defined]   # pyright: strict   # mypy: disable-error-code="..."   (comment pragmas)
```

No macros, quasiquotes or compile-time evaluation; metaprogramming happens at import and run time ([metaprogramming](metaprogramming.md)).

## 15. Specification and proof syntax

None in the language. The nearest forms:

```python
assert invariant(x), "message"          # run-time check, stripped by -O
def area(r: float) -> float:
    """
    >>> area(1.0)                        # doctest: examples in docstrings, run by `python -m doctest`
    3.141592653589793
    """
    return math.pi * r * r
def check(c: Color) -> int:
    match c:
        case Color.RED: return 1
        case _: assert_never(c)          # checker: exhaustiveness (typing.assert_never, 3.11)
def test_area():                         # pytest: plain functions named test_*, bare assert
    assert area(2) == pytest.approx(12.566, rel=1e-3)
```

Contracts, refinements and property tests are libraries (`icontract`, `deal`, `hypothesis` with `@given(st.integers())`); pandera and jaxtyping check frame schemas and array shapes at run time ([type-system](type-system.md#how-dataframe-and-array-libraries-type-columns)).

## 16. Foreign interface

No `extern` syntax; foreign code is reached through libraries or compiled extension modules. **(sketch)**

```python
import ctypes                                         # stdlib: load a shared library, declare signatures
libc = ctypes.CDLL("libc.so.6")
libc.strlen.argtypes = [ctypes.c_char_p]; libc.strlen.restype = ctypes.c_size_t
libc.strlen(b"hello")                                 # 5

from cffi import FFI                                  # third-party: C declarations as a string
ffi = FFI(); ffi.cdef("int printf(const char *format, ...);")
C = ffi.dlopen(None); C.printf(b"hi %d\n", ffi.cast("int", 3))
```

```c
/* a C extension module: the C API (PyObject*, reference counts by hand) */
static PyObject *add(PyObject *self, PyObject *args) {
    long a, b;
    if (!PyArg_ParseTuple(args, "ll", &a, &b)) return NULL;
    return PyLong_FromLong(a + b);
}
static PyMethodDef methods[] = {{"add", add, METH_VARARGS, "add"}, {NULL, NULL, 0, NULL}};
static struct PyModuleDef mod = {PyModuleDef_HEAD_INIT, "fast", NULL, -1, methods};
PyMODINIT_FUNC PyInit_fast(void) { return PyModule_Create(&mod); }
```

Data crosses without copies through the buffer protocol, `__array__`/`__array_interface__` (NumPy), `__dlpack__` (tensors) and `__arrow_c_stream__`/`__arrow_c_array__` (Arrow PyCapsules); see [memory](memory.md#arrow-and-polars-immutable-buffers-explicit-release-at-the-boundary). Rust (PyO3), C++ (pybind11, nanobind) and Cython are separate toolchains. In Pyodide, `from js import fetch` imports JavaScript objects.

## 17. Slicing, indexing and the data-model hooks libraries overload

### 17.1 The grammar of a subscript

```text
subscription:     primary '[' subscript ']'
subscript:        single_subscript | tuple_subscript
single_subscript: proper_slice | assignment_expression
proper_slice:     [expression] ":" [expression] [ ":" [expression] ]
tuple_subscript:  ','.(single_subscript | starred_expression)+ [',']
```

**(real, expressions §6.3.2)**. Every key is built from three node kinds: plain values, `slice(start, stop, step)` objects, and tuples of those; `...` is the `Ellipsis` object.

```python
a[i]                 # key i
a[i:j]; a[i:]; a[:j]; a[:]; a[::k]; a[i:j:k]   # key slice(i, j, None) ... slice(i, j, k); missing parts are None
a[-1]; a[::-1]       # negatives count from the end; step -1 reverses
a[i, j]              # key (i, j): a tuple, not two arguments
a[i:j, k]            # key (slice(i, j, None), k)
a[i,]                # key (i,)
a[...]; a[..., 0]    # key Ellipsis; (Ellipsis, 0)
a[*idx]; a[1, *idx]  # starred subscripts (3.11, PEP 646): key is a tuple
a[x := 3]            # walrus without parentheses in a single subscript (3.10)
a[i:j] = [1, 2, 3]   # slice assignment: may change the length of a list
del a[::2]           # slice deletion
```

Built-in sequences take `start:stop:step` with stop exclusive, clamp out-of-range bounds, and accept only integers (or objects with `__index__`); `slice.indices(len)` normalizes a slice for custom containers. `slice` is generic in annotations since 3.15 (`slice[int]`).

### 17.2 The hooks

```python
class Grid:
    def __getitem__(self, key): ...           # x[key]
    def __setitem__(self, key, value): ...    # x[key] = value   (also x[key] op= value: get, then set)
    def __delitem__(self, key): ...           # del x[key]
    def __missing__(self, key): ...           # dict subclasses: called by dict.__getitem__ on a miss
    def __class_getitem__(cls, key): ...      # Grid[int] when Grid is a class (a metaclass __getitem__ wins)
    def __len__(self): ...; def __iter__(self): ...; def __contains__(self, x): ...; def __reversed__(self): ...
    def __index__(self): ...                  # "I am an integer": usable as a list index or slice bound
    def __getattr__(self, name): ...          # df.age: called only when normal lookup fails
    def __bool__(self): ...                   # raising here is how pandas forbids `if series:`
```

```python
# the operator protocol libraries use for elementwise logic and arithmetic
mask = (a > 3) & ~(b == 0) | c.isin([1, 2])   # __gt__ __eq__ __invert__ __and__ __or__: parenthesize!
A @ B                                         # __matmul__: matrix product (NumPy, PyTorch, JAX)
x[mask] += 1                                  # __getitem__, __iadd__/__add__, __setitem__
```

### 17.3 NumPy

**(real, NumPy "Indexing on ndarrays", abridged; `np.s_`/`np.r_` lines are sketches of the documented index-trick objects)**

```python
x = np.arange(35).reshape(5, 7)
x[1, 2]; x[1][2]                     # same element; the first is one call
x[1:4, ::2]                          # basic indexing: a VIEW, shape (3, 4)
x[..., 0]                            # Ellipsis: as many ':' as needed (at most one ...)
x[:, np.newaxis, :]                  # np.newaxis is None: insert an axis -> (5, 1, 7)
x[np.array([0, 2, 4]), np.array([0, 1, 2])]   # advanced (integer arrays): pointwise, a COPY
x[np.ix_([0, 3], [0, 2])]            # outer-product selection: shape (2, 2)
x[x > 20]                            # boolean mask: 1-D copy
x[1:3, [0, 2]]                       # mixed basic + advanced
x[(1, 2, 3),]                        # advanced (tuple inside a tuple) != x[(1, 2, 3)] == x[1, 2, 3]
rec["field"]                         # structured arrays: field name, a view
x[x > 20] = 0                        # masked assignment
x[[1, 1, 3]] += 1                    # repeated indices increment once
np.s_[::2, 1:]                       # (slice(None, None, 2), slice(1, None, None)): build a key
np.r_[1:4, 0, [7, 8]]                # array([1, 2, 3, 0, 7, 8]): __getitem__ used as a concatenation DSL
np.mgrid[0:1:5j]                     # complex step = number of points (here 5)
```

Array protocols a class can implement to work with NumPy functions: `__array__`, `__array_ufunc__` (override ufuncs like `np.add`), `__array_function__` (override `np.concatenate` etc.), `__array_namespace__` (Array API standard).

### 17.4 pandas

**(real, pandas "Indexing and selecting data" and "MultiIndex / advanced indexing", abridged)**

```python
df["A"]                     # column -> Series
df[["A", "B"]]              # list of labels -> DataFrame
df.A                        # attribute access to a column (if the name is a valid identifier and free)
df[:3]                      # slice -> ROWS
df[df["A"] > 0]             # boolean Series -> rows
df.loc["a":"f"]             # label-based; slice end INCLUSIVE
df.loc[:, "A":"C"]          # all rows, columns A..C
df.loc[df.A > 0, ["B", "C"]]# mask on rows, labels on columns
df.loc[lambda d: d.A > 0]   # callable key
df.iloc[1:5, 2:4]           # position-based; end exclusive
df.iloc[[0, 2], [1]]        # lists of positions
df.at["r1", "A"]; df.iat[0, 0]       # fast scalar access
s.loc[10:50:5]              # start/stop are labels, step is positional
idx = pd.IndexSlice
dfmi.loc[idx[:, :, ["C1", "C3"]], idx[:, "foo"]]   # MultiIndex slicing (IndexSlice builds the key)
dfmi.loc[("bar", "two"), "A"]                      # tuple key = one MultiIndex label
df.query("a < b < c and color == 'red'")            # string DSL (chained comparisons work here)
df.loc[pd.col("speed") > 105]                       # pandas 3.0: deferred column expression
df.assign(C=pd.col("A") + pd.col("B"))
df.loc[df.A > 0, "B"] = 1   # assignment: one .loc call (chained df["B"][mask] = 1 never works under CoW)
```

### 17.5 Polars

**(real, Polars user guide and `DataFrame.__getitem__` docs, abridged)**

```python
import polars as pl
import polars.selectors as cs
df["a"]; df[0:2, ["a", "c"]]          # eager __getitem__ still works
df[:, "a":"c"]                        # column range by position, INCLUSIVE
df.select("a", pl.col("b") * 2, c=pl.col("a") + pl.col("b"))   # contexts take expressions
df.filter(pl.col("height") > 1.7, pl.col("born").is_between(a, b))   # several predicates: AND
df.with_columns((pl.col("w") / pl.col("h") ** 2).alias("bmi"))
df.group_by("region").agg(pl.col("x").mean(), pl.len())
pl.col("price", "^.*_high$")          # several names; a regex in ^...$
pl.col(pl.Float64); pl.all().exclude("id")
cs.string() | cs.ends_with("_high"); ~cs.numeric()   # selectors: set algebra over columns
pl.when(pl.col("x") > 0).then(1).otherwise(-1)       # conditional expression
df.lazy().filter(...).collect()       # LazyFrame: plan, optimize, execute
```

### 17.6 xarray and others

```python
da.isel(space=0, time=slice(None, 2))           # by dimension name and position   (real, xarray docs)
da.sel(time=slice("2000-01-01", "2000-01-02"))  # by dimension name and label (inclusive)
da[dict(space=0)] = 0                           # dict key: by name
da.loc["2000-01-01":, "IA"]                     # label-based, by position of dimensions
t[:, None, ::2]; t[..., -1]                     # PyTorch tensors follow NumPy's basic rules   (sketch)
Float[Tensor, "batch c"]; DataFrame[Schema]; Annotated[int, Gt(0)]   # __class_getitem__ as schema syntax
```

## 18. A complete file

**(sketch)** A small typed inventory module: types, dataclasses, a protocol, a generic, `match`, comprehensions, async, error handling, and slicing.

```python
"""Inventory: load items, price them, and report low stock."""
import asyncio
import json
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Literal, Protocol, Self

type Sku = str
type Report = dict[Sku, tuple[int, float]]

class Kind(StrEnum):
    TOOL = "tool"
    PART = "part"

@dataclass(frozen=True, slots=True)
class Item:
    sku: Sku
    kind: Kind
    qty: int
    price: float
    tags: tuple[str, ...] = field(default=())

    @classmethod
    def parse(cls, raw: dict[str, object]) -> Self:
        match raw:
            case {"sku": str(sku), "kind": "tool" | "part" as k, "qty": int(q), "price": int() | float() as p}:
                return cls(sku, Kind(k), q, float(p), tuple(raw.get("tags", ())))
            case _:
                raise ValueError(f"bad item: {raw!r}")

class Pricer(Protocol):
    def __call__(self, item: Item, /) -> float: ...

def window[T](xs: list[T], size: int) -> Iterator[list[T]]:
    for i in range(0, len(xs), size):
        yield xs[i : i + size]                      # slice: stop past the end is clamped

def report(items: Iterable[Item], price: Pricer, *, below: int = 5) -> Report:
    return {it.sku: (it.qty, round(price(it), 2)) for it in items if it.qty < below}

async def load(path: Path) -> list[Item]:
    text = await asyncio.to_thread(path.read_text)  # blocking read off the event loop
    try:
        rows = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError(f"{path}: invalid JSON") from e
    return [Item.parse(r) for r in rows]

async def main(paths: list[Path], mode: Literal["all", "tools"] = "all") -> None:
    async with asyncio.TaskGroup() as tg:
        tasks = [tg.create_task(load(p)) for p in paths]
    items = [*t.result() for t in tasks]                         # 3.15 unpacking comprehension
    if mode == "tools":
        items = [i for i in items if i.kind is Kind.TOOL]
    vat: Pricer = lambda it: it.price * 1.2
    for batch in window(sorted(items, key=lambda i: i.qty), 10):
        print(report(batch, vat))
    print(items[::-1][:3])                                       # last three, reversed

if __name__ == "__main__":
    asyncio.run(main([Path("a.json"), Path("b.json")]))
```

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| 3.8 | Walrus `:=` (PEP 572); positional-only `/` (PEP 570); f-string `=` debug specifier |
| 3.9 | PEG parser; any expression as a decorator (PEP 614); builtin generics `list[int]` (PEP 585); `dict \|` merge |
| 3.10 | `match` (PEP 634); parenthesized context managers; `X \| Y` unions (PEP 604); `TypeAlias`, `ParamSpec` |
| 3.11 | `except*` and exception groups (PEP 654); starred subscripts and `*args: *Ts` (PEP 646); `Self`, `LiteralString`, `Required`/`NotRequired` |
| 3.12 | Type parameter syntax and `type` statement (PEP 695); f-string formalization, nesting and reused quotes (PEP 701); `@override`; invalid escapes become `SyntaxWarning` |
| 3.13 | Type parameter defaults (PEP 696); `TypeIs`, `ReadOnly`, `@deprecated`; `locals()` snapshot semantics (PEP 667) |
| 3.14 | t-strings (PEP 750); deferred annotations (PEP 649/749); `except A, B:` without parentheses (PEP 758); `SyntaxWarning` for `return`/`break`/`continue` in `finally` (PEP 765) |
| 3.15 | `lazy import` soft keyword (PEP 810); `*`/`**` unpacking in comprehensions (PEP 798); unary `+` in literal patterns; `frozendict` and `sentinel` builtins; `TypeForm` (PEP 747); closed `TypedDict` (PEP 728); generic `slice` |

Deprecated or on the way out:

```python
from __future__ import annotations   # superseded by 3.14's lazy annotations; to be deprecated, not before 3.13's EOL
~True                                # deprecated since 3.12; "will raise an error in Python 3.16"
"\d"                                 # invalid escape: SyntaxWarning since 3.12, a SyntaxError "in a future version"
"\777"                               # octal escape > 0o377: SyntaxWarning since 3.12
NamedTuple("P", x=int)               # keyword form removed in 3.15
```

Build- and run-time switches that change behaviour, not syntax: the free-threaded build (`python3.14t`, `PYTHON_GIL`), the JIT (`PYTHON_JIT`), lazy-import mode (`-X lazy_imports=all|normal`, `PYTHON_LAZY_IMPORTS`). Draft PEPs with new syntax or semantics (PEP 764 inline `TypedDict[{...}]`, PEP 805, PEP 795) are not part of 3.15. The AST and bytecode change every release ([metaprogramming](metaprogramming.md#code-objects-and-dis)).

## Sources

Read for this page, 2026-12-20:

- Python 3.15 Language Reference: [Lexical analysis](https://docs.python.org/3.15/reference/lexical_analysis.html) (keywords, soft keywords, literals, escapes, f- and t-strings, operators and delimiters), [Expressions](https://docs.python.org/3.15/reference/expressions.html) (displays, comprehensions including PEP 798, subscriptions and slicings, comparisons, conditional, lambda, assignment expressions, expression lists, operator precedence §6.17), [Simple statements](https://docs.python.org/3.15/reference/simple_stmts.html) (assignment forms, `raise`, `import` with `lazy`, future statements, `global`, `nonlocal`, `type`), [Compound statements](https://docs.python.org/3.15/reference/compound_stmts.html) (`try`/`except*`, `with`, `match` and every pattern, function and class definitions, coroutines, type parameter lists)
- [What's New in Python 3.15](https://docs.python.org/3.15/whatsnew/3.15.html) (first 100k characters: PEP 810, PEP 798, unary plus in patterns, `frozendict`, `sentinel`)
- From the folder's research (see [assessment](assessment.md#sources), [type-system](type-system.md#sources), [metaprogramming](metaprogramming.md#sources), [memory](memory.md#sources), [runtime](runtime.md#sources)): the data model, typing spec, What's New 3.13/3.14, NumPy indexing, pandas indexing and Copy-on-Write, Polars expressions and `__getitem__`, xarray indexing, asyncio tasks, the buffer and Arrow interfaces

Not verified for this page (written from documented forms or general knowledge): the full PEG grammar file itself (the chapter grammars above were used); NumPy `np.s_`/`np.r_`/`np.mgrid` outputs; pandas `IndexSlice` and tuple-key examples beyond their documented shape; xarray `.loc` positional form; the cffi and C-extension snippets; Pyodide's `from js import`; `contextlib.suppress`, `copy.replace` and `warnings.deprecated` details; the 3.8–3.11 rows of the version table (from release notes known before this research, not re-read).
