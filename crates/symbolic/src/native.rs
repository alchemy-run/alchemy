//! What the library written in the prelude asks of the engine, and what a text is asked.
//!
//! The prelude is written in the TypeScript a model is written in, and that cannot say
//! everything: what kind of value something is, that a call throws, a list put in order.
//! Each of those is a function of `Internal` here.

use crate::eval::{Host, Program, Res, equal, lib, unread};
use crate::ir::*;
use std::sync::Arc;

/// The functions of `Internal`.
pub const NAMES: &[&str] = &[
    "dual",
    "typeof",
    "kind",
    "throw",
    "equal",
    "sort",
    "fromEntries",
    "has",
    "number",
    "string",
    "pipe",
    "fixed",
    "set",
    "omit",
    "isInteger",
    "tagged",
    "list",
    "unread",
    "strict",
    "read",
    "in",
    "iterable",
    "instanceOf",
    "isError",
    "identical",
    "module",
    "callable",
    "gen",
    "isEffect",
    "isFinite",
    "isNaN",
    "isSafeInteger",
    "make",
    "is",
    "run",
    "ordered",
    "bigint",
    "failWith",
    "whole",
    "power",
    "bits",
    "clip",
    "regexp",
    "serviceKey",
    "services",
    "runWith",
    "provided",
    "providing",
    "now",
    "civil",
    "epoch",
    "root",
    "construct",
    "ended",
    "twoTo",
    "made",
];

thread_local! {
    /// What `yield*` takes inside `Option.gen` and `Result.gen`: nothing anywhere else.
    static YIELDING: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}

/// What `yield*` takes where the code now runs: an option, a result, or an effect.
pub fn yielding() -> Option<&'static str> {
    YIELDING.with(|yielding| yielding.get())
}

/// What a list is asked that the engine answers.
pub const LIST: &[&str] = &[
    "map",
    "filter",
    "flatMap",
    "every",
    "some",
    "find",
    "reduce",
    "includes",
    "concat",
    "slice",
    "findIndex",
    "findLast",
    "findLastIndex",
    "at",
    "indexOf",
    "join",
];

/// The names the language has of its own that the library has a module under too.
pub const GLOBALS: &[&str] = &["Array", "String", "Number", "Boolean", "Function", "BigInt"];

/// What the language gives every object.
pub const OBJECT: &[&str] = &[
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "__proto__",
];

/// What the language gives every list.
pub const LISTS: &[&str] = &[
    "copyWithin",
    "entries",
    "fill",
    "flat",
    "forEach",
    "keys",
    "lastIndexOf",
    "pop",
    "push",
    "reduceRight",
    "reverse",
    "shift",
    "sort",
    "splice",
    "toReversed",
    "toSorted",
    "toSpliced",
    "unshift",
    "values",
    "with",
];

/// What the language gives every text.
pub const TEXTS: &[&str] = &[
    "anchor",
    "big",
    "blink",
    "bold",
    "fixed",
    "fontcolor",
    "fontsize",
    "isWellFormed",
    "italics",
    "link",
    "localeCompare",
    "match",
    "matchAll",
    "normalize",
    "search",
    "small",
    "strike",
    "sub",
    "substr",
    "sup",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "toWellFormed",
    "trimLeft",
    "trimRight",
];

/// What the language gives every number.
pub const NUMBERS: &[&str] = &["toExponential", "toFixed", "toPrecision"];

/// What a text is asked that the engine answers.
pub const TEXT: &[&str] = &[
    "match",
    "matchAll",
    "search",
    "startsWith",
    "endsWith",
    "includes",
    "trim",
    "trimStart",
    "trimEnd",
    "toLowerCase",
    "toUpperCase",
    "split",
    "slice",
    "substring",
    "indexOf",
    "lastIndexOf",
    "charAt",
    "charCodeAt",
    "codePointAt",
    "at",
    "padStart",
    "padEnd",
    "repeat",
    "replace",
    "replaceAll",
    "concat",
];

