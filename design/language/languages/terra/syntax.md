# Terra: syntax

This describes Terra 1.2.2 (2026-08-14; repository HEAD 97e1791, 2026-08-18) and the LuaJIT 2.1 dialect of Lua 5.1 that hosts it. It was checked against the [Getting Started guide](https://terralang.org/getting-started.html), the [API reference](https://terralang.org/api.html) and [Terra for C++ programmers](https://terralang.org/terraforcpp.html) (all generated from `docs/` in the repository), and against the lexer and parser themselves (`src/llex.cpp`, `src/lparser.cpp`), the type checker (`src/terralib.lua`) and the test suite (`tests/`). Terra has no separate grammar document; where this page quotes grammar it is the parser's own comments.

Labels: **(real)** is copied or lightly abridged from the docs, tests or compiler source (cited); **(sketch)** is composed for this page from documented forms; **(source)** marks a rule read from the compiler source but not stated in the docs; **(unverified)** marks something that could not be confirmed. Nothing was run. The tour is on [overview](overview.md).

A `.t` file is a Lua program with Terra extensions. **Part I** covers the Terra language (the object language, plus the meta-programming forms). **Part II** covers the Lua a Terra programmer needs.

---

# Part I: Terra

## 1. Lexical structure

### Comments and whitespace

```lua
-- line comment (same as Lua)
--[[ block comment ]]
--[==[ block comment with level, may contain ]] ]==]
```

There are no doc comments. Whitespace is insignificant and statements need no separator; `;` is allowed anywhere between statements. **(real, `docs/getting-started.md`)**

```lua
terra myfn()
    var a : int, b : double = 3, 4.5 var c : double, d = 3, 4.5
end
terra myfn()
    var a : int, b : double = 3, 4.5; var c : double, d = 3, 4.5
end
```

One layout rule exists, inherited from Lua and applied to Terra too **(source, `lparser.cpp` `issplitprimary`)**: a `(`, `[`, `` ` `` or `quote` at the start of a new line begins a new statement rather than continuing a call or index on the previous line. In Terra code this is what lets a statement start with an escape:

```lua
terra f()
    foo()
    [ generated_stmts ]     -- a statement escape, not foo()[...]
end
```

### Identifiers

Letters, digits and `_`, not starting with a digit (Lua's rule). Naming conventions in the docs: lower-case functions and variables, capitalized struct names, `__name` for metamethods. Any identifier position in Terra can instead be an escape `[luaexpr]` yielding a symbol (or, for fields, methods and labels, a string); see [§14](#14-metaprogramming-syntax).

### Keywords

The complete reserved-word list of the Terra lexer (`luaX_tokens`, `src/llex.cpp`) **(real)**:

```
-- Lua 5.1 keywords (reserved everywhere in a .t file)
and  break  do  else  elseif  end  false  for  function  goto  if  in
local  nil  not  or  repeat  return  then  true  until  while

-- added by Terra (reserved everywhere in a .t file, also in Lua code)
terra  var  struct  union  switch  case  quote  import  defer  escape
```

Not keywords, though they look like syntax: `emit` (a Lua function bound inside `escape` blocks), `self` (an implicit parameter of methods), `macro`, `symbol`, `label`, `global`, `constant`, `sizeof`, `array`, `arrayof`, `vector`, `vectorof`, `tuple`, `terralib`, and every type name (`int`, `double`, `rawstring`, …): all are ordinary Lua globals installed by Terra (`src/terralib.lua`). Language extensions (§17) add their own entry-point and keyword tokens inside the scope of an `import`.

Where each keyword is allowed **(source, `check_terra` / `check_no_terra`)**:

| Only in Terra code | Only in Lua code |
| --- | --- |
| `var`, `switch`, `case`, `escape`, `[e]` escapes, `::label::`, `@`, `<<`, `>>` | `function`, `local`, `terra`, `struct`, `` ` ``, `quote`, `import`, `#` |

### Tokens

```
+  -  *  /  %  ^  ==  ~=  <  <=  >  >=  =  <<  >>  &  @  #
(  )  {  }  [  ]  ;  :  ::  ,  .  ..  ...  ->  `
```

`->` (function-pointer types), `<<`, `>>`, `&`, `@` and `` ` `` are Terra additions to Lua's token set.

## 2. Literals

### Numbers

**(real, `docs/getting-started.md`, `docs/api.md` token types)**

```lua
3          -- int (int32)
3.         -- double: a decimal point always makes a float in Terra code
3.0        -- double
3.f        -- float (suffix f on a non-hex literal)
1.5f       -- float
3U         -- uint (uint32)
3LL        -- int64
3ULL       -- uint64
1e10       -- double
0xff       -- int, hexadecimal (tests/hexf.t)
0x1p4      -- double, hexadecimal float (exponent 'p')
```

Also accepted by the lexer (`lj_strscan.c` with C-style suffixes) **(source)**: `3L` (int64 on 64-bit hosts), `3UL`/`3LU`, `3LLU`, and C octal for a leading zero (`017` is 15). There are no digit separators, no binary literals and no imaginary literals in Terra code. A literal that does not fit `int` must carry a suffix.

### Strings

```lua
"a string"                     -- rawstring (&int8), NUL-terminated
'single quotes too'
[[ a multi-line
   long string ]]              -- no escapes processed
[==[ long string, level 2 ]==]
"tab\tnewline\n bell\a hex\x41 decimal\065 quote\" backslash\\"
"line one \z
     line two"                 -- \z skips following whitespace
```

Escapes (complete, `llex.cpp`): `\a \b \f \n \r \t \v \\ \" \'`, `\xHH`, `\ddd` (decimal, up to three digits), `\z`, and a backslash before a newline (inserts the newline). There is no `\u{…}`, no interpolation and no string type: a string literal is an `&int8` pointer to static data. String building happens in Lua at definition time: `[ "hello".." world" ]`.

### Other literals

```lua
true  false              -- bool
nil                      -- null pointer, converts to any pointer type (niltype)
{ 1, 2, 3 }              -- tuple(int,int,int)            (tuple constructor)
{ a = 3.0, b = 3 }       -- anonymous struct {a : double, b : int}
{}                       -- the empty tuple, unit value
Complex { 3, 4 }         -- a struct value from a constructor (§6)
array(1, 2, 3, 4)        -- int[4]
arrayof(int, 3, 4.5, 4)  -- int[3]; 4.5 converted to int
vector(1, 2, 3, 4)       -- vector(int,4)
vectorof(float, 1, 2, 3) -- vector(float,3)
```

**(real, `docs/getting-started.md`)** There are no char literals (use `("a"):byte()` in an escape, or a number), no maps, sets, ranges, regexes, byte strings, durations or symbols/atoms in the object language. Lua has its own literals (Part II).

## 3. Bindings and declarations

### Local variables: `var`

```lua
terra myfn()
    var a : int = 3                -- typed, initialized
    var b : double                 -- typed, undefined until assigned
    var c = 3.0                    -- type inferred: double
    var d : int, e : double = 3, 4.5
    var f : double, g = 3, 4.5     -- mixed annotation
    var x, y = returns2()          -- a trailing tuple spreads over several names
end
```

**(real, `docs/getting-started.md`)** All Terra variables are mutable; there is no `const`, `let` or `val`. Every variable must be declared before use (unlike Lua).

### Assignment

```lua
a = 4
a, b = b, a                 -- right side evaluated first: a swap
@p = 4                      -- store through a pointer
@a, @(a+1) = 1, 2
s.field = 1
arr[i] = 2
var a, b, c = 1, returns2() -- tuple from returns2() fills b and c
-- var a, b, c = returns2(), 1   -- error: returns2 is not the last element
```

**(real, `docs/getting-started.md`)** There are no compound assignments (`+=`), no `++`, and assignment is a statement, not an expression.

### Scope and shadowing

```lua
var a = 3.0
do
    var a = 4.0      -- shadows the outer a
end
-- a has value 3.0 now
```

**(real)** Blocks (`do … end`, loop bodies, branches) open scopes. A name not bound by Terra is looked up in the enclosing Lua scope at definition time (§14).

### Globals and constants (declared from Lua)

```lua
a = global(double, 3.0)                  -- a Terra global variable
local counter = global(int)              -- uninitialized
local g = global(3.0, "myname")          -- type inferred from init, debug name
local e = global(int, nil, "errno", true)-- extern: bound to an external symbol
terra myfn() a = a + 1 return a end
print(a:get())                           -- read from Lua

local PI = constant(double, 3.14159)     -- a compile-time constant
local tbl = constant(`array(1, 2, 3))    -- a constant initializer expression
```

**(real, `docs/api.md`, signature `global(type,[init,name,isextern,isconstant,addrspace])`)**

### Destructuring

Tuples destructure only positionally in `var` and assignment lists, as above. Fields can be spread with the built-in macros `unpackstruct(s)` / `unpacktuple(t)` **(source, `terralib.lua`)**:

```lua
var x, y = unpackstruct(point)     -- x = point.x, y = point.y (in field order)
```

## 4. Functions

### Definition forms

```lua
terra add(a : int, b : int) : int    -- explicit return type
    return a + b
