//! `effect/Optic`, as the library runs it.
//!
//! An optic is the steps it was composed of. Reading goes through them from the first,
//! writing from the last, each step given what the one before it read, exactly as
//! `compileGet` and `compileSet` of the library do. A step that throws in JavaScript is
//! reported as code that was not run: nothing is made up for it.

use crate::eval::{Host, Program, Res, allows, lib, unread};
use crate::ir::*;
use crate::lower::Kind;
use std::sync::Arc;

/// What a read or a write through an optic gives: the value, or the issue it failed with.
pub type Got = Result<Value, Value>;

const INSTANCE: &str = "an optic's write into an instance of a class, which throws: an optic copies what it writes into, and refuses to copy an instance. Focus through Schema.toIso(Class)";

impl OpticKind {
    /// Reading can fail: there may be nothing to read.
    fn fails(self) -> bool {
        matches!(self, OpticKind::Prism | OpticKind::Optional)
    }
    /// Writing needs nothing of what was there before.
    fn free(self) -> bool {
        matches!(self, OpticKind::Iso | OpticKind::Prism)
    }
    fn then(self, next: OpticKind) -> OpticKind {
        match (self, next) {
            (OpticKind::Iso, next) => next,
            (kind, OpticKind::Iso) => kind,
            (kind, next) if kind == next => kind,
            _ => OpticKind::Optional,
        }
    }
}

impl Step {
    pub fn kind(&self) -> OpticKind {
        match self {
            Step::Path(_) | Step::OptionalKey(_) | Step::Pick(_) | Step::Omit(_) => OpticKind::Lens,
            Step::Tag(_) | Step::Checks(_) | Step::Some | Step::None | Step::Success | Step::Failure => {
                OpticKind::Prism
            }
            Step::At(_) | Step::Each(..) => OpticKind::Optional,
            Step::Entries | Step::Class(_) => OpticKind::Iso,
            Step::Made(kind, ..) => *kind,
        }
    }
}

/// The kind of an optic: what the kinds of its steps compose to.
pub fn kind_of(steps: &[Step]) -> OpticKind {
    steps
        .iter()
        .fold(OpticKind::Iso, |kind, step| kind.then(step.kind()))
}

/// One optic after another: two paths in a row are one path, and two lists of checks one.
pub fn composed(mut steps: Vec<Step>, more: &[Step]) -> Vec<Step> {
    for step in more {
        match (steps.last_mut(), step) {
            (Some(Step::Path(path)), Step::Path(next)) => path.extend(next.iter().copied()),
            (Some(Step::Checks(checks)), Step::Checks(next)) => checks.extend(next.iter().cloned()),
            _ => steps.push(step.clone()),
        }
    }
    steps
}

impl Program {
    fn issue(&self, tag: &str) -> Value {
        Value::Obj(Arc::new(Obj {
            class: None,
            fields: vec![(self.tag, Value::str(tag))],
        }))
    }

    /// A `Result`, as the code reads one: what a read or a write gave.
    pub fn result_of(&self, got: Got) -> Value {
        match got {
            Ok(value) => self.tagged("Success", "success", value),
            Err(issue) => self.tagged("Failure", "failure", issue),
        }
    }

    /// What a `Result` the code made holds.
    fn got_of(&self, result: &Value, line: u32) -> Res<Got> {
        let field = |key: &str| match result {
            Value::Obj(obj) => self
                .names
                .find(key)
                .and_then(|key| obj.get(key).cloned())
                .unwrap_or(Value::Undef),
            _ => Value::Undef,
        };
        match self.tag_of(result).as_deref() {
            Some("Success") => Ok(Ok(field("success"))),
            Some("Failure") => Ok(Err(field("failure"))),
            _ => unread(line, "an optic made of a function that gives no Result"),
        }
    }

    /// `whole[key]`, as JavaScript reads it of an object or a list.
    fn read(&self, whole: &Value, key: Sym, line: u32) -> Res<Value> {
        match whole {
            Value::Obj(obj) => Ok(obj.get(key).cloned().unwrap_or(Value::Undef)),
            Value::Arr(items) => Ok(match self.index_of(key) {
                Some(at) => items.get(at).cloned().unwrap_or(Value::Undef),
                None if self.names.text(key) == "length" => Value::Num(items.len() as f64),
                None => Value::Undef,
            }),
            Value::Undef | Value::Null => unread(
                line,
                format!(
                    "an optic's read of .{} of nothing, which throws",
                    self.names.text(key)
                ),
            ),
            _ => unread(line, "an optic's read into something that is no object"),
        }
    }