/// What JavaScript trims from the ends of a text: its white space and its line ends.
pub fn blank(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// The number a text is, as `Number(text)` reads it: white space at its ends is left out,
/// an empty text is nought, and anything that is not a number written out is no number.
pub fn number_of(text: &str) -> f64 {
    let text = text.trim_matches(blank);
    if text.is_empty() {
        return 0.0;
    }
    let radix = |digits: &str, radix: u32| {
        if digits.is_empty() || !digits.chars().all(|digit| digit.is_digit(radix)) {
            return f64::NAN;
        }
        digits.chars().fold(0.0, |sum, digit| {
            sum * f64::from(radix) + f64::from(digit.to_digit(radix).unwrap_or(0))
        })
    };
    match text.get(..2) {
        Some("0x" | "0X") => return radix(&text[2..], 16),
        Some("0o" | "0O") => return radix(&text[2..], 8),
        Some("0b" | "0B") => return radix(&text[2..], 2),
        _ => {}
    }
    match text {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Digits, one point, and an exponent: nothing else Rust reads as a number is one here.
    let plain = text
        .chars()
        .all(|letter| letter.is_ascii_digit() || matches!(letter, '.' | 'e' | 'E' | '+' | '-'))
        && text.chars().any(|letter| letter.is_ascii_digit());
    if !plain {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

impl Program {
    /// What kind of value something is, finer than `typeof`: a list and nothing are their own.
    pub(crate) fn kind_of_value(&self, value: &Value) -> &'static str {
        match value {
            Value::Undef => "undefined",
            Value::Null => "null",
            Value::Bool(_) => "boolean",
            Value::Num(_) => "number",
            Value::Big(_) => "bigint",
            Value::Str(_) => "string",
            Value::Arr(_) => "array",
            Value::Obj(_) => "object",
            Value::Fn(_) => "function",
            Value::Lib(inner) => match &**inner {
                Lib::Member(..)
                | Lib::Send(_)
                | Lib::Start(_)
                | Lib::Method(..)
                | Lib::Modify(..)
                | Lib::Partial(..)
                | Lib::Slot(_)
                | Lib::Is(_)
                | Lib::Decode(..)
                | Lib::Tagged(..)
                | Lib::Match(..)
                | Lib::Native(_)
                | Lib::Dual(..)
                | Lib::Curried(..)
                | Lib::Op(_)
                | Lib::StreamOp(..)
                | Lib::Callable(..)
                | Lib::Class(_) => "function",
                _ => "object",
            },
        }
    }

    /// A function of `Internal`, called.
    pub(crate) fn native(
        &self,
        name: &str,
        mut args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let mut next = || {
            if args.is_empty() {
                Value::Undef
            } else {
                args.remove(0)
            }
        };
        match name {
            "dual" => {
                let by = next();
                Ok(lib(Lib::Dual(by, next())))
            }
            "typeof" => {
                let value = next();
                // What a module is to the language depends on which it is.
                if let Value::Lib(inner) = &value
                    && matches!(&**inner, Lib::Module(_) | Lib::Schema(_))
                {
                    return unread(line, "typeof a module or a schema of the library");
                }
                Ok(Value::str(match self.kind_of_value(&value) {
                    "null" | "array" => "object",
                    kind => kind,
                }))
            }
            "kind" => Ok(Value::str(self.kind_of_value(&next()))),
            "throw" => match next() {
                Value::Str(what) => unread(line, format!("{what}, which throws")),
                _ => unread(line, "a call of the library that throws"),
            },
            "equal" => {
                let left = next();
                let right = next();
                // What is only to loop over is the same as nothing but itself, and whether
                // two made apart are one is not followed.
                if self.kind_made(&left) == Some("Iterable") || self.kind_made(&right) == Some("Iterable") {
                    return match (&left, &right) {
                        (Value::Obj(a), Value::Obj(b)) if Arc::ptr_eq(a, b) => Ok(Value::Bool(true)),
                        _ if self.kind_made(&left) != self.kind_made(&right) => Ok(Value::Bool(false)),
                        _ => unread(line, "whether two things to loop over are one and the same"),
                    };
                }
                Ok(Value::Bool(equal(
                    &left,
                    &right,
                    crate::eval::Same::of(&self.names),
                )))
            }
            // A list in the order a function gives: two it calls the same stay as they were.
            "sort" => {
                let Value::Arr(items) = next() else {
                    return unread(line, "something put in order that is no list");
                };
                let compare = next();
                let mut sorted: Vec<Value> = Vec::with_capacity(items.len());
                for item in items.iter() {
                    // The place after the last one it is not before.
                    let (mut low, mut high) = (0, sorted.len());
                    while low < high {
                        let middle = (low + high) / 2;
                        let order =
                            self.call(&compare, vec![item.clone(), sorted[middle].clone()], line, host)?;
                        match order {
                            Value::Num(order) if order < 0.0 => high = middle,
                            Value::Num(_) => low = middle + 1,
                            _ => return unread(line, "an order that gives something that is no number"),
                        }
                    }
                    sorted.insert(low, item.clone());
                }
                Ok(Value::Arr(Arc::new(sorted)))
            }
            // An object of pairs: a key written twice holds what was written last, where it
            // was first written.
            "fromEntries" => {
                let Value::Arr(pairs) = next() else {
                    return unread(line, "an object made of something that is no list of pairs");
                };
                let mut fields: Vec<(Sym, Value)> = Vec::with_capacity(pairs.len());
                for pair in pairs.iter() {
                    let Value::Arr(pair) = pair else {
                        return unread(line, "an object made of something that is no list of pairs");
                    };
                    let key = match pair.first().cloned().map(Value::keyed).as_ref() {
                        Some(Value::Str(key)) => self.names.met(key),
                        Some(Value::Num(key)) => self.names.met(&written(*key)),
                        _ => return unread(line, "a key that is no text and no number"),
                    };
                    let value = pair.get(1).cloned().unwrap_or(Value::Undef);
                    match fields.iter_mut().find(|(name, _)| *name == key) {
                        Some(slot) => slot.1 = value,
                        None => fields.push((key, value)),
                    }
                }
                Ok(Value::Obj(Arc::new(Obj { class: None, fields })))
            }
            "has" => {
                let of = next();
                let key = next().keyed();
                if let (Value::Obj(obj), Value::Str(key)) = (&of, &key)
                    && self.kept(obj, key)
                {
                    return unread(
                        line,
                        format!(".{key}, which the library keeps another way than the engine"),
                    );
                }
                let key = match key {
                    Value::Str(key) => self.names.find(&key),
                    Value::Num(key) => self.names.find(&written(key)),
                    _ => None,
                };
                Ok(Value::Bool(match (&of, key) {
                    (Value::Obj(obj), Some(key)) if key == self.tag && self.optional(obj) => {
                        return unread(
                            line,
                            "the fields of an option or a result, which the library holds another way",
                        );
                    }
                    (Value::Obj(obj), _) if obj.class == Some(self.given) => {
                        return unread(
                            line,
                            "the fields of what a handler is given, which the engine does not give all of",
                        );
                    }
                    (Value::Obj(obj), Some(key)) => obj.get(key).is_some(),
                    (Value::Obj(_), None) => false,
                    // A list holds its places and its length, and a text the same.
                    (Value::Arr(_) | Value::Str(_), key) => {
                        let most = match &of {
                            Value::Arr(items) => items.len(),
                            Value::Str(text) => text.encode_utf16().count(),
                            _ => 0,
                        };
                        key.is_some_and(|key| {
                            let name = self.names.text(key);
                            name == "length"
                                || (name.parse::<usize>().is_ok_and(|at| at < most)
                                    && (name == "0" || !name.starts_with('0')))
                        })
                    }
                    (Value::Fn(_) | Value::Lib(_), _) => {
                        return unread(line, "whether a function or something of the library has a field");
                    }
                    _ => false,
                }))
            }
            // `Number(value)`: a text is the number written in it.
            "number" => match next() {
                Value::Str(text) => Ok(Value::Num(number_of(&text))),
                Value::Big(value) => Ok(Value::Num(crate::ir::number_of_whole(&value))),
                Value::Arr(_) | Value::Obj(_) | Value::Fn(_) | Value::Lib(_) => {
                    unread(line, "something made, turned into a number")
                }
                other => Ok(Value::Num(other.number().unwrap_or(f64::NAN))),
            },
            // `String(value)`.
            "string" => match next().text() {
                Some(text) => Ok(Value::Str(Arc::from(text))),
                None => unread(line, "something made, turned into a text"),
            },
            // `pipe(value, f, g)`: each is called with what the one before gave.
            "pipe" => {
                let mut value = next();
                for step in args {
                    value = self.call(&step, vec![value], line, host)?;
                }
                Ok(value)
            }
            // `number.toFixed(digits)`, of a whole number of digits from none to twenty.
            "fixed" => match (next(), next()) {
                (Value::Num(number), Value::Num(digits))
                    if digits.fract() == 0.0 && (0.0..=20.0).contains(&digits) && number.abs() < 1e21 =>
                {
                    if !number.is_finite() {
                        return Ok(Value::Str(Arc::from(written(number))));
                    }
                    // Rust rounds a half to even on the digits written, where JavaScript
                    // rounds the exact number a half up: the same, but for a tie, and the
                    // exact number is seldom one. A tie is not followed.
                    let scaled = number.abs() * 10f64.powi(digits as i32);
                    if (scaled - scaled.floor() - 0.5).abs() < 1e-9 {
                        return unread(line, "a number written to so many digits that falls on a half");
                    }
                    let text = format!("{:.*}", digits as usize, number);
                    // Nought is written with no sign.
                    let nought = text.chars().all(|digit| matches!(digit, '-' | '0' | '.'));
                    Ok(Value::Str(Arc::from(if nought {
                        text.trim_start_matches('-')
                    } else {
                        &text
                    })))
                }
                _ => unread(
                    line,
                    "a number written to a count of digits the engine does not follow",
                ),
            },
            // A list or an object with something put in it: `out[key] = value`.
            "set" => match (next(), next().keyed()) {
                (Value::Arr(items), Value::Num(at))
                    if at >= 0.0 && at.fract() == 0.0 && at <= items.len() as f64 =>
                {
                    let mut items = items.as_ref().clone();
                    let value = next();
                    if at as usize == items.len() {
                        items.push(value);
                    } else {
                        items[at as usize] = value;
                    }
                    Ok(Value::Arr(Arc::new(items)))
                }
                (Value::Arr(_), _) => unread(line, "a place past the end of a list given a value"),
                (Value::Obj(obj), key) => {
                    let key = match key {
                        Value::Str(key) => self.names.met(&key),
                        Value::Num(key) => self.names.met(&written(key)),
                        _ => return unread(line, "a key that is no text and no number"),
                    };
                    let value = next();
                    let mut fields = obj.fields.clone();
                    match fields.iter_mut().find(|(name, _)| *name == key) {
                        Some(slot) => slot.1 = value,
                        None => fields.push((key, value)),
                    }
                    Ok(Value::Obj(Arc::new(Obj {
                        class: obj.class,
                        fields,
                    })))
                }
                _ => unread(line, "a field given a value, of something that is no object"),
            },
            // An object without one of its fields.
            "omit" => match (next(), next().keyed()) {
                (Value::Obj(obj), key) => {
                    let key = match key {
                        Value::Str(key) => self.names.find(&key),
                        Value::Num(key) => self.names.find(&written(key)),
                        _ => None,
                    };
                    Ok(Value::Obj(Arc::new(Obj {
                        class: obj.class,
                        fields: obj
                            .fields
                            .iter()
                            .filter(|(name, _)| Some(*name) != key)
                            .cloned()
                            .collect(),
                    })))
                }
                _ => unread(line, "a field taken out of something that is no object"),
            },
            // Whether something made carries a tag.
            "tagged" => {
                let value = next();
                Ok(Value::Bool(match (self.tag_of(&value), next()) {
                    (Some(held), Value::Str(tag)) => held == tag,
                    _ => false,
                }))
            }
            // Something a loop reads, as a list: a text is its letters.
            // Something of a kind the library makes, with the fields given.
            "make" => match (next(), next()) {
                (Value::Str(kind), Value::Obj(fields)) => Ok(self.made_of(&kind, fields.fields.clone())),
                _ => unread(line, "something of the library made of no fields"),
            },
            // The kind of something the library makes, or nothing for what it does not.
            "made" => Ok(match self.kind_made(&next()) {
                Some(kind) => Value::str(kind),
                None => Value::Undef,
            }),
            "is" => {
                let value = next();
                Ok(Value::Bool(match next() {
                    Value::Str(kind) => self.kind_made(&value) == Some(&*kind),
                    _ => false,
                }))
            }
            // An effect that ends for the reasons a cause holds, more than one of them.
            "failWith" => Ok(Value::Lib(Arc::new(Lib::Effect(
                crate::ir::Effect::Cause(next()),
            )))),
            // `left ** right`: of whole numbers of any size, multiplied out. A power below
            // nought throws, and of numbers it is not followed: the last digit of one is
            // not the same on every machine.
            "power" => match (next(), next()) {
                (Value::Big(base), Value::Big(power)) => {
                    use num_traits::ToPrimitive;
                    let Some(power) = power.to_u32() else {
                        return unread(
                            line,
                            "a whole number to a power below nought, which throws, or one too big",
                        );
                    };
                    if base.bits().saturating_mul(u64::from(power)) > crate::ir::MOST_BITS {
                        return unread(line, "a whole number to a power too big to hold");
                    }
                    Ok(Value::big(num_traits::Pow::pow(&*base, power)))
                }
                _ => unread(line, "the operator **"),
            },
            // Two to a whole power, as a number: every one there is is written exactly, the
            // ones past the biggest are without end, and the ones below the smallest nought.
            "twoTo" => match next() {
                Value::Num(power) if power.fract() == 0.0 => Ok(Value::Num(if power > 1023.0 {
                    f64::INFINITY
                } else if power < -1074.0 {
                    0.0
                } else if power >= -1022.0 {
                    f64::from_bits(((power as i64 + 1023) as u64) << 52)
                } else {
                    f64::from_bits(1u64 << (power as i64 + 1074))
                })),
                _ => unread(line, "two to a power that is no whole number"),
            },
            // The biggest whole number whose power of a degree is not past one above nought.
            "root" => match (next(), next()) {
                (Value::Big(whole), Value::Num(degree))
                    if whole.sign() == num_bigint::Sign::Plus
                        && degree.fract() == 0.0
                        && (1.0..4_294_967_296.0).contains(&degree) =>
                {
                    Ok(Value::big(root(&whole, degree as u32)))
                }
                _ => unread(
                    line,
                    "a root of what is no whole number above nought, or of no whole degree",
                ),
            },
            // The text a key of a context is named by, where something is one: nothing where not.
            "serviceKey" => Ok(match self.service(&next()) {
                Some((key, _)) => Value::Str(key),
                None => Value::Undef,
            }),
            // What is provided under a key where the handler runs, as an option: a reference
            // gives the value of its own where nothing is.
            "provided" => {
                let key = next();
                let Some((name, default)) = self.service(&key) else {
                    return unread(
                        line,
                        "a service asked for by something that is no key of a context",
                    );
                };
                let held = self.names.met(&format!("service:{name}"));
                match (host.as_mut().and_then(|host| host.context(held)), default) {
                    (Some(value), _) => Ok(self.some(value)),
                    (None, Some(default)) => {
                        let value = self.call(&default, Vec::new(), line, host)?;
                        Ok(self.some(value))
                    }
                    (None, None) => Ok(self.tagged("None", "value", Value::Undef)),
                }
            }
            // The services provided where the handler runs, each a pair of the text its key
            // is named by and what is provided: the nearest of each name.
            "services" => {
                let mut pairs: Vec<(Arc<str>, Value)> = Vec::new();
                for (name, value) in host.as_mut().map(|host| host.provided()).unwrap_or_default() {
                    // Who sent a command is kept under the class of the model that names it,
                    // and is in the context a real handler reads: it is not left out unsaid.
                    let Some(key) = self.names.text(name).strip_prefix("service:") else {
                        return unread(
                            line,
                            "the whole context where a request context is provided, which the engine keeps another way",
                        );
                    };
                    pairs.retain(|(held, _)| &**held != key);
                    pairs.push((Arc::from(key), value));
                }
                Ok(Value::Arr(Arc::new(
                    pairs
                        .into_iter()
                        .map(|(key, value)| Value::Arr(Arc::new(vec![Value::Str(key), value])))
                        .collect(),
                )))
            }
            // An effect run with exactly the services given, each a pair as above: what was
            // provided before is taken away while it runs, and given back after.
            "runWith" => {
                let effect = next();
                let Value::Arr(pairs) = next() else {
                    return unread(line, "an effect run with services that are no list");
                };
                let Some(host) = host.as_mut() else {
                    return unread(line, "an effect given services where no handler is run");
                };
                let before: Vec<(Sym, Value)> = host
                    .provided()
                    .into_iter()
                    .filter(|(name, _)| self.names.text(*name).starts_with("service:"))
                    .collect();
                for (name, _) in &before {
                    host.provide(*name, None);
                }
                let mut given = Vec::new();
                for pair in pairs.iter() {
                    if let Value::Arr(pair) = pair
                        && let [Value::Str(key), value] = pair.as_slice()
                    {
                        let name = self.names.met(&format!("service:{key}"));
                        host.provide(name, Some(value.clone()));
                        given.push(name);
                    }
                }
                let ran = self.perform(&effect, line, &mut Some(&mut **host));
                for name in given {
                    host.provide(name, None);
                }
                for (name, value) in before {
                    host.provide(name, Some(value));
                }
                ran
            }
            // An effect run with a service provided under the text a key is named by.
            "providing" => match (next(), next()) {
                (base, Value::Str(key)) => {
                    let held = self.names.met(&format!("service:{key}"));
                    Ok(lib(Lib::Effect(crate::ir::Effect::Piped {
                        base,
                        ops: vec![Arc::new(Lib::Op(crate::ir::Op::Provide(held, next())))],
                    })))
                }
                _ => unread(
                    line,
                    "a service provided under something that is no key of a context",
                ),
            },
            // `new RegExp(pattern, flags)`: of a text, or of another with flags of its own.
            "regexp" => {
                let (pattern, written) = match (next(), next()) {
                    (Value::Str(pattern), Value::Str(flags)) => (pattern, flags),
                    (Value::Str(pattern), Value::Undef) => (pattern, Arc::from("")),
                    (Value::Lib(inner), flags) => match (&*inner, flags) {
                        (Lib::Regex(regex), Value::Str(flags)) => (regex.source.clone(), flags),
                        (Lib::Regex(regex), Value::Undef) => (regex.source.clone(), regex.written.clone()),
                        _ => return unread(line, "a regular expression made of something that is no text"),
                    },
                    _ => return unread(line, "a regular expression made of something that is no text"),
                };
                match crate::regex::Regex::new(&pattern, &written) {
                    Ok(regex) => Ok(lib(Lib::Regex(Arc::new(regex)))),
                    Err(why) => unread(line, why),
                }
            }
            // The time now: the one the handler is run at, which whatever runs it knows.
            "now" => match host.as_mut().and_then(|host| host.now()) {
                Some(time) => Ok(Value::Num(time)),
                None => unread(line, "the time now, read where no handler is run"),
            },
            // The time a `Date` holds of a number, as `new Date(number).getTime()` gives it:
            // whole, and no number where it is past the days a date can be.
            "clip" => match next() {
                Value::Num(time) => Ok(Value::Num(clipped(time))),
                _ => unread(line, "a date made of something that is no number"),
            },
            // What a `Date` at a time reads of itself in UTC: its year, month from nought,
            // day, hour, minute, second, millisecond and day of the week. Each is no number
            // where the time is none.
            "civil" => match next() {
                Value::Num(time) => {
                    let time = clipped(time);
                    let parts: [f64; 8] = if time.is_nan() {
                        [f64::NAN; 8]
                    } else {
                        let day = (time / 86_400_000.0).floor();
                        let within = time - day * 86_400_000.0;
                        let (year, month, date) = civil_of(day as i64);
                        [
                            year as f64,
                            (month - 1) as f64,
                            date as f64,
                            (within / 3_600_000.0).floor(),
                            (within / 60_000.0).floor() % 60.0,
                            (within / 1_000.0).floor() % 60.0,
                            within % 1_000.0,
                            (day as i64 + 4).rem_euclid(7) as f64,
                        ]
                    };
                    Ok(Value::Arr(Arc::new(
                        parts.iter().map(|part| Value::Num(*part)).collect(),
                    )))
                }
                _ => unread(line, "the parts of a date that is no number"),
            },
            // The time of a year, a month from nought, a day, an hour, a minute, a second
            // and a millisecond in UTC, as `Date.UTC` and a date's setters make one: each
            // is taken whole, and one past its range carries into the next.
            "epoch" => {
                let mut parts = [0.0f64; 7];
                for part in &mut parts {
                    *part = match next() {
                        Value::Num(number) => number,
                        _ => return unread(line, "a date made of a part that is no number"),
                    };
                }
                if parts.iter().any(|part| !part.is_finite()) {
                    return Ok(Value::Num(f64::NAN));
                }
                let [year, month, date, hour, minute, second, milli] = parts.map(f64::trunc);
                let years = year + (month / 12.0).floor();
                // No date is this far from now: the days to one are not counted.
                if years.abs() > 400_000.0 || date.abs() > 1.0e9 {
                    return Ok(Value::Num(f64::NAN));
                }
                let of_year = month.rem_euclid(12.0) as i64 + 1;
                let day = days_to(years as i64, of_year, 1) as f64 + date - 1.0;
                let within = hour * 3_600_000.0 + minute * 60_000.0 + second * 1_000.0 + milli;
                Ok(Value::Num(clipped(day * 86_400_000.0 + within)))
            }
            // How many bits a whole number is written in, without its sign: one for nought.
            "bits" => match next() {
                Value::Big(whole) => Ok(Value::Num(whole.bits().max(1) as f64)),
                _ => unread(line, "the bits of something that is no whole number of any size"),
            },
            // The whole number a text writes, as `BigInt(text)` reads one: nothing where it
            // writes none, which is where `BigInt` throws.
            "whole" => match next() {
                Value::Str(text) => match whole(text.trim_matches(blank)) {
                    Some(Some(value)) => Ok(Value::big(value)),
                    Some(None) => unread(line, "a text that writes a whole number too big to hold"),
                    None => Ok(Value::Undef),
                },
                _ => unread(line, "the whole number of something that is no text"),
            },
            // An effect run where it stands: what it gives, where it neither fails nor dies.
            "run" => {
                let effect = next();
                match self.perform(&effect, line, host) {
                    Err(
                        crate::eval::Stop::Reject(_)
                        | crate::eval::Stop::Die(_)
                        | crate::eval::Stop::Cause(_),
                    ) => unread(line, "an effect run that fails, which throws"),
                    ran => ran,
                }
            }
            // A list in one order whatever order it was made in: for holding what has no
            // order of its own, so that two that hold the same are the same.
            "ordered" => match next() {
                Value::Arr(items) => {
                    let mut keyed: Vec<(String, Value)> = items
                        .iter()
                        .map(|item| (item.shown(&self.names), item.clone()))
                        .collect();
                    keyed.sort_by(|left, right| left.0.cmp(&right.0));
                    Ok(Value::Arr(Arc::new(
                        keyed.into_iter().map(|(_, item)| item).collect(),
                    )))
                }
                _ => unread(line, "something put in order that is no list"),
            },
            "list" => match next() {
                other if self.iterated(&other).is_some() => match self.iterated(&other) {
                    Some(items) => Ok(Value::Arr(items?)),
                    None => unread(line, "a list made of something that is no list and no text"),
                },
                Value::Arr(items) => Ok(Value::Arr(items)),
                Value::Str(text) => Ok(Value::Arr(Arc::new(
                    text.chars()
                        .map(|letter| Value::str(&letter.to_string()))
                        .collect(),
                ))),
                _ => unread(line, "a list made of something that is no list and no text"),
            },
            "unread" => match next() {
                Value::Str(what) => unread(line, what.to_string()),
                _ => unread(line, "a call of the library the engine does not follow"),
            },
            // `left === right`.
            "strict" => {
                let left = next();
                match left.same(&next()) {
                    Some(same) => Ok(Value::Bool(same)),
                    None => unread(
                        line,
                        "whether two things made are one and the same, which is not followed",
                    ),
                }
            }
            // `of[key]`, where `of` may be anything: what is no object holds nothing.
            "read" => {
                let of = next();
                let key = next().keyed();
                if let (Value::Obj(obj), Value::Str(key)) = (&of, &key)
                    && self.kept(obj, key)
                {
                    return unread(
                        line,
                        format!(".{key}, which the library keeps another way than the engine"),
                    );
                }
                match (&of, &key) {
                    (Value::Obj(obj), _) if obj.class == Some(self.given) => unread(
                        line,
                        "a field of what a handler is given, which the engine does not give all of",
                    ),
                    (Value::Obj(obj), Value::Str(key)) => Ok(self
                        .names
                        .find(key)
                        .and_then(|key| obj.get(key).cloned())
                        .unwrap_or(Value::Undef)),
                    (Value::Obj(obj), Value::Num(key)) => Ok(self
                        .names
                        .find(&written(*key))
                        .and_then(|key| obj.get(key).cloned())
                        .unwrap_or(Value::Undef)),
                    (Value::Arr(items), Value::Num(at)) if *at >= 0.0 && at.fract() == 0.0 => {
                        Ok(items.get(*at as usize).cloned().unwrap_or(Value::Undef))
                    }
                    (Value::Arr(items), Value::Str(key)) if &**key == "length" => {
                        Ok(Value::Num(items.len() as f64))
                    }
                    (Value::Lib(_), _) => {
                        unread(line, "a field of something of the library, read by its name")
                    }
                    _ => Ok(Value::Undef),
                }
            }
            // `key in of`, of what something made holds itself.
            "in" => {
                let of = next();
                let key = next().keyed();
                if let (Value::Obj(obj), Value::Str(key)) = (&of, &key)
                    && self.kept(obj, key)
                {
                    return unread(
                        line,
                        format!(".{key}, which the library keeps another way than the engine"),
                    );
                }
                match (&of, &key) {
                    (Value::Obj(obj), _) if obj.class == Some(self.given) => unread(
                        line,
                        "the fields of what a handler is given, which the engine does not give all of",
                    ),
                    (Value::Obj(obj), Value::Str(key)) => Ok(Value::Bool(
                        self.names.find(key).is_some_and(|key| obj.get(key).is_some())
                            || (&**key == "pipe" && self.piped(obj)),
                    )),
                    (Value::Obj(obj), Value::Num(key)) => Ok(Value::Bool(
                        self.names
                            .find(&written(*key))
                            .is_some_and(|key| obj.get(key).is_some()),
                    )),
                    (Value::Arr(items), Value::Num(at)) => Ok(Value::Bool(
                        *at >= 0.0 && at.fract() == 0.0 && (*at as usize) < items.len(),
                    )),
                    (Value::Arr(_), Value::Str(key)) => Ok(Value::Bool(&**key == "length")),
                    (Value::Lib(_) | Value::Fn(_), _) => {
                        unread(line, "whether a function or something of the library has a field")
                    }
                    _ => Ok(Value::Bool(false)),
                }
            }
            // Whether a loop can read it: a list, a text, and what the library makes.
            "iterable" => match next() {
                Value::Arr(_) | Value::Str(_) => Ok(Value::Bool(true)),
                other if self.iterated(&other).is_some() => Ok(Value::Bool(true)),
                // Of what the library makes, how an effect ended is an effect, which a
                // generator yields: the rest hold nothing to loop over.
                other @ Value::Obj(_) if self.kind_made(&other).is_some() => Ok(Value::Bool(
                    self.kind_made(&other)
                        .is_some_and(|kind| kind == "Exit" || ERRORS.contains(&kind)),
                )),
                Value::Obj(obj) => Ok(Value::Bool(self.piped(&obj))),
                Value::Lib(_) => unread(line, "whether something of the library can be looped over"),
                _ => Ok(Value::Bool(false)),
            },
            // `value instanceof Class`, of a class the model declares.
            "instanceOf" => {
                let value = next();
                let Value::Lib(class) = next() else {
                    return unread(line, "instanceof something that is no class of the model");
                };
                let Lib::Class(class) = &*class else {
                    return unread(line, "instanceof something that is no class of the model");
                };
                match &value {
                    Value::Obj(obj) => Ok(Value::Bool(obj.class == Some(*class))),
                    Value::Lib(_) => unread(line, "whether something of the library is of a class"),
                    _ => Ok(Value::Bool(false)),
                }
            }
            // `left === right`, where the two may be things made: `true`, `false`, or
            // nothing where it is not followed. One thing read twice is itself, and two
            // that hold other things are not one: of two made apart that hold the same,
            // whether the code made one of them from the other is not followed.
            "identical" => {
                let left = next();
                let right = next();
                let one = match (&left, &right) {
                    (Value::Arr(a), Value::Arr(b)) => Arc::ptr_eq(a, b),
                    (Value::Obj(a), Value::Obj(b)) => Arc::ptr_eq(a, b),
                    (Value::Fn(a), Value::Fn(b)) => Arc::ptr_eq(a, b),
                    (Value::Lib(a), Value::Lib(b)) => Arc::ptr_eq(a, b),
                    _ => false,
                };
                Ok(match left.same(&right) {
                    _ if one => Value::Bool(true),
                    Some(same) if !matches!(left, Value::Lib(_) | Value::Fn(_)) => Value::Bool(same),
                    None if !equal(&left, &right, crate::eval::Same::of(&self.names)) => Value::Bool(false),
                    _ => Value::Undef,
                })
            }
            // Whether something is an `Error`: nothing plain is, and what a class of the
            // model makes is not asked.
            "isError" => match next() {
                Value::Obj(obj) => match obj.class.map(|class| self.kind(class)) {
                    Some(crate::lower::Kind::DataError | crate::lower::Kind::DataTaggedError) => {
                        Ok(Value::Bool(true))
                    }
                    Some(
                        crate::lower::Kind::DataClass
                        | crate::lower::Kind::DataTagged
                        | crate::lower::Kind::Class
                        | crate::lower::Kind::TaggedClass
                        | crate::lower::Kind::Event
                        | crate::lower::Kind::Command,
                    )
                    | None => Ok(Value::Bool(false)),
                    Some(_) => unread(line, "whether an instance of a class is an Error"),
                },
                Value::Lib(_) => unread(line, "whether something of the library is an Error"),
                _ => Ok(Value::Bool(false)),
            },
            // A module of the prelude, by name: what `Data.taggedEnum()` gives.
            "module" => match next() {
                Value::Str(name) => Ok(lib(Lib::Module(self.names.met(&name)))),
                _ => unread(line, "a module with no name"),
            },
            // `new Class(...)`, of a class the library gives: what makes one is called. A
            // class is a function given the field that says it is one.
            "construct" => match next() {
                Value::Lib(inner) => match &*inner {
                    Lib::Callable(function, fields)
                        if self
                            .names
                            .find("\u{1}class")
                            .is_some_and(|key| fields.get(key).is_some()) =>
                    {
                        self.call(function, args, line, host)
                    }
                    _ => unread(
                        line,
                        "new of something of the library that the engine makes none of",
                    ),
                },
                _ => unread(line, "new of something that is no class"),
            },
            // How an effect ended that failed, with the cause it failed for.
            "ended" => Ok(self.ended(next())),
            "callable" => match (next(), next()) {
                (function, Value::Obj(fields)) => Ok(lib(Lib::Callable(function, fields))),
                _ => unread(line, "a function given fields that are no object"),
            },
            // `Option.gen(function* () { ... })`: the function is run, each `yield*` giving
            // what an option or a result holds, and the first that holds nothing ends it.
            "gen" => {
                let wanted = match next() {
                    Value::Str(wanted) if &*wanted == "Option" => "Option",
                    _ => "Result",
                };
                let Value::Fn(closure) = next() else {
                    return unread(
                        line,
                        format!("{wanted}.gen of something that is no generator function"),
                    );
                };
                let before = YIELDING.with(|yielding| yielding.replace(Some(wanted)));
                let ran = self.run_closure(&closure, host);
                YIELDING.with(|yielding| yielding.set(before));
                match ran {
                    Ok(value) if wanted == "Option" => Ok(self.some(value)),
                    Ok(value) => Ok(self.tagged("Success", "success", value)),
                    Err(crate::eval::Stop::Reject(ended)) => Ok(ended),
                    Err(stop) => Err(stop),
                }
            }
            "isEffect" => match next() {
                Value::Lib(inner) => match &*inner {
                    Lib::Effect(_) => Ok(Value::Bool(true)),
                    Lib::Member(module, member)
                        if self.names.text(*module) == "Effect" && self.names.text(*member) == "void" =>
                    {
                        Ok(Value::Bool(true))
                    }
                    Lib::Member(..)
                    | Lib::Dual(..)
                    | Lib::Curried(..)
                    | Lib::Native(_)
                    | Lib::Callable(..)
                    | Lib::Op(_)
                    | Lib::Partial(..)
                    | Lib::Tagged(..) => Ok(Value::Bool(false)),
                    _ => unread(line, "whether something of the library is an effect"),
                },
                _ => Ok(Value::Bool(false)),
            },
            "isFinite" => Ok(Value::Bool(
                matches!(next(), Value::Num(number) if number.is_finite()),
            )),
            "isNaN" => Ok(Value::Bool(
                matches!(next(), Value::Num(number) if number.is_nan()),
            )),
            "isSafeInteger" => Ok(Value::Bool(matches!(
                next(),
                Value::Num(number)
                    if number.is_finite() && number.fract() == 0.0 && number.abs() <= 9_007_199_254_740_991.0
            ))),
            // `BigInt(value)`: a whole number, a text of digits or a truth, as a whole number
            // of any size. Anything else throws.
            "bigint" => match next() {
                Value::Big(value) => Ok(Value::Big(value)),
                // A whole number is held as it is, every bit of it.
                Value::Num(number) if number.is_finite() && number.fract() == 0.0 => {
                    Ok(Value::big(crate::ir::whole_of(number)))
                }
                Value::Bool(value) => Ok(Value::big(crate::ir::Whole::from(u8::from(value)))),
                Value::Str(text) => match whole(text.trim_matches(blank)) {
                    Some(Some(value)) => Ok(Value::big(value)),
                    Some(None) => unread(
                        line,
                        "BigInt of a text that writes a whole number too big to hold",
                    ),
                    None => unread(line, "BigInt of a text that is no whole number, which throws"),
                },
                _ => unread(line, "BigInt of something that is no whole number, which throws"),
            },
            "isInteger" => Ok(Value::Bool(
                matches!(next(), Value::Num(number) if number.is_finite() && number.fract() == 0.0),
            )),
            _ => unread(
                line,
                format!("Internal.{name}, which the engine has no model for"),
            ),
        }
    }

    /// What a text is asked. A text is read by its halves of sixteen bits, as JavaScript
    /// reads it: one cut through the middle of a letter is no text the engine holds.
    pub(crate) fn text_method(&self, text: &str, name: &str, args: &[Value], line: u32) -> Res<Value> {
        // What it is asked about is a text: JavaScript makes one of anything else.
        let asked = |at: usize| match args.get(at) {
            Some(Value::Str(other)) => Ok(other.clone()),
            _ => unread(
                line,
                format!(".{name} of a text, given something that is not a text"),
            ),
        };
        let most = |count: usize| match args.len() <= count {
            true => Ok(()),
            false => unread(line, format!(".{name} of a text, given more than it takes")),
        };
        // A place: a whole number, where what is not there is `otherwise`.
        let place = |at: usize, otherwise: f64| match args.get(at) {
            None | Some(Value::Undef) => Ok(otherwise),
            Some(Value::Num(at)) if at.is_nan() => Ok(0.0),
            Some(Value::Num(at)) => Ok(at.trunc()),
            Some(_) => unread(line, format!(".{name} of a text, at something that is no number")),
        };
        let halves: Vec<u16> = text.encode_utf16().collect();
        let length = halves.len() as f64;
        let cut = |from: f64, to: f64| -> Res<Value> {
            let (from, to) = (from.clamp(0.0, length) as usize, to.clamp(0.0, length) as usize);
            if from >= to {
                return Ok(Value::str(""));
            }
            match String::from_utf16(&halves[from..to]) {
                Ok(part) => Ok(Value::str(&part)),
                Err(_) => unread(line, "half a letter cut out of a text"),
            }
        };
        // Where one run of halves is found in another, looking from a place on or back.
        let find = |needle: &[u16], from: usize, back: bool| -> Option<usize> {
            if needle.len() > halves.len() {
                return None;
            }
            let last = halves.len() - needle.len();
            if back {
                (0..=from.min(last))
                    .rev()
                    .find(|at| halves[*at..].starts_with(needle))
            } else {
                (from..=last).find(|at| halves[*at..].starts_with(needle))
            }
        };
        let count = |at: usize| match args.get(at) {
            Some(Value::Num(count)) if count.is_nan() => Ok(0.0),
            Some(Value::Num(count)) => Ok(count.trunc()),
            None | Some(Value::Undef) => Ok(0.0),
            Some(_) => unread(line, format!(".{name} of a text, by something that is no number")),
        };
        Ok(match name {
            // Each may be given where to look from, or for `endsWith` where the text ends.
            "startsWith" | "endsWith" | "includes" => {
                most(2)?;
                let other: Vec<u16> = asked(0)?.encode_utf16().collect();
                let at = place(1, if name == "endsWith" { length } else { 0.0 })?.clamp(0.0, length) as usize;
                Value::Bool(match name {
                    "startsWith" => halves[at..].starts_with(&other),
                    "endsWith" => halves[..at].ends_with(&other),
                    _ => find(&other, at, false).is_some(),
                })
            }
            "trim" | "trimStart" | "trimEnd" | "toLowerCase" | "toUpperCase" => {
                most(0)?;
                match name {
                    "trim" => Value::str(text.trim_matches(blank)),
                    "trimStart" => Value::str(text.trim_start_matches(blank)),
                    "trimEnd" => Value::str(text.trim_end_matches(blank)),
                    "toLowerCase" => Value::str(&text.to_lowercase()),
                    _ => Value::str(&text.to_uppercase()),
                }
            }
            // `text.slice(from, to)`: a place below nothing counts from the end.
            "slice" => {
                most(2)?;
                let end = |at: f64| if at < 0.0 { (length + at).max(0.0) } else { at };
                return cut(end(place(0, 0.0)?), end(place(1, length)?));
            }
            // `text.substring(from, to)`: a place below nothing is the start, and the two
            // are taken in order.
            "substring" => {
                most(2)?;
                let (from, to) = (place(0, 0.0)?.max(0.0), place(1, length)?.max(0.0));
                return cut(from.min(to), from.max(to));
            }
            "indexOf" | "lastIndexOf" => {
                most(2)?;
                let needle: Vec<u16> = asked(0)?.encode_utf16().collect();
                let back = name == "lastIndexOf";
                let from = place(1, if back { length } else { 0.0 })?.clamp(0.0, length) as usize;
                Value::Num(find(&needle, from, back).map_or(-1.0, |at| at as f64))
            }
            "charAt" | "at" => {
                most(1)?;
                let at = place(0, 0.0)?;
                let at = if name == "at" && at < 0.0 { length + at } else { at };
                if at < 0.0 || at >= length {
                    return Ok(if name == "at" {
                        Value::Undef
                    } else {
                        Value::str("")
                    });
                }
                return cut(at, at + 1.0);
            }
            "charCodeAt" => {
                most(1)?;
                let at = place(0, 0.0)?;
                Value::Num(if at < 0.0 || at >= length {
                    f64::NAN
                } else {
                    f64::from(halves[at as usize])
                })
            }
            "codePointAt" => {
                most(1)?;
                let at = place(0, 0.0)?;
                if at < 0.0 || at >= length {
                    return Ok(Value::Undef);
                }
                let at = at as usize;
                let first = halves[at];
                match (first, halves.get(at + 1)) {
                    (0xd800..=0xdbff, Some(second @ 0xdc00..=0xdfff)) => Value::Num(f64::from(
                        0x10000 + ((u32::from(first) - 0xd800) << 10) + (u32::from(*second) - 0xdc00),
                    )),
                    _ => Value::Num(f64::from(first)),
                }
            }
            "padStart" | "padEnd" => {
                most(2)?;
                let to = count(0)?;
                let with: Vec<u16> = match args.get(1) {
                    None | Some(Value::Undef) => vec![32],
                    Some(Value::Str(with)) => with.encode_utf16().collect(),
                    Some(_) => {
                        return unread(line, format!(".{name} of a text, with something that is no text"));
                    }
                };
                if to <= length || with.is_empty() {
                    return Ok(Value::str(text));
                }
                if to > 10_000.0 {
                    return unread(line, format!(".{name} of a text, to more than ten thousand"));
                }
                let pad: Vec<u16> = with
                    .iter()
                    .copied()
                    .cycle()
                    .take((to - length) as usize)
                    .collect();
                let Ok(pad) = String::from_utf16(&pad) else {
                    return unread(line, "half a letter cut out of a text");
                };
                Value::str(&if name == "padStart" {
                    format!("{pad}{text}")
                } else {
                    format!("{text}{pad}")
                })
            }
            "repeat" => {
                most(1)?;
                let times = count(0)?;
                if times < 0.0 || !times.is_finite() {
                    return unread(
                        line,
                        ".repeat of a text, a count of times below none, which throws",
                    );
                }
                if times * length > 100_000.0 {
                    return unread(line, ".repeat of a text, to more than a hundred thousand");
                }
                Value::str(&text.repeat(times as usize))
            }
            // What is looked for is a text: the first of it, or each of it, is put in the
            // other's place. `$` in what is put there is a pattern of its own, and is not followed.
            "replace" | "replaceAll" => {
                most(2)?;
                let (from, to) = (asked(0)?, asked(1)?);
                if to.contains('$') {
                    return unread(line, format!(".{name} of a text, with a `$` in what is put in"));
                }
                Value::str(&if name == "replaceAll" {
                    if from.is_empty() {
                        // Between every two halves, and at both ends.
                        let mut out = String::new();
                        for letter in text.chars() {
                            if letter.len_utf16() > 1 {
                                return unread(line, "half a letter cut out of a text");
                            }
                            out.push_str(&to);
                            out.push(letter);
                        }
                        out.push_str(&to);
                        out
                    } else {
                        text.replace(&*from, &to)
                    }
                } else {
                    text.replacen(&*from, &to, 1)
                })
            }
            "concat" => {
                let mut out = text.to_string();
                for arg in args {
                    match arg.text() {
                        Some(part) => out.push_str(&part),
                        None => return unread(line, ".concat of a text, with something made"),
                    }
                }
                Value::str(&out)
            }
            // `text.split(by)`: with nothing to split by it is the text, and by an empty
            // text it is each half.
            "split" => {
                most(2)?;
                let limit = match args.get(1) {
                    None | Some(Value::Undef) => usize::MAX,
                    Some(Value::Num(limit)) if *limit >= 0.0 && limit.fract() == 0.0 => *limit as usize,
                    Some(_) => {
                        return unread(line, ".split of a text, to a count the engine does not follow");
                    }
                };
                let parts: Vec<Value> = match args.first() {
                    None | Some(Value::Undef) => vec![Value::str(text)],
                    Some(Value::Str(by)) if by.is_empty() => {
                        let mut parts = Vec::with_capacity(halves.len());
                        for letter in text.chars() {
                            if letter.len_utf16() > 1 {
                                return unread(line, "half a letter cut out of a text");
                            }
                            parts.push(Value::str(&letter.to_string()));
                        }
                        parts
                    }
                    Some(Value::Str(by)) => text.split(&**by).map(Value::str).collect(),
                    Some(_) => return unread(line, ".split of a text, by something that is no text"),
                };
                Value::Arr(Arc::new(parts.into_iter().take(limit).collect()))
            }
            _ => {
                return unread(
                    line,
                    format!(".{name} of a text, which the engine has no model for"),
                );
            }
        })
    }
}

/// The time a date holds of a number: whole, towards nought, and none past what a date
/// can be, a hundred million days either side of 1970.
fn clipped(time: f64) -> f64 {
    if !time.is_finite() || time.abs() > 8.64e15 {
        f64::NAN
    } else {
        time.trunc() + 0.0
    }
}

/// The year, the month from one and the day of a count of days since 1970, by the calendar
/// every year follows.
fn civil_of(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

/// The count of days since 1970 of a year, a month from one and a day.
fn days_to(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The biggest whole number whose power of a degree is not past one above nought.
fn root(whole: &crate::ir::Whole, degree: u32) -> crate::ir::Whole {
    use crate::ir::Whole;
    if degree == 1 {
        return whole.clone();
    }
    if degree == 2 {
        return whole.sqrt();
    }
    // It is written in no more bits than this: found between nought and the first number
    // past them, by halves. A number to the degree is past the one given where it is
    // written in more bits than that one has, which is asked before it is multiplied out.
    let most = whole.bits() / u64::from(degree) + 1;
    if most > 4_096 {
        return whole.nth_root(degree);
    }
    let (mut low, mut high) = (Whole::from(0u8), Whole::from(1u8) << (most as usize));
    while &high - &low > Whole::from(1u8) {
        let middle: Whole = (&low + &high) >> 1usize;
        let past = (middle.bits() - 1) * u64::from(degree) >= whole.bits()
            || num_traits::Pow::pow(&middle, degree) > *whole;
        if past {
            high = middle;
        } else {
            low = middle;
        }
    }
    low
}

/// The errors the library makes: each is an effect that fails with itself.
pub const ERRORS: &[&str] = &[
    "NoSuchElementError",
    "TimeoutError",
    "IllegalArgumentError",
    "ExceededCapacityError",
    "UnknownError",
    "GraphError",
];

/// Fields the library keeps on what it makes, which the engine holds another way: one
/// read is there in the library, and is not here to answer.
pub const KEPT: &[(&str, &[&str])] = &[
    ("BigDecimal", &["normalized"]),
    ("BrandError", &["message"]),
    ("Chunk", &["depth", "left", "right", "backing"]),
    (
        "Context",
        &[
            "mapUnsafe",
            "cacheRoot",
            "base",
            "overlay",
            "depth",
            "maxDepth",
            "baseHits",
            "_flat",
        ],
    ),
    (
        "DateTime",
        &["partsUtc", "adjustedEpochMilliseconds", "partsAdjusted"],
    ),
    ("HashMap", &["_root", "_size", "_editable", "_edit"]),
    ("HashSet", &["keyMap"]),
    (
        "Graph",
        &[
            "nodes",
            "edges",
            "adjacency",
            "reverseAdjacency",
            "nextNodeIndex",
            "nextEdgeIndex",
            "acyclic",
            "transforming",
        ],
    ),
    ("GraphError", &["stack"]),
    ("Walker", &[]),
    ("Trie", &["_root", "_empty", "_count"]),
    ("Reason", &["annotations"]),
    ("NoSuchElementError", &["stack"]),
    ("TimeoutError", &["stack"]),
    ("IllegalArgumentError", &["stack"]),
    ("ExceededCapacityError", &["stack"]),
    ("UnknownError", &["stack"]),
];

/// The whole number a text writes, with the blanks around it gone, as `BigInt` reads one:
/// digits with a sign before them or none, or digits of another base after `0x`, `0o` or
/// `0b`, and nought for no text at all. Nothing for a text that writes none, and nothing
/// held for one too big to hold here.
fn whole(text: &str) -> Option<Option<crate::ir::Whole>> {
    use crate::ir::Whole;
    if text.is_empty() {
        return Some(Some(Whole::from(0u8)));
    }
    let lower = text.get(..2).map(str::to_ascii_lowercase);
    let (digits, radix, negative) = match lower.as_deref() {
        Some("0x") => (&text[2..], 16, false),
        Some("0o") => (&text[2..], 8, false),
        Some("0b") => (&text[2..], 2, false),
        _ => match text.strip_prefix('-') {
            Some(rest) => (rest, 10, true),
            None => (text.strip_prefix('+').unwrap_or(text), 10, false),
        },
    };
    if digits.is_empty() || !digits.chars().all(|digit| digit.is_digit(radix)) {
        return None;
    }
    // One of more digits than are worth holding is not read.
    if digits.len() as u64 > crate::ir::MOST_BITS / 4 {
        return Some(None);
    }
    let value = Whole::parse_bytes(digits.as_bytes(), radix)?;
    Some(Some(if negative { -value } else { value }))
}

/// What a text and a regular expression are asked of each other. A text is read by its
/// halves of sixteen bits, as JavaScript reads it.
impl Program {
    fn halves(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn text_of(halves: &[u16], line: u32) -> Res<Value> {
        match String::from_utf16(halves) {
            Ok(text) => Ok(Value::str(&text)),
            Err(_) => unread(line, "half a letter cut out of a text by a regular expression"),
        }
    }

    /// The first match from a place, where finding it does not take too long.
    fn found(
        regex: &crate::regex::Regex,
        input: &[u16],
        from: usize,
        sticky: bool,
        line: u32,
    ) -> Res<Option<crate::regex::Match>> {
        match regex.exec(input, from, sticky) {
            Ok(found) => Ok(found),
            Err(why) => unread(line, why),
        }
    }

    /// Every match, one after another, none over another: an empty one is stepped past.
    fn every(regex: &crate::regex::Regex, input: &[u16], line: u32) -> Res<Vec<crate::regex::Match>> {
        let mut all = Vec::new();
        let mut from = 0;
        while from <= input.len() {
            let Some(found) = Self::found(regex, input, from, false, line)? else {
                break;
            };
            from = if found.end == found.start {
                regex.after(input, found.end)
            } else {
                found.end
            };
            all.push(found);
        }
        Ok(all)
    }

    /// A match as a list: what it matched, then what each group did, nothing for a group
    /// that matched nothing.
    fn groups(input: &[u16], found: &crate::regex::Match, line: u32) -> Res<Value> {
        let mut out = vec![Self::text_of(&input[found.start..found.end], line)?];
        for group in found.groups.iter().skip(1) {
            out.push(match group {
                Some((from, to)) => Self::text_of(&input[*from..*to], line)?,
                None => Value::Undef,
            });
        }
        Ok(Value::Arr(Arc::new(out)))
    }

    /// A regular expression that remembers where it left off, and is changed by being
    /// asked: one with the `y` flag always, and one with `g` where it is asked itself.
    fn remembers(regex: &crate::regex::Regex, itself: bool, line: u32) -> Res<()> {
        if regex.flags.sticky || (itself && regex.flags.global) {
            return unread(
                line,
                "a regular expression that remembers where it left off, which changes it in place",
            );
        }
        Ok(())
    }

    /// `regex.test(text)` and `regex.exec(text)`.
    pub(crate) fn regex_method(
        &self,
        regex: &crate::regex::Regex,
        name: &str,
        args: &[Value],
        line: u32,
    ) -> Res<Value> {
        let Some(Value::Str(text)) = args.first() else {
            return unread(
                line,
                format!(".{name} of a regular expression, given something that is no text"),
            );
        };
        Self::remembers(regex, true, line)?;
        let input = Self::halves(text);
        let found = Self::found(regex, &input, 0, false, line)?;
        match (name, found) {
            ("test", found) => Ok(Value::Bool(found.is_some())),
            ("exec", Some(found)) => Self::groups(&input, &found, line),
            ("exec", None) => Ok(Value::Null),
            _ => unread(
                line,
                format!(".{name} of a regular expression, which the engine does not answer"),
            ),
        }
    }

    /// What replaces a match, written as a text: `$1`, `$&` and the like are what they name.
    fn replacement(
        regex: &crate::regex::Regex,
        with: &[u16],
        input: &[u16],
        found: &crate::regex::Match,
    ) -> Vec<u16> {
        let group = |at: usize| found.groups.get(at).copied().flatten();
        let digit = |unit: Option<&u16>| unit.and_then(|unit| char::from_u32(u32::from(*unit))?.to_digit(10));
        let mut out = Vec::new();
        let mut at = 0;
        while at < with.len() {
            let unit = with[at];
            if unit != u16::from(b'$') || at + 1 == with.len() {
                out.push(unit);
                at += 1;
                continue;
            }
            match char::from_u32(u32::from(with[at + 1])) {
                Some('$') => {
                    out.push(unit);
                    at += 2;
                }
                Some('&') => {
                    out.extend(&input[found.start..found.end]);
                    at += 2;
                }
                Some('`') => {
                    out.extend(&input[..found.start]);
                    at += 2;
                }
                Some('\'') => {
                    out.extend(&input[found.end..]);
                    at += 2;
                }
                Some(first) if first.is_ascii_digit() => {
                    let one = digit(with.get(at + 1)).unwrap_or(0) as usize;
                    let two = digit(with.get(at + 2)).map(|second| one * 10 + second as usize);
                    // Two digits where they name a group, and one where only that does.
                    let (named, length) = match two {
                        Some(two) if (1..=regex.groups).contains(&two) => (Some(two), 3),
                        _ if (1..=regex.groups).contains(&one) => (Some(one), 2),
                        _ => (None, 1),
                    };
                    match named {
                        Some(named) => {
                            if let Some((from, to)) = group(named) {
                                out.extend(&input[from..to]);
                            }
                            at += length;
                        }
                        None => {
                            out.push(unit);
                            at += 1;
                        }
                    }
                }
                Some('<') if !regex.names.is_empty() => {
                    let close = with[at + 2..].iter().position(|unit| *unit == u16::from(b'>'));
                    match close {
                        Some(close) => {
                            let name = String::from_utf16_lossy(&with[at + 2..at + 2 + close]);
                            if let Some((_, place)) = regex.names.iter().find(|(held, _)| *held == name)
                                && let Some((from, to)) = group(*place)
                            {
                                out.extend(&input[from..to]);
                            }
                            at += close + 3;
                        }
                        None => {
                            out.push(unit);
                            at += 1;
                        }
                    }
                }
                _ => {
                    out.push(unit);
                    at += 1;
                }
            }
        }
        out
    }

    /// What a text is asked with a regular expression: nothing where it is asked something
    /// else, or with no regular expression.
    pub(crate) fn text_regex(
        &self,
        text: &str,
        name: &str,
        args: &[Value],
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Option<Res<Value>> {
        let made;
        let regex: &crate::regex::Regex = match (name, args.first()) {
            (
                "match" | "matchAll" | "search" | "replace" | "replaceAll" | "split",
                Some(Value::Lib(inner)),
            ) => match &**inner {
                Lib::Regex(regex) => regex,
                _ => return None,
            },
            // A text given where a regular expression is asked for is read as one.
            ("match" | "matchAll" | "search", Some(Value::Str(pattern))) => {
                let flags = if name == "matchAll" { "g" } else { "" };
                match crate::regex::Regex::new(pattern, flags) {
                    Ok(regex) => {
                        made = regex;
                        &made
                    }
                    Err(why) => return Some(unread(line, why)),
                }
            }
            ("match" | "matchAll" | "search", _) => {
                return Some(unread(
                    line,
                    format!(".{name} of a text, given something that is no regular expression and no text"),
                ));
            }
            _ => return None,
        };
        Some(self.asked_with(text, name, regex, args, line, host))
    }

    fn asked_with(
        &self,
        text: &str,
        name: &str,
        regex: &crate::regex::Regex,
        args: &[Value],
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        Self::remembers(regex, false, line)?;
        let input = Self::halves(text);
        match name {
            "search" => Ok(Value::Num(match Self::found(regex, &input, 0, false, line)? {
                Some(found) => found.start as f64,
                None => -1.0,
            })),
            "match" if !regex.flags.global => match Self::found(regex, &input, 0, false, line)? {
                Some(found) => Self::groups(&input, &found, line),
                None => Ok(Value::Null),
            },
            "match" => {
                let all = Self::every(regex, &input, line)?;
                if all.is_empty() {
                    return Ok(Value::Null);
                }
                let mut out = Vec::with_capacity(all.len());
                for found in &all {
                    out.push(Self::text_of(&input[found.start..found.end], line)?);
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "matchAll" => {
                if !regex.flags.global {
                    return unread(
                        line,
                        ".matchAll with a regular expression that has no g flag, which throws",
                    );
                }
                let mut out = Vec::new();
                for found in &Self::every(regex, &input, line)? {
                    out.push(Self::groups(&input, found, line)?);
                }
                // What it gives is only to loop over.
                Ok(self.made_of(
                    "Iterable",
                    vec![(self.names.met("\u{1}iterate"), Value::Arr(Arc::new(out)))],
                ))
            }
            "replace" | "replaceAll" => {
                if name == "replaceAll" && !regex.flags.global {
                    return unread(
                        line,
                        ".replaceAll with a regular expression that has no g flag, which throws",
                    );
                }
                let all = if regex.flags.global {
                    Self::every(regex, &input, line)?
                } else {
                    Self::found(regex, &input, 0, false, line)?.into_iter().collect()
                };
                let mut out: Vec<u16> = Vec::with_capacity(input.len());
                let mut from = 0;
                for found in &all {
                    out.extend(&input[from..found.start]);
                    match args.get(1) {
                        Some(Value::Str(with)) => {
                            out.extend(Self::replacement(regex, &Self::halves(with), &input, found));
                        }
                        Some(with @ (Value::Fn(_) | Value::Lib(_))) => {
                            // Given what matched, what each group did, where, and the text.
                            let Value::Arr(groups) = Self::groups(&input, found, line)? else {
                                return unread(line, "a match that is no list");
                            };
                            let mut given = groups.as_ref().clone();
                            given.push(Value::Num(found.start as f64));
                            given.push(Value::str(text));
                            if !regex.names.is_empty() {
                                return unread(
                                    line,
                                    "a function that replaces a match of named groups, which is given them by name",
                                );
                            }
                            match self.call(with, given, line, host)?.text() {
                                Some(made) => out.extend(Self::halves(&made)),
                                None => return unread(line, "something made, put in the place of a match"),
                            }
                        }
                        _ => {
                            return unread(
                                line,
                                format!(".{name} of a text, with something that is no text and no function"),
                            );
                        }
                    }
                    from = found.end;
                }
                out.extend(&input[from..]);
                Self::text_of(&out, line)
            }
            "split" => {
                if !matches!(args.get(1), None | Some(Value::Undef)) {
                    return unread(line, ".split of a text at a regular expression, up to a count");
                }
                // With no text, one piece where nothing matches and none where something does.
                if input.is_empty() {
                    return Ok(Value::Arr(Arc::new(
                        match Self::found(regex, &input, 0, true, line)? {
                            Some(_) => Vec::new(),
                            None => vec![Value::str("")],
                        },
                    )));
                }
                let mut out = Vec::new();
                let (mut piece, mut at) = (0, 0);
                while at < input.len() {
                    match Self::found(regex, &input, at, true, line)? {
                        // A match that ends where the piece starts, or past the end, cuts nothing.
                        Some(found) if found.end != piece && found.end <= input.len() => {
                            out.push(Self::text_of(&input[piece..at], line)?);
                            for group in found.groups.iter().skip(1) {
                                out.push(match group {
                                    Some((from, to)) => Self::text_of(&input[*from..*to], line)?,
                                    None => Value::Undef,
                                });
                            }
                            piece = found.end;
                            at = piece;
                        }
                        _ => at = regex.after(&input, at),
                    }
                }
                out.push(Self::text_of(&input[piece..], line)?);
                Ok(Value::Arr(Arc::new(out)))
            }
            _ => unread(
                line,
                format!(".{name} of a text with a regular expression, which the engine does not answer"),
            ),
        }
    }
}