end

terra add2(a : int, b : int)         -- return type inferred
    return a + b
end

local terra helper() end             -- local Lua variable
terra mytable.myfunction() end       -- stored into a Lua table field
terra Complex:add(rhs : Complex) : Complex   -- a method: self : &Complex is implicit
    return { self.real + rhs.real, self.imag + rhs.imag }
end

local f = terra(x : double) return x * 2 end  -- anonymous: a Lua expression

terra isodd :: uint32 -> bool        -- a declaration (no body), defined later
terra isodd(n : uint32) : bool ... end
```

**(real, `docs/getting-started.md`, `docs/api.md`)** `terra foo() … end` is sugar for `foo = terra() … end`; `local terra foo` is `local foo; foo = terra …`. A method definition `terra T:m(…)` is `terra T.methods.m(self : &T, …)`.

Functions are type-checked when defined. A run of `terra`/`struct` definitions with no Lua statement between them is one group, so these can refer to each other (mutual recursion); otherwise declare first with `::`. Recursive functions need an explicit return type. **(real, `docs/getting-started.md`)**

```lua
terra iseven(n : uint32) : bool
    if n == 0 then return true else return isodd(n - 1) end
end
terra isodd(n : uint32) : bool          -- OK: same definition group
    if n == 0 then return false else return iseven(n - 1) end
end
```

### Parameters

```lua
terra f(a : int, b : &double, c : {int,int})   -- every parameter needs a type
terra g(first : int, [rest])                   -- escaped list of typed symbols (§14)
terra h([sym] : int)                           -- escaped parameter name
terra Log(prefix : rawstring, f : rawstring, ...) : int   -- C-style varargs (tests/vararg.t)
```

There are no named arguments, defaults or optional parameters (Lua generators produce variants instead). Varargs need at least one fixed parameter ("vararg functions must have at least one concrete parameter", `terralib.lua`) and are read with LLVM's `va_start` intrinsic. A trailing comma in a parameter list is accepted (`saxpy(…, Y : vector(float,3),)` in the docs).

### Returns

```lua
terra sort2(a : int, b : int) : {int,int} --the return type is optional
    if a < b then return a, b else return b, a end
end
terra zerorets() : {}       -- no void: return the empty tuple
end
var ab : {int,int} = sort2(4,3)        -- the multiple results as a tuple
var a : int, b : int = sort2(4,3)      -- or spread over variables
C.printf("%d %d\n", ab._0, ab._1)       -- tuple fields are _0, _1, …
```

**(real)** `return` must be the last statement of its block (Lua's rule, `statlist`).

### Calls, method calls, function pointers

```lua
f(1, 2)
f "literal"                   -- Lua call sugar works in Terra too: one string argument
f { 1, 2 }                    -- one table/constructor argument
obj:method(x)                 -- T.methods.method(&obj, x), resolved statically
ptr:method(x)                 -- auto-dereference, then the same rule
var fp : {int,int} -> int = add   -- function pointer type
fp(1, 2)
```

**(real, `docs/getting-started.md`)** `obj:m(…)` inserts one `&` if the method takes `&T`, and one `@` if `obj` is a pointer.

### Lambdas, closures, partial application, pipelines

None in the object language: a `terra` expression cannot appear inside Terra code ("nested terra functions cannot be nested in terra functions", parser). "Closures" are Lua functions returning Terra functions, with captured Lua values fixed at definition ([memory §7](memory.md#7-closures)):

```lua
local function makeAdder(k)
    return terra(x : int) : int return x + k end   -- k baked in as a constant