    /// The place in a list a key names, where it names one.
    fn index_of(&self, key: Sym) -> Option<usize> {
        let text = self.names.text(key);
        (!text.is_empty()
            && (text == "0" || !text.starts_with('0'))
            && text.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
    }

    /// Whether an object or a list has a key of its own.
    fn has(&self, whole: &Value, key: Sym, line: u32) -> Res<bool> {
        match whole {
            Value::Obj(obj) => Ok(obj.get(key).is_some()),
            Value::Arr(items) => Ok(self.index_of(key).is_some_and(|at| at < items.len())),
            Value::Undef | Value::Null => unread(line, "an optic's .at into nothing, which throws"),
            _ => Ok(false),
        }
    }

    /// A copy of `whole` with `key` holding `value`: the copy an optic writes into.
    fn written(&self, whole: &Value, key: Sym, value: Value, line: u32) -> Res<Value> {
        match whole {
            Value::Obj(obj) if obj.class.is_some() => unread(line, INSTANCE),
            Value::Obj(obj) => {
                let mut fields = obj.fields.clone();
                match fields.iter_mut().find(|(name, _)| *name == key) {
                    Some(field) => field.1 = value,
                    None => fields.push((key, value)),
                }
                Ok(Value::Obj(Arc::new(Obj { class: None, fields })))
            }
            Value::Arr(items) => match self.index_of(key) {
                Some(at) if at <= items.len() => {
                    let mut items = items.as_ref().clone();
                    if at == items.len() {
                        items.push(value);
                    } else {
                        items[at] = value;
                    }
                    Ok(Value::Arr(Arc::new(items)))
                }
                _ => unread(line, "an optic's write to a list at no place it has"),
            },
            _ => unread(
                line,
                "an optic's write into something that is no object, which throws",
            ),
        }
    }

    /// A copy of `whole` without `key`.
    fn without(&self, whole: &Value, key: Sym, line: u32) -> Res<Value> {
        match whole {
            Value::Obj(obj) if obj.class.is_some() => unread(line, INSTANCE),
            Value::Obj(obj) => Ok(Value::Obj(Arc::new(Obj {
                class: None,
                fields: obj
                    .fields
                    .iter()
                    .filter(|(name, _)| *name != key)
                    .cloned()
                    .collect(),
            }))),
            Value::Arr(items) => {
                let mut items = items.as_ref().clone();
                if let Some(at) = self.index_of(key).filter(|at| *at < items.len()) {
                    items.remove(at);
                }
                Ok(Value::Arr(Arc::new(items)))
            }
            _ => unread(
                line,
                "an optic's write into something that is no object, which throws",
            ),
        }
    }

    /// `Struct.pick(whole, keys)` and `Struct.omit(whole, keys)`: a plain record of some of
    /// its fields, in the order it holds them.
    fn part(&self, whole: &Value, keys: &[Sym], picked: bool, line: u32) -> Res<Vec<(Sym, Value)>> {
        match whole {
            Value::Obj(obj) => Ok(obj
                .fields
                .iter()
                .filter(|(name, _)| keys.contains(name) == picked)
                .cloned()
                .collect()),
            _ => unread(line, "an optic's pick or omit of something that is no record"),
        }
    }

    /// `{ ...base, ...over }`.
    fn spread(&self, mut base: Vec<(Sym, Value)>, over: &Value, line: u32) -> Res<Value> {
        let Value::Obj(over) = over else {
            return unread(
                line,
                "an optic's pick or omit written with something that is no record",
            );
        };
        for (name, value) in &over.fields {
            match base.iter_mut().find(|(held, _)| held == name) {
                Some(field) => field.1 = value.clone(),
                None => base.push((*name, value.clone())),
            }
        }
        Ok(Value::Obj(Arc::new(Obj {
            class: None,
            fields: base,
        })))
    }

    /// What a class made with `Schema.Class` or `Schema.TaggedClass` says its instances
    /// hold: nothing where the model declares no such class.
    fn class_type(&self, class: Sym) -> Option<crate::model::Type> {
        let declared = self.module.classes.get(&class)?;
        let fields = self
            .eval(declared.definition.as_ref()?, &Env::default(), &mut None)
            .ok()?;
        let tag = Value::str(self.names.text(declared.tag));
        let described = match declared.kind {
            Kind::TaggedClass => self.declared("TaggedStruct", &[tag, fields]),
            Kind::Class => self.declared("Struct", &[fields]),
            _ => None,
        }?;
        Some(described.ty.clone())
    }

    /// An instance of a schema's class made of these fields, as its constructor makes one:
    /// the fields the class declares, held to its checks. One the checks refuse throws.
    pub fn instantiate(&self, class: Sym, given: &Value, line: u32) -> Res<Value> {
        let name = self.names.text(class);
        let Some(ty) = self.class_type(class) else {
            return Ok(self.make(class, Some(given)));
        };
        // The constructor gives the tag itself: what is checked has it.
        let tagged = match (given, self.kind(class)) {
            (Value::Obj(obj), Kind::TaggedClass) if obj.get(self.tag).is_none() => {
                let mut fields = obj.fields.clone();
                let tag = self
                    .module
                    .classes
                    .get(&class)
                    .map_or(class, |declared| declared.tag);
                fields.push((self.tag, Value::str(self.names.text(tag))));
                Value::Obj(Arc::new(Obj { class: None, fields }))
            }
            _ => given.clone(),
        };
        // Fields held to a schema that is not read whole are taken as they are given, as an
        // event's are.
        match allows(&ty, &tagged, &self.names) {
            Some(false) => unread(
                line,
                format!("{name} made of fields its schema refuses, which throws"),
            ),
            _ => Ok(self.make(class, Some(given))),
        }
    }

    fn step_get(&self, step: &Step, whole: &Value, line: u32, host: &mut Option<&mut dyn Host>) -> Res<Got> {
        let no = |tag: &str| Ok(Err(self.issue(tag)));
        let held = |tag: &str, key: &str| match whole {
            Value::Obj(obj) if self.tag_of(whole).as_deref() == Some(tag) => Some(
                self.names
                    .find(key)
                    .and_then(|key| obj.get(key).cloned())
                    .unwrap_or(Value::Undef),
            ),
            _ => None,
        };
        match step {
            Step::Path(keys) => {
                let mut out = whole.clone();
                for key in keys {
                    out = self.read(&out, *key, line)?;
                }
                Ok(Ok(out))
            }
            Step::OptionalKey(key) => Ok(Ok(self.read(whole, *key, line)?)),
            Step::Tag(tag) => match whole {
                Value::Undef | Value::Null => unread(line, "an optic's .tag of nothing, which throws"),
                _ if self.tag_of(whole).as_deref() == Some(&**tag) => Ok(Ok(whole.clone())),
                _ => no("InvalidValue"),
            },
            Step::At(key) => {
                if self.has(whole, *key, line)? {
                    Ok(Ok(self.read(whole, *key, line)?))
                } else {
                    no("Pointer")
                }
            }
            Step::Pick(keys) | Step::Omit(keys) => {
                let fields = self.part(whole, keys, matches!(step, Step::Pick(_)), line)?;
                Ok(Ok(Value::Obj(Arc::new(Obj { class: None, fields }))))
            }
            Step::Checks(checks) => {
                for check in checks {
                    let passes = match check {
                        Value::Fn(_) => self.call(check, vec![whole.clone()], line, host)?.truthy(),
                        Value::Lib(inner) => match &**inner {
                            Lib::Schema(described) => match allows(&described.ty, whole, &self.names) {
                                Some(passes) => passes,
                                None => return unread(line, "an optic's check the engine does not read"),
                            },
                            _ => return unread(line, "an optic's check the engine does not read"),
                        },
                        _ => return unread(line, "an optic's check the engine does not read"),
                    };
                    if !passes {
                        return no("Composite");
                    }
                }
                Ok(Ok(whole.clone()))
            }
            Step::Some => Ok(held("Some", "value").ok_or_else(|| self.issue("Composite"))),
            Step::None => Ok(held("None", "value")
                .map(|_| Value::Undef)
                .ok_or_else(|| self.issue("Composite"))),
            Step::Success => Ok(held("Success", "success").ok_or_else(|| self.issue("Composite"))),
            Step::Failure => Ok(held("Failure", "failure").ok_or_else(|| self.issue("Composite"))),
            Step::Entries => match whole {
                Value::Obj(obj) => Ok(Ok(Value::Arr(Arc::new(
                    self.listed(obj)
                        .into_iter()
                        .map(|(name, value)| {
                            Value::Arr(Arc::new(vec![Value::str(self.names.text(*name)), value.clone()]))
                        })
                        .collect(),
                )))),
                _ => unread(line, "Optic.entries of something that is no record"),
            },
            Step::Made(kind, get, _) => {
                let got = self.call(get, vec![whole.clone()], line, host)?;
                if kind.fails() {
                    self.got_of(&got, line)
                } else {
                    Ok(Ok(got))
                }
            }
            Step::Each(outer, inner) => match self.optic_get(outer, whole, line, host)? {
                Err(issue) => Ok(Err(issue)),
                Ok(Value::Arr(items)) => {
                    let mut found = Vec::with_capacity(items.len());
                    for item in items.iter() {
                        if let Ok(part) = self.optic_get(inner, item, line, host)? {
                            found.push(part);
                        }
                    }
                    Ok(Ok(Value::Arr(Arc::new(found))))
                }
                Ok(_) => unread(line, "an optic's forEach over something that is no list"),
            },
            // An instance read as its fields: anything else is refused by the schema.
            Step::Class(class) => match whole {
                Value::Obj(obj) if obj.class == Some(*class) => Ok(Ok(Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: obj.fields.clone(),
                })))),
                _ => unread(
                    line,
                    format!(
                        "Schema.toIso({}) read of something that is no instance of it, which throws",
                        self.names.text(*class)
                    ),
                ),
            },
        }
    }

    fn step_set(
        &self,
        step: &Step,
        part: Value,
        source: Option<&Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Got> {
        let whole = || match source {
            Some(source) => Ok(source),
            None => unread(line, "an optic's write with nothing to write into"),
        };
        match step {
            Step::Path(keys) => {
                // Each object on the way is copied, from the outermost in, and the innermost
                // is given the part.
                let mut sources = vec![whole()?.clone()];
                for key in &keys[..keys.len().saturating_sub(1)] {
                    let next = self.read(&sources[sources.len() - 1], *key, line)?;
                    sources.push(next);
                }
                let mut part = part;
                for (key, source) in keys.iter().zip(&sources).rev() {
                    part = self.written(source, *key, part, line)?;
                }
                Ok(Ok(part))
            }
            Step::OptionalKey(key) => Ok(Ok(if matches!(part, Value::Undef) {
                self.without(whole()?, *key, line)?
            } else {
                self.written(whole()?, *key, part, line)?
            })),
            Step::Tag(_) | Step::Checks(_) => Ok(Ok(part)),
            Step::At(key) => {
                if self.has(whole()?, *key, line)? {
                    Ok(Ok(self.written(whole()?, *key, part, line)?))
                } else {
                    Ok(Err(self.issue("Pointer")))
                }
            }
            Step::Pick(keys) | Step::Omit(keys) => {
                let rest = self.part(whole()?, keys, matches!(step, Step::Omit(_)), line)?;
                Ok(Ok(self.spread(rest, &part, line)?))
            }
            Step::Some => Ok(Ok(self.some(part))),
            Step::None => Ok(Ok(self.tagged("None", "value", Value::Undef))),
            Step::Success => Ok(Ok(self.tagged("Success", "success", part))),
            Step::Failure => Ok(Ok(self.tagged("Failure", "failure", part))),
            Step::Entries => match &part {
                Value::Arr(pairs) => {
                    let mut fields: Vec<(Sym, Value)> = Vec::with_capacity(pairs.len());
                    for pair in pairs.iter() {
                        let (Value::Arr(pair), true) = (pair, true) else {
                            return unread(
                                line,
                                "Optic.entries written with something that is no list of pairs",
                            );
                        };
                        let Some(Value::Str(name)) = pair.first() else {
                            return unread(
                                line,
                                "Optic.entries written with something that is no list of pairs",
                            );
                        };
                        let name = self.names.met(name);
                        let value = pair.get(1).cloned().unwrap_or(Value::Undef);
                        match fields.iter_mut().find(|(held, _)| *held == name) {
                            Some(field) => field.1 = value,
                            None => fields.push((name, value)),
                        }
                    }
                    Ok(Ok(Value::Obj(Arc::new(Obj { class: None, fields }))))
                }
                _ => unread(
                    line,
                    "Optic.entries written with something that is no list of pairs",
                ),
            },
            Step::Made(kind, _, set) => match kind {
                OpticKind::Iso | OpticKind::Prism => Ok(Ok(self.call(set, vec![part], line, host)?)),
                OpticKind::Lens => Ok(Ok(self.call(set, vec![part, whole()?.clone()], line, host)?)),
                OpticKind::Optional => {
                    let made = self.call(set, vec![part, whole()?.clone()], line, host)?;
                    self.got_of(&made, line)
                }
            },
            Step::Each(outer, inner) => {
                let whole = whole()?;
                let items = match self.optic_get(outer, whole, line, host)? {
                    Err(issue) => return Ok(Err(issue)),
                    Ok(Value::Arr(items)) => items,
                    Ok(_) => return unread(line, "an optic's forEach over something that is no list"),
                };
                let Value::Arr(parts) = &part else {
                    return unread(line, "an optic's forEach written with something that is no list");
                };
                // The places the inner optic leads into: as many parts have to be given.
                let mut places = Vec::new();
                for (at, item) in items.iter().enumerate() {
                    if self.optic_get(inner, item, line, host)?.is_ok() {
                        places.push(at);
                    }
                }
                if parts.len() != places.len() {
                    return Ok(Err(self.issue("InvalidValue")));
                }
                let mut out = items.as_ref().clone();
                for (part, at) in parts.iter().zip(places) {
                    match self.optic_set(inner, part.clone(), Some(&items[at]), line, host)? {
                        Ok(made) => out[at] = made,
                        Err(_) => return Ok(Err(self.issue("Pointer"))),
                    }
                }
                self.optic_set(outer, Value::Arr(Arc::new(out)), Some(whole), line, host)
            }
            Step::Class(class) => Ok(Ok(self.instantiate(*class, &part, line)?)),
        }
    }

    /// `optic.getResult(whole)`: what the optic leads to, or why it leads nowhere.
    pub fn optic_get(
        &self,
        steps: &[Step],
        whole: &Value,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Got> {
        let mut at = whole.clone();
        for step in steps {
            match self.step_get(step, &at, line, host)? {
                Ok(next) => at = next,
                Err(issue) => return Ok(Err(issue)),
            }
        }
        Ok(Ok(at))
    }

    /// `optic.replaceResult(part, whole)`: the whole with the part the optic leads to given
    /// another value. An optic whose writes need nothing of what was there takes no whole.
    pub fn optic_set(
        &self,
        steps: &[Step],
        part: Value,
        whole: Option<&Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Got> {
        let mut part = part;
        if kind_of(steps).free() {
            for step in steps.iter().rev() {
                match self.step_set(step, part, None, line, host)? {
                    Ok(made) => part = made,
                    Err(issue) => return Ok(Err(issue)),
                }
            }
            return Ok(Ok(part));
        }
        let Some(whole) = whole else {
            return unread(line, "an optic's write with nothing to write into");
        };
        let mut sources = Vec::with_capacity(steps.len());
        let mut at = whole.clone();
        for step in steps {
            sources.push(at.clone());
            match self.step_get(step, &at, line, host)? {
                Ok(next) => at = next,
                Err(issue) => return Ok(Err(issue)),
            }
        }
        for (step, source) in steps.iter().zip(&sources).rev() {
            let source = (!step.kind().free()).then_some(source);
            match self.step_set(step, part, source, line, host)? {
                Ok(made) => part = made,
                Err(issue) => return Ok(Err(issue)),
            }
        }
        Ok(Ok(part))
    }

    /// `optic.replace(part, whole)`: the whole as it was where the optic leads nowhere.
    pub fn optic_replace(
        &self,
        steps: &[Step],
        part: Value,
        whole: &Value,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        Ok(self
            .optic_set(steps, part, Some(whole), line, host)?
            .unwrap_or_else(|_| whole.clone()))
    }

    /// `optic.modify(change)(whole)`, and `optic.modifyAll(change)(whole)` where `all`: the
    /// part the optic leads to, changed, or each thing in it.
    pub fn optic_modify(
        &self,
        steps: &[Step],
        change: &Value,
        all: bool,
        whole: &Value,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let part = match self.optic_get(steps, whole, line, host)? {
            Ok(part) => part,
            Err(_) => return Ok(whole.clone()),
        };
        let changed = if all {
            let Value::Arr(items) = &part else {
                return unread(line, "an optic's modifyAll of something that is no list");
            };
            let mut out = Vec::with_capacity(items.len());
            for (at, item) in items.iter().enumerate() {
                out.push(self.call(change, vec![item.clone(), Value::Num(at as f64)], line, host)?);
            }
            Value::Arr(Arc::new(out))
        } else {
            self.call(change, vec![part], line, host)?
        };
        self.optic_replace(steps, changed, whole, line, host)
    }

    /// The steps of an optic the code holds.
    pub fn steps_of<'v>(&self, value: &'v Value) -> Option<&'v [Step]> {
        match value {
            Value::Lib(inner) => match &**inner {
                Lib::Optic(steps) => Some(steps),
                _ => None,
            },
            _ => None,
        }
    }

    /// A key an optic is given, as the name of a field or a place.
    fn optic_key(&self, key: Option<&Value>, line: u32) -> Res<Sym> {
        match key {
            Some(Value::Str(key)) => Ok(self.names.met(key)),
            Some(Value::Num(at)) if at.fract() == 0.0 && *at >= 0.0 => Ok(self.names.met(&format!("{at}"))),
            _ => unread(line, "an optic into a key that is no name and no place"),
        }
    }

    fn optic_keys(&self, keys: Option<&Value>, line: u32) -> Res<Vec<Sym>> {
        match keys {
            Some(Value::Arr(keys)) => keys.iter().map(|key| self.optic_key(Some(key), line)).collect(),
            _ => unread(
                line,
                "an optic's pick or omit of something that is no list of keys",
            ),
        }
    }

    /// A method of an optic: one that makes another optic, or one that reads or writes.
    pub fn optic_method(
        &self,
        steps: &[Step],
        name: &str,
        mut args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let kind = kind_of(steps);
        let then = |step: Step| Ok(lib(Lib::Optic(composed(steps.to_vec(), &[step]))));
        let mut take = || {
            if args.is_empty() {
                Value::Undef
            } else {
                args.remove(0)
            }
        };
        match name {
            "key" => then(Step::Path(vec![self.optic_key(Some(&take()), line)?])),
            "optionalKey" => then(Step::OptionalKey(self.optic_key(Some(&take()), line)?)),
            "at" => then(Step::At(self.optic_key(Some(&take()), line)?)),
            "tag" => match take() {
                Value::Str(tag) => then(Step::Tag(tag)),
                _ => unread(line, "an optic's .tag of something that is no tag"),
            },
            "pick" => then(Step::Pick(self.optic_keys(Some(&take()), line)?)),
            "omit" => then(Step::Omit(self.optic_keys(Some(&take()), line)?)),
            "check" => then(Step::Checks(std::mem::take(&mut args))),
            "refine" => then(Step::Checks(vec![take()])),
            "compose" => match self.steps_of(&take()) {
                Some(more) => Ok(lib(Lib::Optic(composed(steps.to_vec(), more)))),
                None => unread(line, "an optic composed with something that is no optic"),
            },
            // The optic each thing in the list is read through is made once, of the identity.
            "forEach" => {
                let inner = self.call(&take(), vec![lib(Lib::Optic(Vec::new()))], line, host)?;
                match self.steps_of(&inner) {
                    Some(inner) => Ok(lib(Lib::Optic(vec![Step::Each(
                        Arc::new(steps.to_vec()),
                        Arc::new(inner.to_vec()),
                    )]))),
                    None => unread(line, "an optic's forEach with a function that gives no optic"),
                }
            }
            "get" if !kind.fails() => match self.optic_get(steps, &take(), line, host)? {
                Ok(part) => Ok(part),
                Err(_) => unread(line, "an optic's .get that leads nowhere"),
            },
            "set" if kind.free() => match self.optic_set(steps, take(), None, line, host)? {
                Ok(whole) => Ok(whole),
                Err(_) => unread(line, "an optic's .set that fails"),
            },
            "get" | "set" => unread(
                line,
                format!("an optic's .{name}, which an optic of this kind does not have: calling it throws"),
            ),
            "getResult" => {
                let got = self.optic_get(steps, &take(), line, host)?;
                Ok(self.result_of(got))
            }
            "replace" => {
                let part = take();
                self.optic_replace(steps, part, &take(), line, host)
            }
            "replaceResult" => {
                let part = take();
                let got = self.optic_set(steps, part, Some(&take()), line, host)?;
                Ok(self.result_of(got))
            }
            "modify" => Ok(lib(Lib::Modify(steps.to_vec(), take(), false))),
            "modifyAll" => Ok(lib(Lib::Modify(steps.to_vec(), take(), true))),
            _ => unread(
                line,
                format!("an optic's .{name}, which the engine has no model for"),
            ),
        }
    }

    /// A function of `effect/Optic`: nothing where it is none the engine runs.
    pub fn optic_function(
        &self,
        member: &str,
        mut args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Option<Res<Value>> {
        let one = |step: Step| Some(Ok(lib(Lib::Optic(vec![step]))));
        let made = |kind: OpticKind, args: &mut Vec<Value>| {
            if args.len() < 2 {
                return Some(unread(line, "an optic made of fewer than two functions"));
            }
            let get = args.remove(0);
            one(Step::Made(kind, get, args.remove(0)))
        };
        // Written with the value first, or without it: what is left is called with the value.
        let dual = |arity: usize, args: Vec<Value>| -> Option<Vec<Value>> {
            if args.len() >= arity { Some(args) } else { None }
        };
        let optic = |value: &Value| match self.steps_of(value) {
            Some(steps) => Ok(steps.to_vec()),
            None => unread(line, format!("Optic.{member} through something that is no optic")),
        };
        Some(match member {
            "id" => Ok(lib(Lib::Optic(Vec::new()))),
            "makeIso" => return made(OpticKind::Iso, &mut args),
            "makeLens" => return made(OpticKind::Lens, &mut args),
            "makePrism" => return made(OpticKind::Prism, &mut args),
            "makeOptional" => return made(OpticKind::Optional, &mut args),
            "fromChecks" => return one(Step::Checks(args)),
            "entries" => return one(Step::Entries),
            "some" => return one(Step::Some),
            "none" => return one(Step::None),
            "success" => return one(Step::Success),
            "failure" => return one(Step::Failure),
            "get" | "getResult" | "set" | "getAll" | "replace" | "replaceResult" | "modify" | "modifyAll" => {
                let arity = if matches!(member, "replace" | "replaceResult" | "modify" | "modifyAll") {
                    3
                } else {
                    2
                };
                let Some(mut args) = dual(arity, args.clone()) else {
                    return Some(Ok(lib(Lib::Partial(
                        self.names.met("Optic"),
                        self.names.met(member),
                        args,
                    ))));
                };
                let whole = args.remove(0);
                let steps = match optic(&args.remove(0)) {
                    Ok(steps) => steps,
                    Err(stop) => return Some(Err(stop)),
                };
                match member {
                    "get" | "getResult" => self.optic_method(&steps, member, vec![whole], line, host),
                    "set" => self.optic_method(&steps, member, vec![whole], line, host),
                    "getAll" => self
                        .optic_get(&steps, &whole, line, host)
                        .and_then(|got| match got {
                            Ok(Value::Arr(items)) => Ok(Value::Arr(items)),
                            Ok(_) => unread(line, "Optic.getAll of something that is no list"),
                            Err(_) => Ok(Value::Arr(Arc::new(Vec::new()))),
                        }),
                    "replace" | "replaceResult" => {
                        self.optic_method(&steps, member, vec![args.remove(0), whole], line, host)
                    }
                    _ => {
                        self.optic_modify(&steps, &args.remove(0), member == "modifyAll", &whole, line, host)
                    }
                }
            }
            _ => return None,
        })
    }
}