end
```

There is no pipeline operator and operators are not first-class functions; the `operator` macro applies one by name: `operator("+", a, b)` or `operator("__add", a, b)` **(source)**.

### Overloading

```lua
local addone = terralib.overloadedfunction("addone",
              { terra(a : int) return a + 1 end,
                terra(a : double) return a + 1 end })
addone:adddefinition(terra(a : float) return a + 1 end)
```

**(real, `docs/api.md`)** Overloaded functions cannot be called from Lua.

### Calling Lua from Terra

```lua
function luaadd(a, b) return a + b end
terraadd = terralib.cast({int,int} -> int, luaadd)  -- must be cast to a Terra function type
terra doit() return terraadd(3,4) end
```

**(real)** Calling an uncast Lua function from Terra is rejected ("lua object of type function not understood by terra code").

## 5. Types

Every type expression is a Lua expression evaluated at definition time. **(real, `docs/api.md`)**

```lua
-- primitives
int8  int16  int32  int64      uint8  uint16  uint32  uint64
int   uint                     -- aliases of int32 / uint32
long                           -- int64 (source)
float  double  bool
intptr  ptrdiff                -- uint64 / int64 (source)
rawstring                      -- &int8
opaque                         -- unknown layout; &opaque is void*
niltype                        -- the type of nil

&T                             -- pointer to T
terralib.types.pointer(T, as)  -- pointer in LLVM address space `as` (experimental)
T[N]                           -- array of N T (N a positive integer)
&int[3]                        -- pointer to an array of 3 int
(&int)[3]                      -- array of 3 pointers
vector(T, N)                   -- SIMD vector; T primitive
{int, double}                  -- tuple(int,double); also the multi-return type
tuple(int, double)             -- same type (tuples are interned)
{}                             -- unit (empty tuple)
{int,int} -> int               -- function pointer type
int -> int                     -- single parameter / result need no braces
{&int8, ...} -> int            -- vararg function type (sketch)
struct { real : float, imag : float }   -- an anonymous nominal struct type
```

Annotations follow `:` on variables, parameters, results and struct fields; any Lua expression returning a type can go there:

```lua
local function an_integer_expression() return int end
terra foo(a : an_integer_expression()) end

local number = int                 -- no typedef: Lua assignment
local int_ptr = &int               -- type expressions work in Lua code too
```

**(real, `docs/getting-started.md`)** Precedence of `->` sits at the comparison level and is right-associative (`priority[]` in `lparser.cpp`), so `int -> int -> int` is `int -> (int -> int)`.

Not present in the object language: generics and bounds, unions/intersections as types, literal/singleton types, optionals, enums, sums, newtypes, type-level operators, kinds, `const`, references. Each is built in Lua:

```lua
local Vec = terralib.memoize(function(T, N)   -- a "generic" with a type and a value parameter
    return struct { data : T[N] }
end)
var v : Vec(float, 3)
```

Type reflection is a Lua API on type objects: `T:isprimitive()`, `isintegral`, `isfloat`, `isarithmetic`, `islogical`, `canbeord`, `ispointer`, `isarray`, `isvector`, `isfunction`, `isstruct`, `ispointertostruct`, `ispointertofunction`, `isaggregate`, `isunit`, `iscomplete`, the `…orvector` variants, fields `.type`, `.N`, `.parameters`, `.returntype`, and `T:min()`, `T:max()` on numeric types **(real, `docs/api.md`; `min`/`max` source)**.

## 6. Data type declarations

### Structs

```lua
struct Complex { real : float; imag : float; }   -- fields separated by ; or , or nothing
struct Complex { real : float, imag : float }
local struct Point { x : int y : int }           -- local Lua variable

struct MyStruct {
    a : int; --unique memory
    union {
        b : double;  --memory for b and c overlap
        c : int;
    }
}

struct C                         -- declaration only (incomplete type)
struct A { b : &B }              -- A and B mutually recursive:
struct B { a : &A; c : &C }      --   same definition group, no Lua between
struct C { i : int }             -- defined later

local struct Vector(S.Object) {  -- decorator: a Lua expression called on the new type
    _data : &T;
    _size : uint64;
}

local T2 = struct { a : int }    -- anonymous struct expression
```

**(real, `docs/getting-started.md`, `docs/api.md`, `lib/std.t`)** Structs are nominal ("each call to `struct` creates a unique type"); tuples are structural. Unions appear only inside structs and are untagged. A struct name may be a table path (`struct a.b.c { … }`). Structs must be declared in Lua code, never inside Terra functions.

### Constructing values

```lua
var c : Complex                      -- uninitialized
var c = Complex { 3, 4 }             -- positional (a tuple cast to Complex)
var c = Complex { real = 3, imag = 1 }   -- named (an anonymous struct cast)
var c : Complex = { 1, 2 }           -- implicit conversion from a tuple
var b = { a = 3.0, b = 3 }           -- anonymous struct
var t : tuple(float, float)
```

**(real)** An anonymous struct converts to any struct with a superset of its fields.

### Methods and metamethods

```lua
terra Complex:add(rhs : Complex) : Complex ... end     -- sugar
Complex.methods.add = terra(self : &Complex, rhs : Complex) : Complex ... end  -- same
Complex.methods.static = terra(x : int) : Complex ... end  -- called as Complex.static(x)
Complex.metamethods.__add = terra(a : Complex, b : Complex) : Complex
    return { a.real + b.real, a.imag + b.imag }
end
```

The complete metamethod table, set on `T.metamethods` **(real, `docs/api.md`; the last row source only)**:

| Property | Kind | Purpose |
| --- | --- | --- |
| `__getentries(self)` | Lua fn | Compute the field list (`{field=, type=}`, `{name, type}`, or a nested List for a union) |
| `__staticinitialize(self)` | Lua fn | Runs once the type is complete (vtables, offsets) |
| `__getmethod(self, name)` | Lua fn | Resolve `obj:name()` / `T.name`; default `self.methods[name]` |
| `__methodmissing(name, obj, ...)` | macro | Fallback for unknown methods; returns a quote |
| `__entrymissing(name, obj)` | macro | Fallback for unknown fields; returns a quote |
| `__cast(from, to, exp)` | Lua fn | User conversions; `error()` means "not applicable" |
| `__for(iterable, body)` | Lua fn | Generate `for x in obj do` loops (**experimental**) |
| `__add __sub __mul __div __mod __unm __lt __le __gt __ge __eq __ne __and __or __not __xor __lshift __rshift` | Terra fn or macro | Operators |
| `__apply` | Terra fn or macro | `obj(args)` |
| `__select` | Terra fn or macro | `terralib.select(c, a, b)` |
| `__typename(self)` | Lua fn | Name in errors and `tostring` |
| `__setentry`, `__update`, `__luametatable` | — | Undocumented hooks found in `terralib.lua` |

```lua
struct Range { a : int; b : int }
Range.metamethods.__for = function(iter, body)
    return quote
        var it = iter
        for i = it.a, it.b do
            [body(i)]
        end
    end
end
```

**(real, `docs/api.md`)** The Lua API behind the sugar: `terralib.types.newstruct("name")`, `T.entries`, `T.methods`, `T.metamethods`, `T:getentries()`, `T:complete()`.

### Enums, ADTs, classes, traits, interfaces, objects, modules, deriving

None in the language. The documented substitutes are Lua: an enum is a table of constants ([type-system §5](type-system.md#5-unions-sums-and-literals-absent)), a class system is an exotype library ([metaprogramming §5](metaprogramming.md#class-systems-are-libraries)), deriving is a Lua function over `T:getentries()` ([metaprogramming §9](metaprogramming.md#9-deriving-code-from-types-a-serializer)). Separately, the bundled `asdl` library gives Lua (not Terra) algebraic data types (§17).

## 7. Patterns

Terra has no pattern matching. The only "patterns" are positional destructuring of tuples in `var` and assignment lists (§3), and `switch` over integral constants (§8). Lua has `string.match` patterns (Part II), which generators use on names (as in `__methodmissing`).

## 8. Expressions and control flow

```lua
if a or b and not c then          -- conditions must have type bool
    C.printf("then\n")
elseif c then
    C.printf("elseif\n")
else
    C.printf("else\n")
end

while a < 10 do a = a + 1 end

repeat
    a = a - 1
until a == 0                       -- the until condition sees the body's locals

for i = 0, 10 do ... end           -- 0..9: the upper bound is EXCLUSIVE (unlike Lua)
for i = 0, 10, 2 do ... end        -- step: 0, 2, 4, 6, 8
for i : int64 = 0, n do ... end    -- typed loop variable (sketch; vardecl accepts ': T')
for x in Range {0, 10} do ... end  -- iterator via __for (experimental)

do                                 -- a block: new scope
    var t = 1
end

break                              -- exits the innermost loop (no continue)

::loop::                           -- label
goto loop
local l = label()                  -- generated label (Lua)
terra yes() ::[l]:: goto l end     -- escaped label

switch expr do                     -- experimental; cases are compile-time constants
    case 1 then
        first_thing()
    case 2 then
        second_thing()
    end
else
    default_thing()
end

defer C.fclose(f)                  -- run a call at block exit (experimental, §10)
return a, b
```

**(real, `docs/getting-started.md`, `tests/switch.t`)** `switch` rules: no fall-through, no `break` needed (`break` leaves the enclosing loop); `case` must sit directly in a `switch` or in a `quote` later spliced into one ("duff's device is unsupported"); the final `case` may omit its `end` when an `else` follows. `goto` may not cross a `defer`'s scope.

### Conditional expression

```lua
var m = terralib.select(a < b, a, b)   -- evaluates BOTH arms; also works elementwise on vectors
```

There is no ternary operator and `if` is not an expression. A `quote … in e end` gives a statement-block that yields a value (§14), the closest thing to a block expression.

### Comprehensions, do-notation, `with`, pipelines

None. Loops are generated in Lua when needed.

## 9. Operators

Precedence, lowest to highest, from the parser's `priority[]` table (left, right binding power; right > left means right-associative) **(real, `src/lparser.cpp`)**:

| Level | Operators | Assoc. | In Terra |
| --- | --- | --- | --- |
| 1 | `or` | left | logical short-circuit on `bool`; bitwise OR on integers |
| 2 | `and` | left | logical short-circuit on `bool`; bitwise AND on integers |
| 3 | `<  >  <=  >=  ==  ~=` | left | comparison; `~=` is not-equal |
| 3 | `->` | right | function-pointer type constructor (type expressions) |
| 4 | `<<  >>` | left | shifts (Terra only) |
| 5 | `..` | right | not valid in Terra code (Lua concatenation) |
| 7 | `+  -` | left | arithmetic; pointer + integer, pointer − pointer (`ptrdiff`) |
| 8 | `*  /  %` | left | arithmetic |
| 9 | unary `-  not  &  @` | prefix | negate; logical/bitwise NOT; address-of; dereference |
| 10 | `^` | right | **XOR** on integers (Lua: exponent) |

Postfix (binding tightest): call `f(…)`, method `o:m(…)`, field `o.f` (auto-dereferences one pointer level), index `p[i]` (= `@(p+i)`), escaped field `o.[e]`, escaped method `o:[e](…)`. A cast is a call on a type: `[T](e)`, `[&int](p)`; inside Terra a type value must be escaped to be called: `[&T](C.malloc(…))`, while a plain name like `int` can be called directly (`int(x)`, sketch).

```lua
true and false --Lazily evaluated logical and
1 and 3        --Eagerly evaluated bitwise and
a[3]           --syntax sugar for @(a + 3)
pc.real        --sugar for (@pc).real
```

**(real)** Precedence "does not affect order of evaluation, which is undefined" (`docs/_terraforcpp.txt`). `#` is rejected in Terra code ("# operator not supported in Terra code."). There is no power operator, no `%` on floats is documented (unverified), no `?:`, no `++`, and no user-defined operator symbols: user types overload the fixed set through metamethods (§6). Vector types apply every arithmetic, comparison and bitwise operator elementwise, broadcasting scalars.

## 10. Errors

The object language has no exceptions, `try`, `throw`, `?` or `Result` sugar. **(real, `docs/_terraforcpp.txt`: "no exceptions, avoiding complexity")** Idioms:

```lua
terra parse(s : rawstring) : {bool, int}       -- (sketch) a status tuple
    if s == nil then return false, 0 end
    return true, C.atoi(s)
end

do
    var f = C.fopen("some_file.txt", "r")
    defer C.fclose(f)          -- runs on every exit of the block: end, return, break
    C.fprintf(f, "Hello defer\n")
end
```

`defer` takes one function call; its arguments are evaluated at the `defer`; deferred calls run in reverse order. Compile errors: `deferred statement must resolve to a function call`, `defer statements are not allowed in conditional expressions`, `goto crosses the scope of a deferred statement` (real strings, `terralib.lua`). Assertions and aborts are library code: `lib/std.t`'s `S.assert` macro, or `C.abort()`. At the meta level, generator failures are Lua `error(...)` calls, and `__cast` signals "not applicable" by raising.

## 11. Effects, async and concurrency

No effect declarations, handlers, async/await, generators, channels, actors or cancellation syntax. Concurrency is C library calls plus experimental atomic built-ins **(real, `docs/api.md`)**:

```lua
var i = 1
terralib.atomicrmw("add", &i, 20, {ordering = "acq_rel"})
terralib.cmpxchg(&i, 1, 4, {success_ordering = "acq_rel", failure_ordering = "monotonic"})
terralib.fence({ordering = "seq_cst"})
C.pthread_create(&thread0, nil, forkedFn, &args[0])   -- tests/pthreads.t
```

Resource scopes are `defer`. Lua coroutines exist at the meta level only (Part II).

## 12. Ownership and memory syntax

```lua
&x                          -- address-of
@p                          -- dereference (also an assignable l-value)
p[i]   p + i   p - q        -- indexing and pointer arithmetic
p.field  p:method()         -- auto-dereference
[&T](C.malloc(sizeof(T) * n))   -- allocation is a C call plus a cast
C.free(p)
sizeof(T)                   -- built-in macro
terralib.new(T, init)       -- Lua-side allocation, garbage-collected by LuaJIT
terralib.attrload(&i, { align = 1, isvolatile = true, nontemporal = true })
terralib.attrstore(&i, 5, { align = 4 })
```

**(real)** No move/copy/borrow markers, lifetimes, modes, quantities, linear types, `unsafe` blocks or `const`: every operation is unchecked. The open RAII pull request (#689, unmerged) would add `__init`, `__dtor`, `__copy`, `__move` methods and `__move__(x)` / `__handle__(x)` under `require "terralibext"` ([memory §6](memory.md#the-raii-proposal-open-not-merged)).

## 13. Modules and visibility

Terra has no module system of its own; files are Lua modules:

```lua
-- geometry.t
local C = terralib.includec("math.h")
local M = {}
struct M.Point { x : double; y : double }
terra M.dist(a : M.Point, b : M.Point) : double
    return C.sqrt((a.x-b.x)*(a.x-b.x) + (a.y-b.y)*(a.y-b.y))
end
local terra helper() end          -- "private": a local Lua variable
return M

-- main.t
local geo = require("geometry")   -- searched on package.terrapath / TERRA_PATH ("./?.t")
terra main() var p = geo.Point { 0, 0 } return geo.dist(p, p) end
```

**(sketch from `docs/api.md` loading rules)** Visibility is Lua's: `local` hides, globals and returned tables export. Names like `geo.Point` resolve at definition time because `geo` is a Lua table ("There is no need for a Terra-specific namespace mechanism"). Other loaders: `terralib.loadfile`, `terralib.loadstring`, `terralib.load`. There are no packages, versions or registries.

## 14. Metaprogramming syntax

### Quotes

```lua
local e = `a + 1                    -- expression quote (backtick)
local s = quote                     -- statement quote
    C.printf("a quotestatement")
end
local v = quote                     -- statements yielding values
    var a = foo()
    var b = bar()
in
    a + b                           -- several expressions allowed: in e1, e2
end
emit `x                             -- Lua call sugar: a quote as the only argument
```

**(real, `docs/api.md`)** Quotes are Lua values (`terralib.isquote`). They may only be written in Lua code, including inside escapes ("` cannot be nested in terra functions", parser). Reflection: `q:gettype()`, `q:astype()`, `q:asvalue()`, `q:islvalue()`, `q:printpretty()`.

### Escapes

```lua
terra foo(a : int)
    var b = 4
    return [ get5() + 1 ]           -- single-expression escape: Lua runs at definition
end
terra return123() return 1, [ {2,3} ] end   -- trailing escape splices several values
terra stmts() [ listOfQuotes ] return 4 end  -- statement escape
terra f([sym] : int, [restsyms])     -- escaped parameter / parameter list
    var [s] = 4                      -- escaped variable name (symbol)
    var x = obj.[fieldname]          -- escaped field (symbol or string)
    obj:[methodname]()               -- escaped method
    goto [lbl]                       -- escaped label
    ::[lbl]::
end
terra foo()                          -- block escape: run Lua statements, emit code
    var c = 3
    escape
        for i = 1, 10 do emit quote c = c + 1 end end
    end
    return c
end
```

**(real, `docs/getting-started.md`, `docs/api.md`, `tests/blockescape.t`)** Inside an escape, Terra variables in scope are **symbols**, not values. Every bare name and every `a.b.c` chain over Lua tables in Terra code is an implicit escape: `x` means `[x]`. What a Lua value becomes when spliced (the compile-time conversions): numbers → `int` or `double` constants, booleans → `bool`, strings → `rawstring`, globals → l-value references, symbols → variable references, quotes → spliced code, constants → spliced, types → casts when called, macros → run, Lua lists → several values, `cdata` aggregates → l-value references to Lua-owned memory, Terra functions → direct calls (`docs/api.md`).

### Symbols and labels

```lua
local a    = symbol(int)            -- fresh variable name with a type (required since 2016)
local b    = symbol(double, "b")    -- with a display name
local rest = { symbol(int), symbol(int) }
local l    = label("loop")          -- fresh goto label
```

### Macros

```lua
local times2 = macro(function(a)    -- runs during type checking, per call site
    return `a + a                   -- `a` is a typed quote of the argument
end)
new = macro(function(typquote)
    local typ = typquote:astype()   -- a type argument arrives as a quote
    return `[&typ](C.malloc(sizeof(typ)))
end)
terra doit() var p = new(int) var y = times2(3) end
```

**(real)** "macros are just syntax sugar for escapes where each argument to the escape is quoted": `mfoo(a,b,3)` ≡ `[ foo(`a,`b,`3) ]`.

### Built-in macros and compiler intrinsics

```lua
sizeof(T)                                   terralib.select(c, a, b)
array(...)  arrayof(T, ...)                 vector(...)  vectorof(T, ...)
unpackstruct(s [, from, to])                unpacktuple(t [, from, to])
operator("+", a, b)                         terralib.intrinsic("llvm.sqrt.f32", float -> float)
terralib.asm(int, "addl $$1,$1", "=r,0", true, a)   -- rettype, asm, constraints, volatile, args
terralib.attrload / attrstore / fence / cmpxchg / atomicrmw
```

**(real, `docs/api.md`, `tests/asm.t`; `unpack*`/`operator` source)**

### Compile-time control

```lua
local fn = terralib.memoize(function(T) ... end)   -- cache generated types/functions
f:compile()  f:getpointer()  f:disas()  f:printpretty()  f:printstats()
f:setinlined(true)  f:setoptimized(false)  f:setcallingconv("fastcc")
f:resetdefinition(g)   f:adddefinition(g)   f:isdefined()   f:gettype()
T:complete()  terralib.sizeof(T)  terralib.offsetof(T, "field")
terralib.newlist { ... }        -- List with map/filter/fold/... (docs/api.md "List")
```

There are no attributes, annotations, decorators or pragmas in source text beyond the struct decorator `struct S(luaexpr) { … }`; per-function settings are Lua method calls. Parser extensions are §17.

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, theorems, tactics, ghost code or test syntax. Tests are Lua `assert` calls on JIT-compiled functions (`assert(foo() == 13)`) or the repository's `require("test")` helper (`test.eq`).

## 16. Foreign interface

```lua
local C = terralib.includec("stdio.h")              -- a Lua table of functions/types/enums
local C = terralib.includecstring([[
#include <pthread.h>
#define BUFSZ 4096                                   -- numeric macros import too
]], { "-I", "include" })                             -- Clang flags
terralib.includepath = terralib.includepath .. ";/opt/include"
terralib.linklibrary("libfoo.so")                    -- for the JIT
local atoi = terralib.externfunction("atoi", {rawstring} -> {int})
local ext  = global(int, nil, "errno", true)         -- extern global
local llvm = terralib.linkllvm("mybitcode.bc")       -- link (and inline) clang bitcode
local f    = llvm:extern("myfn", int -> int)
terralib.linkllvmstring(irtext)

-- outputs
terralib.saveobj("a.o", { main = main })             -- kind from extension
terralib.saveobj("prog", "executable", { main = main }, { "-lm" })
terralib.saveobj("a.o", { main = main }, nil, target, { fastmath = {"contract", "nnan"} })
local arm = terralib.newtarget { Triple = "armv6-unknown-linux-gnueabi", CPU = "arm1176jzf-s",
                                 Features = "", FloatABIHard = true }

-- GPUs
local R = terralib.cudacompile({ bar = foo })        -- tests/cudahello.t
var launch = terralib.CUDAParams { 1,1,1, N,1,1, 0, nil }
R.bar(&launch, nil)
```

**(real, `docs/api.md`, tests)** C global variables and constants are not imported. From C, Terra is embedded through `terra_init`, `terra_loadfile`, `terra_dofile`, `terra_loadstring` on a `lua_State`.

## 17. Language-specific forms

### Language extensions (custom syntax)

```lua
-- lib/sumlanguage.t returns a language table
local sumlanguage = {
  name = "sumlanguage";
  entrypoints = {"sum"};            -- tokens that start an expression/statement
  keywords = {"done"};
  expression = function(self, lex)  -- also: statement, localstatement
    local sum = 0
    lex:expect("sum")
    if not lex:matches("done") then
      repeat
        sum = sum + lex:expect(lex.number).value
      until not lex:nextif(",")
    end
    lex:expect("done")
    return function(environment_function) return sum end
  end;
}
return sumlanguage

-- user file
import "lib/sumlanguage"            -- parse-time, lexically scoped, string literal only
result = sum 1,2,3 done
```

**(real, `docs/api.md`)** Lexer API: `cur`, `lookahead`, `matches`, `lookaheadmatches`, `next`, `nextif`, `expect`, `expectmatch`, `error`, `errorexpected`, `ref(name)`, `luaexpr`, `luastats`, `terraexpr`, `terrastats`; token fields `type`, `value`, `valuetype`, `linenumber`, `offset`; token types `lex.name`, `lex.number`, `lex.string`, `lex.eof`.

### ASDL (intermediate representations for DSL compilers)

```lua
local asdl = require 'asdl'
local Types = asdl.NewContext()
Types:Define [[
   Real = (number mantissa, number exp)
   Stm = Compound(Stm head, Stm next)
       | Assign(string lval, Exp rval)
       | Print(Exp* args, string? format)   # * list, ? optional
   Exp = Id(string name) | Num(number v) | Op(Exp lhs, BinOp op, Exp rhs)
   BinOp = Plus | Minus                     # singletons
   module U { Lit = (number v) unique }     # namespace; memoized constructor
]]
Types:Extern("File", function(obj) return io.type(obj) == "file" end)
local e = Types.Op(Types.Num(1), Types.Plus, Types.Num(2))
assert(e.kind == "Op")
function Types.Num:eval(env) return self.v end
```

**(real, abridged, `docs/api.md`)** ASDL values are Lua objects; this is the only sum-type syntax in the system, and it lives at the meta level.

## 18. A complete file

A generic, bounds-checked growable buffer with a generated `print` for any struct element type. **(sketch; forms from `docs/getting-started.md`, `docs/api.md`, `lib/std.t`; not compiled)**

```lua
-- buffer.t
local C = terralib.includecstring [[
#include <stdio.h>
#include <stdlib.h>
]]

local M = {}

-- a printf format for each primitive, decided in Lua
local function fmt(T)
    if T:isfloat() then return "%f" elseif T:isintegral() then return "%d" end
    error("no format for "..tostring(T))
end

-- print any struct whose fields are primitives: derived from its entries
M.printer = terralib.memoize(function(T)
    local entries = T:getentries()
    return terra(v : &T)
        C.printf("{ ")
        escape
            for _, e in ipairs(entries) do
                local val = e.type:isfloat() and `[double](v.[e.field]) or `v.[e.field]
                emit quote C.printf([e.field.." = "..fmt(e.type).." "], [val]) end
            end
        end
        C.printf("}\n")
    end
end)

M.Buffer = terralib.memoize(function(T)
    local struct Buffer { data : &T; size : int64; cap : int64 }

    terra Buffer:init(cap : int64)
        self.data = [&T](C.malloc(sizeof(T) * cap))
        self.size, self.cap = 0, cap
    end

    terra Buffer:push(v : T) : bool
        if self.size == self.cap then
            var nd = [&T](C.realloc(self.data, sizeof(T) * self.cap * 2))
            if nd == nil then return false end
            self.data, self.cap = nd, self.cap * 2
        end
        self.data[self.size] = v
        self.size = self.size + 1
        return true
    end

    Buffer.metamethods.__apply = macro(function(self, i)   -- buf(i): checked access
        return quote
            if i < 0 or i >= self.size then C.abort() end
        in
            self.data[i]
        end
    end)

    terra Buffer:free() C.free(self.data) end
    return Buffer
end)

struct M.Vec2 { x : float; y : float }

local B = M.Buffer(M.Vec2)
local printVec2 = M.printer(M.Vec2)

terra M.demo() : int
    var b : B
    b:init(1)
    defer b:free()
    for i = 0, 3 do
        if not b:push(M.Vec2 { i, i * 2 }) then return 1 end
    end
    var v = b(2)
    printVec2(&v)                                   -- { x = 2.0 y = 4.0 }
    return [int](b.size)
end

assert(M.demo() == 3)
terralib.saveobj("buffer.o", { demo = M.demo })
return M
```

## 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| Functions and quotes are type-checked eagerly at definition; `symbol` requires a type; recursive functions need return types; one definition per function, overloading via `terralib.overloadedfunction`; calling a raw Lua function from Terra is rejected | release 2016-03-25 |
| `label()` replaces untyped `symbol()` for goto targets (the BF example in `docs/index.md` still shows `symbol()`) | 2016 |
| `defer`, `switch`, `__for` iterators, atomics (`cmpxchg`, `atomicrmw`, `fence`), pointer address spaces: marked **Experimental** in the docs | `switch` and atomics since 1.0.0 (2022) |
| `-e` flag for the `terra` binary | 1.0.0 |
| Custom fast-math profiles in `saveobj` | 1.x (documented in `api.md`) |
| SPIR-V code generation | experimental since 1.2.0 (2024-06-25) |
| LLVM 19–22 support; LLVM ≤ 15 deprecated | 1.2.1 (2026-07-31) |
| RAII (`__init`/`__dtor`/`__copy`/`__move`, `terralibext`) | open PR #689, not merged as of 2026-12-20 |

The stability policy (`STABILITY.md`) promises that MINOR releases break code only "loudly" (a compile error), and lists keyword additions as a possible MINOR break. `docs/index.md` still says an escape "is evaluated when a Terra function is _compiled_", which predates the 2016 change; `docs/api.md`'s "asynchronous compilation" link points nowhere.

---

# Part II: The Lua a Terra programmer needs

Terra's host is LuaJIT 2.1, which implements Lua 5.1, but a `.t` file is parsed by Terra's own fork of the Lua 5.1 parser and lexer, so a few LuaJIT extensions are absent. Reference: [Lua 5.1 manual](https://www.lua.org/manual/5.1/manual.html), [LuaJIT extensions](https://luajit.org/extensions.html).

## 1. Lexical structure

Comments, identifiers, strings and whitespace as in Part I §1–2. Keywords: the 21 Lua keywords plus Terra's ten (Part I §1), so `var`, `quote`, `escape`, `defer`, `union`, `switch`, `case`, `import`, `struct`, `terra` cannot be Lua variable names either. `::label::` is rejected in Lua code ("goto labels cannot be used outside terra functions", source), so Lua's `goto` has no target in a `.t` file.

## 2. Literals

```lua
42   3.14   1e-3   0xff   0x1p4      -- all Lua numbers are doubles
42LL  42ULL                          -- LuaJIT: boxed int64 / uint64 cdata
12.5i                                -- LuaJIT: complex cdata
"s"  's'  [[long]]                   -- strings; escapes as Part I §2 (no \u{})
true  false  nil
{ 1, 2, 3 }                          -- table as array, indexed from 1
{ x = 1, ["key with space"] = 2, [10] = "ten" }   -- table as map
{ 1, 2, n = 2; f = function() end }  -- mixed; , or ; separators
```

`U` and `L` suffixes are Terra-only. A Lua number spliced into Terra becomes `int` if integral and representable, else `double`.

## 3. Bindings

```lua
x = 1                       -- global (default!)
local y = 2                 -- local to the block
local a, b = 1, 2           -- multiple
local p, q = f()            -- multiple results; missing ones are nil
a, b = b, a                 -- swap
```

All Lua variables are mutable. A Terra definition captures a Lua local's value when evaluated, so reassigning it later has no effect on that Terra code.

## 4. Functions

```lua
function f(a, b) return a + b end           -- global
local function g(...)                       -- varargs
    local n = select("#", ...)
    local args = { ... }
    return n, unpack(args)                  -- multiple results (unpack, not table.unpack)
end
local h = function(x) return x * 2 end      -- anonymous; closures capture upvalues
function M.helper(x) end                    -- stored in a table
function obj:method(x) return self.v end    -- sugar for obj.method(self, x)
obj:method(1)                               -- sugar for obj.method(obj, 1)
print "hello"   f { 1, 2 }                  -- call with one string / table argument
```

No default or named parameters (pass a table), no arrow syntax, no operators as functions.

## 5. Types

Dynamic: `nil`, `boolean`, `number`, `string`, `table`, `function`, `userdata`, `thread`, plus LuaJIT `cdata`. `type(v)` returns the name; `terralib.type(v)` adds `terrafunction`, `terratype`, `terraquote`, `terrasymbol`, `terramacro`, `terraglobalvariable`, `terralabel`, `list`, `overloadedterrafunction`.

## 6. Tables, metatables and classes

```lua
local t = {}
t.x = 1; t["y"] = 2; t[1] = "first"
print(#t)                                   -- length of the array part
for k, v in pairs(t) do end                 -- all keys, unordered
for i, v in ipairs(t) do end                -- 1..n until the first nil

local Point = {}
Point.__index = Point                       -- method lookup falls back to Point
function Point.new(x, y) return setmetatable({ x = x, y = y }, Point) end
function Point:len() return math.sqrt(self.x^2 + self.y^2) end
Point.__add = function(a, b) return Point.new(a.x + b.x, a.y + b.y) end
Point.__tostring = function(p) return "("..p.x..","..p.y..")" end
```

Lua metamethods (`__index`, `__newindex`, `__call`, `__add`, `__eq`, `__lt`, `__le`, `__concat`, `__len` for userdata, `__tostring`, `__gc` on cdata) are a separate mechanism from Terra's `T.metamethods`, which the Terra compiler reads.

## 7. Patterns

`string.match`, `string.gmatch`, `string.gsub`, `string.find` use Lua patterns: `%a %d %s %w %p %l %u %x %c` (negated by capitals), `.`, `[set]`, `[^set]`, `*`, `+`, `-` (lazy), `?`, `^`, `$`, captures `( )`, `%1`, `%b()`, `%f[set]`. No alternation.

```lua
local field = string.match(name, "set(.*)")        -- as in __methodmissing
for k, v in string.gmatch("a=1, b=2", "(%w+)=(%w+)") do end
```

## 8. Control flow

```lua
if c then elseif d then else end                     -- any value but nil/false is true
while c do end
repeat until c
for i = 1, 10 do end                                 -- INCLUSIVE in Lua (Terra: exclusive)
for i = 10, 1, -1 do end
for k, v in pairs(t) do end                          -- generic for over iterators
do local scoped = 1 end
break                                                -- no continue
local v = c and a or b                               -- idiomatic ternary (fails if a is false/nil)
```

## 9. Operators

Lowest to highest: `or`; `and`; `< > <= >= ~= ==`; `..` (right); `+ -`; `* / %`; unary `not # -` (and Terra's `&` for pointer types); `^` (right, exponent). `and`/`or` return an operand. `..` concatenates strings and numbers. `#` is length. There are no bitwise operators in Lua 5.1, and `<<`/`>>` are rejected in Lua code by Terra's parser; use LuaJIT's `bit` library (`bit.band`, `bit.bor`, `bit.bxor`, `bit.lshift`, `bit.rshift`). `^` means power in Lua and xor in Terra. `&T` and `{A,B} -> R` are valid in Lua code as type constructors.

## 10. Errors

```lua
error("unknown method: "..name)             -- raise any value
error({ code = 1 }, 2)                      -- level 2: blame the caller
local ok, err = pcall(f, arg)               -- protected call
local ok, err = xpcall(f, debug.traceback)  -- with a handler
assert(x > 0, "x must be positive")
```

Terra attaches the Terra source position to errors raised inside escapes, macros and property functions ("Errors reported during evaluating Lua code from Terra").

## 11. Coroutines

```lua
local co = coroutine.create(function(a) local b = coroutine.yield(a + 1) return b end)
coroutine.resume(co, 1)        -- true, 2
coroutine.resume(co, 10)       -- true, 10
local gen = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(i) end end)
```

Meta-level only; Terra code cannot yield.

## 12. Modules and environment

```lua
local m = require("mod")       -- package.path (.lua) or package.terrapath (.t)
local ffi = require("ffi")     -- LuaJIT FFI, which Terra uses for Lua <-> Terra values
local List = require("terralist")
setfenv(f, env)  getfenv(f)    -- Lua 5.1 function environments
```

A module is a file that returns a value (usually a table).

## 13. LuaJIT FFI forms seen in Terra code

```lua
local v = terralib.new(int[4], {1, 2, 3, 4})   -- Lua-owned cdata of a Terra type
print(terralib.typeof(v))                      -- int32[4]
local p = terralib.cast(&int, v)
local r = doit()                               -- a returned struct is cdata
print(r.real, r.imag)
```

Values cross by LuaJIT's conversion rules: numbers to `double`/integers, tables to structs and arrays, functions to function pointers (with `terralib.cast`), aggregates back as `cdata`.

---

## Sources

All read 2026-12-20.

- Terra repository, https://github.com/terralang/terra, shallow clone at 97e1791 (2026-08-18); release list checked on GitHub (1.2.2, 2026-08-14, is the latest).
  - `docs/getting-started.md` (https://terralang.org/getting-started.html), `docs/api.md` (https://terralang.org/api.html), `docs/_terraforcpp.txt` (https://terralang.org/terraforcpp.html), `docs/index.md`: read in full.
  - `src/llex.cpp` (token list, numeric and string lexing, comments), `src/lparser.cpp` (statement and expression grammar, `priority[]`, `check_terra`/`check_no_terra`, struct, switch/case, for, terra statements), `src/treadnumber.c` and `src/lj_strscan.c` (literal suffixes), `src/terralib.lua` (globals, type names, operator table, built-in macros, `unpackstruct`, `operator`, vararg rule).
  - `lib/std.t`; tests `blockescape.t`, `switch.t`, `forlist.t`, `asm.t`, `hexf.t`, `vararg.t`, `cudahello.t`, `sumlanguage1.t`, `pthreads.t`, `defer.t`.
  - `CHANGES.md`, `STABILITY.md`.
- Lua 5.1 Reference Manual, https://www.lua.org/manual/5.1/manual.html (Part II), and LuaJIT extensions, https://luajit.org/extensions.html.
- This folder's research pages: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [memory](memory.md), [effects](effects.md), [runtime](runtime.md).

Not verified (nothing was run): C-style octal and `L`/`UL` suffixes in Terra code (read from the lexer); typed `for` loop variables; calling a bare type name as a cast (`int(x)`); `escape` in expression position (the parser accepts it; the docs show only statement form); `%` on floats; the output of the complete-file sketch.
