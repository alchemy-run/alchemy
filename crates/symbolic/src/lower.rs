//! Reads a model's TypeScript with oxc and lowers what it declares.
//!
//! oxc parses the file. The tree is taken as ESTree, which is the same shape
//! whatever version of oxc wrote it, and each handler is lowered once to
//! `ir`. Nothing after this file looks at the source.

use crate::ir::*;
use oxc_allocator::Allocator;
use oxc_parser::Parser;
use oxc_span::SourceType;
use rustc_hash::FxHashMap;
use serde_json::Value as Json;
use std::sync::Arc;

/// What a class of the model is, by what it extends: `Domain.Aggregate(...)` and so on.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Aggregate,
    Event,
    Command,
    Rejection,
    Policy,
    Saga,
    Model,
    /// A request context: who is calling, and the like.
    Context,
    /// A system outside the model, which answers what its schema allows.
    External,
    Decision,
    View,
    Projection,
    /// Something that changes what an aggregate's instances recorded.
    Rewrite,
    /// Something that puts what an instance recorded into fewer events.
    Compaction,
    /// A class of `Schema.Class`: its instances hold the fields it declares.
    Class,
    /// A class of `Schema.TaggedClass`: its instances hold its tag too.
    TaggedClass,
    /// A class of `Data.Class` or `Data.Error`: its instances hold what they are made with.
    DataClass,
    DataError,
    /// A class of `Data.TaggedClass` or `Data.TaggedError`: its tag comes after its fields.
    DataTagged,
    DataTaggedError,
    Other,
}

/// What a function that takes nothing gives, where that is all it does: `() => ({ ... })`,
/// or one whose whole body returns it. Anything else, as it is.
fn thunked(node: &Json) -> &Json {
    let function = matches!(
        node["type"].as_str(),
        Some("ArrowFunctionExpression" | "FunctionExpression")
    ) && node["params"].as_array().is_some_and(|params| params.is_empty());
    if !function {
        return node;
    }
    let mut body = &node["body"];
    if body["type"] == "FunctionBody" || body["type"] == "BlockStatement" {
        match body["body"].as_array().map(Vec::as_slice) {
            Some([only]) if only["type"] == "ReturnStatement" && !only["argument"].is_null() => {
                body = &only["argument"];
            }
            _ => return node,
        }
    }
    while body["type"] == "ParenthesizedExpression" {
        body = &body["expression"];
    }
    if body["type"] == "ObjectExpression" {
        body
    } else {
        node
    }
}

pub struct Declared {
    pub kind: Kind,
    /// The name the declaration gives it: `Domain.Event("Opened", ...)`.
    pub tag: Sym,
    /// The object it was declared with, lowered: an aggregate's holds `decide` and `evolve`.
    pub definition: Option<Expr>,
    /// The fields an instance of it is made of, lowered: what its schema gives one left out.
    pub schema: Option<Expr>,
    /// The fields an event, a rejection or a command is declared with, in the order they are
    /// written: the order an instance holds them in, whatever order it was made with.
    /// Nothing where they are not written out where the class is declared.
    pub order: Option<Vec<Sym>>,
}

/// One file of a model, lowered.
pub struct Module {
    pub classes: FxHashMap<Sym, Declared>,
    /// The module's own functions and values, by name: `const total = (amounts) => ...`.
    pub consts: Vec<(Sym, Expr)>,
    /// What each policy and saga is built with: the argument of `toLayer`.
    pub layers: FxHashMap<Sym, Expr>,
    /// Some code of the model reads a `version`: how many events an instance has recorded
    /// is then part of what a handler decides on, and is kept.
    pub versioned: bool,
    pub unread: Vec<Unread>,
    /// The model's files, each by its name: a place in the code names one by where it is here.
    pub files: Vec<String>,
    /// A module of the library under a name of the file's own, with the name the library
    /// gives it: `import * as Arr from "effect/Array"`.
    pub aliases: Vec<(Sym, Sym)>,
    /// One thing of a module of the library under a name of the file's own: the name, the
    /// module and what it is there. `import { pipe } from "effect/Function"`.
    pub members: Vec<(Sym, Sym, Sym)>,
}

impl Module {
    /// Take in what another file of the model declares. A name both declare stays this one's.
    pub fn absorb(&mut self, other: Module) {
        for (name, declared) in other.classes {
            self.classes.entry(name).or_insert(declared);
        }
        for (name, layer) in other.layers {
            self.layers.entry(name).or_insert(layer);
        }
        for (name, expr) in other.consts {
            if !self.consts.iter().any(|(known, _)| *known == name) {
                self.consts.push((name, expr));
            }
        }
        for alias in other.aliases {
            if !self.aliases.iter().any(|(known, _)| *known == alias.0) {
                self.aliases.push(alias);
            }
        }
        for member in other.members {
            if !self.members.iter().any(|(known, ..)| *known == member.0) {
                self.members.push(member);
            }
        }
        self.unread.extend(other.unread);
        self.versioned |= other.versioned;
    }
}

/// A place in the model's code: which file, and the line in it. One number, so that
/// lowered code stays small: `Program::place` writes it out.
pub const FILE: u32 = 1_000_000;

struct Lowering<'a> {
    names: Naming<'a>,
    /// The file's place among the model's.
    file: u32,
    source: &'a str,
    unread: Vec<Unread>,
    /// How many `?.` chains what is being lowered is inside: there, a part of nothing is
    /// nothing, where anywhere else JavaScript throws.
    chain: u32,
    /// Whether a field named `version` was read anywhere.
    versioned: bool,
    /// The function being lowered, and each one around it: what each may give another
    /// value to.
    scopes: Vec<Scope>,
    /// What each name a file of the model imports or declares is held under: see `files.rs`.
    links: Links,
    /// The file is one of the prelude: a module of the library is what its name stands for
    /// there, whatever the model declares under that name.
    prelude: Option<Sym>,
    /// What a file of the prelude declares: each is a function of its module.
    own: FxHashMap<String, String>,
    /// Where each line of the file ends.
    ends: Vec<usize>,
    /// What stands for half a letter in a text of this file: see where the file is read.
    half: Option<char>,
    /// What a file of the prelude imports from another: a module, or one thing of one.
    ambient: FxHashMap<String, (Sym, Option<Sym>)>,
}

/// What a name a file imports from another of the model's files stands for.
pub enum Imported {
    /// `import { declared as local }`: the name it is held under.
    Renamed(String),
    /// `import * as local`: the other file, by what each name it exports is held under.
    Namespace(FxHashMap<String, String>),
}

/// How the names of one file go with those of the others. The model's files are one namespace,
/// so what a file declares under a name another has is held under a name of its own.
#[derive(Default)]
pub struct Links {
    /// What each name it imports stands for, where that is another name.
    pub imported: FxHashMap<String, Imported>,
    /// What each name it declares is held under, where that is another.
    pub own: FxHashMap<String, String>,
    /// The only things it declares that are read, where not all are.
    pub only: Option<rustc_hash::FxHashSet<String>>,
}

/// What an import takes of another file.
#[derive(Clone)]
pub enum Taken {
    /// One thing, by the name it has there: `default` for what it exports by itself.
    Named(String),
    /// The file whole, under one name.
    Whole,
}

/// What a file declares, and what it takes from others.
#[derive(Default, Clone)]
pub struct Declares {
    pub classes: Vec<String>,
    /// Its functions and values, by name.
    pub consts: Vec<String>,
    /// What it holds of the library under a name of its own: the name, and what that is.
    pub library: Vec<(String, String)>,
    /// Each name it imports: the name, the file or package it is of, and what of it.
    pub imports: Vec<(String, String, Taken)>,
    /// What it exports by name that is declared elsewhere, or under another name.
    pub again: Vec<(String, Option<String>, Taken)>,
    /// What it exports all of.
    pub stars: Vec<String>,
    /// Every file and package it reads, whatever of.
    pub reads: Vec<String>,
}

impl Declares {
    pub fn has(&self, name: &str) -> bool {
        self.classes.iter().chain(&self.consts).any(|held| held == name)
    }
}

/// What a name stands for of the library: a module, and one thing of a module.
type OfLibrary = (Option<String>, Option<(String, String)>);

/// What is said of the library by the name one file gives a part of it: a module, or one thing
/// of one.
fn of_library(from: &str, specifier: &Json) -> Option<OfLibrary> {
    let named = match specifier["type"].as_str() {
        Some("ImportNamespaceSpecifier") => from.strip_prefix("effect/"),
        Some("ImportSpecifier") if from == "effect" => specifier["imported"]["name"].as_str(),
        _ => None,
    }
    .filter(|named| named.starts_with(|first: char| first.is_ascii_uppercase()));
    // `import { pipe } from "effect/Function"`, and what `effect` itself gives of that module:
    // `import { pipe } from "effect"`.
    let of = match from.strip_prefix("effect/") {
        Some(of) => Some(of),
        None if from == "effect" => Some("Function"),
        None => None,
    };
    let member = match (
        specifier["type"].as_str(),
        of,
        specifier["imported"]["name"].as_str(),
    ) {
        (Some("ImportSpecifier"), Some(of), Some(member))
            if specifier["importKind"] != "type"
                && member.starts_with(|first: char| first.is_ascii_lowercase()) =>
        {
            Some((of.to_string(), member.to_string()))
        }
        _ => None,
    };
    (named.is_some() || member.is_some()).then(|| (named.map(str::to_string), member))
}

/// What a file declares and imports, before any of it is lowered.
pub fn declares(parsed: &Parsed) -> Declares {
    let mut out = Declares::default();
    let text = |node: &Json| {
        let name = node["name"].as_str().or(node["value"].as_str());
        name.unwrap_or_default().to_string()
    };
    for statement in parsed.tree["body"].as_array().into_iter().flatten() {
        let from = statement["source"]["value"].as_str().map(str::to_string);
        let mut specifiers = statement["specifiers"]
            .as_array()
            .into_iter()
            .flatten()
            .peekable();
        match statement["type"].as_str() {
            Some("ImportDeclaration") if statement["importKind"] != "type" => {
                let from = from.unwrap_or_default();
                out.reads.push(from.clone());
                for specifier in specifiers.filter(|one| one["importKind"] != "type") {
                    let local = text(&specifier["local"]);
                    match of_library(&from, specifier) {
                        Some((Some(module), _)) => out.library.push((local.clone(), module)),
                        Some((_, Some((of, member)))) => {
                            out.library.push((local.clone(), format!("{of}.{member}")));
                        }
                        _ => {}
                    }
                    let taken = match specifier["type"].as_str() {
                        Some("ImportNamespaceSpecifier") => Taken::Whole,
                        Some("ImportDefaultSpecifier") => Taken::Named("default".to_string()),
                        _ => Taken::Named(text(&specifier["imported"])),
                    };
                    out.imports.push((local, from.clone(), taken));
                }
                continue;
            }
            Some("ExportAllDeclaration") if statement["exportKind"] != "type" => {
                let from = from.unwrap_or_default();
                out.reads.push(from.clone());
                match statement["exported"].is_null() {
                    true => out.stars.push(from),
                    false => out
                        .again
                        .push((text(&statement["exported"]), Some(from), Taken::Whole)),
                }
                continue;
            }
            Some("ExportNamedDeclaration")
                if statement["exportKind"] != "type" && specifiers.peek().is_some() =>
            {
                out.reads.extend(from.clone());
                for specifier in specifiers.filter(|one| one["exportKind"] != "type") {
                    let of = text(&specifier["local"]);
                    let exported = text(&specifier["exported"]);
                    if from.is_some() || of != exported {
                        out.again.push((exported, from.clone(), Taken::Named(of)));
                    } else {
                        // Under its own name: what it is here, where that is imported.
                        out.again.push((exported, None, Taken::Named(of)));
                    }
                }
                continue;
            }
            _ => {}
        }
        let declaration = match statement["type"] == "ExportNamedDeclaration" {
            true => &statement["declaration"],
            false => statement,
        };
        match declaration["type"].as_str() {
            Some("ClassDeclaration") => out.classes.push(text(&declaration["id"])),
            Some("FunctionDeclaration") => out.consts.push(text(&declaration["id"])),
            Some("VariableDeclaration") => {
                for declarator in declaration["declarations"].as_array().into_iter().flatten() {
                    if let Some(name) = declarator["id"]["name"].as_str() {
                        out.consts.push(name.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Every name written in what a file declares under a name.
pub fn reads_of(parsed: &Parsed, name: &str) -> Vec<String> {
    let mut out = Default::default();
    for statement in parsed.tree["body"].as_array().into_iter().flatten() {
        let declaration = match statement["type"] == "ExportNamedDeclaration" {
            true => &statement["declaration"],
            false => statement,
        };
        if matches!(
            declaration["type"].as_str(),
            Some("ClassDeclaration" | "FunctionDeclaration")
        ) && declaration["id"]["name"] == name
        {
            named(declaration, &mut out);
        }
        for declarator in declaration["declarations"].as_array().into_iter().flatten() {
            if declarator["id"]["name"] == name {
                named(&declarator["init"], &mut out);
            }
        }
    }
    let mut out: Vec<String> = out.into_iter().collect();
    out.sort();
    out
}

impl Lowering<'_> {
    /// What an imported name stands for where it is read: nothing where a function around
    /// declares a name of its own that hides it.
    fn import_of(&self, name: &str) -> Option<&Imported> {
        if self.scopes.iter().any(|scope| scope.declared.contains(name)) {
            return None;
        }
        self.links.imported.get(name)
    }
}

/// What a function may give another value to: a name it declares itself, that no function
/// written inside it reads. A function inside holds the name as it was when the function
/// was made, where JavaScript has it see every later value, so such a name is not followed.
#[derive(Default)]
struct Scope {
    declared: std::collections::HashSet<String>,
    shared: std::collections::HashSet<String>,
    /// The lists it writes out and puts more in, each held under its one name while it does:
    /// the name then stands for the list with that put in.
    grown: std::collections::HashSet<String>,
}

/// What a function does with each of its names, for finding the lists it may put more in.
#[derive(Default)]
struct Uses {
    /// How many times each name is declared, by whatever declares it.
    declared: std::collections::HashMap<String, usize>,
    /// The names declared as a list written out, with the loops each is in.
    written: std::collections::HashMap<String, Vec<u64>>,
    /// Where more is put in one, and where one is handed on whole: with the loops each is in.
    put: Vec<(String, u64, Vec<u64>)>,
    held: Vec<(String, u64, Vec<u64>)>,
    /// The names something else is done with.
    lost: std::collections::HashSet<String>,
}

/// The calls that go over a list there and then, and leave it as it is.
const ASKED: [&str; 7] = ["map", "filter", "flatMap", "some", "every", "find", "reduce"];

impl Uses {
    /// The name a list goes by, under what only says its type.
    fn name(node: &Json) -> Option<&str> {
        match node["type"].as_str() {
            Some("Identifier") => node["name"].as_str(),
            Some("TSAsExpression" | "TSNonNullExpression" | "TSSatisfiesExpression") => {
                Uses::name(&node["expression"])
            }
            _ => None,
        }
    }

    fn declare(&mut self, pattern: &Json) {
        let mut names = Default::default();
        declared(pattern, &mut names);
        for name in names {
            *self.declared.entry(name).or_default() += 1;
        }
    }

    fn each(&mut self, node: &Json, loops: &mut Vec<u64>, inside: bool) {
        if let Json::Array(items) = node {
            return items.iter().for_each(|item| self.each(item, loops, inside));
        }
        let Json::Object(fields) = node else { return };
        let start = node["start"].as_u64().unwrap_or(0);
        match node["type"].as_str().unwrap_or("") {
            "Identifier" => {
                if let Some(name) = Uses::name(node) {
                    self.held.push((name.to_string(), start, loops.clone()));
                }
            }
            // It may be called at any time.
            "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression" => {
                named(node, &mut self.lost);
            }
            "VariableDeclarator" => {
                self.declare(&node["id"]);
                let mut made = &node["init"];
                while matches!(
                    made["type"].as_str(),
                    Some("TSAsExpression" | "TSSatisfiesExpression")
                ) {
                    made = &made["expression"];
                }
                if made["type"] == "ArrayExpression"
                    && let Some(name) = Uses::name(&node["id"])
                {
                    self.written.insert(name.to_string(), loops.clone());
                }
                self.each(&node["init"], loops, inside);
            }
            "AssignmentExpression" => {
                named(&node["left"], &mut self.lost);
                self.each(&node["right"], loops, inside);
            }
            "UpdateExpression" => named(&node["argument"], &mut self.lost),
            "ExpressionStatement"
                if node["expression"]["type"] == "CallExpression"
                    && node["expression"]["callee"]["computed"] != true
                    && matches!(
                        node["expression"]["callee"]["property"]["name"].as_str(),
                        Some("push" | "unshift")
                    )
                    && Uses::name(&node["expression"]["callee"]["object"]).is_some() =>
            {
                let call = &node["expression"];
                if let Some(name) = Uses::name(&call["callee"]["object"]) {
                    if inside {
                        self.lost.insert(name.to_string());
                    }
                    self.put.push((name.to_string(), start, loops.clone()));
                }
                self.each(&call["arguments"], loops, inside);
            }
            // A function a list is asked with is called there and then.
            "CallExpression"
                if node["callee"]["computed"] != true
                    && node["callee"]["property"]["name"]
                        .as_str()
                        .is_some_and(|name| ASKED.contains(&name)) =>
            {
                self.each(&node["callee"], loops, inside);
                for argument in node["arguments"].as_array().into_iter().flatten() {
                    if matches!(
                        argument["type"].as_str(),
                        Some("ArrowFunctionExpression" | "FunctionExpression")
                    ) {
                        for param in argument["params"].as_array().into_iter().flatten() {
                            self.declare(param);
                        }
                        self.each(&argument["body"], loops, true);
                    } else {
                        self.each(argument, loops, inside);
                    }
                }
            }
            "MemberExpression" => {
                let own = node["property"]["name"].as_str().unwrap_or("");
                let reads = node["computed"] == true
                    || ASKED.contains(&own)
                    || matches!(own, "length" | "includes" | "at" | "concat" | "slice" | "join");
                if !reads || Uses::name(&node["object"]).is_none() {
                    self.each(&node["object"], loops, inside);
                }
                if node["computed"] == true {
                    self.each(&node["property"], loops, inside);
                }
            }
            // Written out again, it is another list.
            "SpreadElement" if Uses::name(&node["argument"]).is_some() => {}
            "Property" => {
                if node["computed"] == true {
                    self.each(&node["key"], loops, inside);
                }
                self.each(&node["value"], loops, inside);
            }
            kind @ ("ForOfStatement" | "ForInStatement" | "ForStatement" | "WhileStatement"
            | "DoWhileStatement") => {
                // What it goes over is held for as long as it does.
                if kind == "ForOfStatement" {
                    self.each(&node["right"], loops, inside);
                }
                loops.push(start);
                for (key, value) in fields {
                    if key != "right" || kind != "ForOfStatement" {
                        self.each(value, loops, inside);
                    }
                }
                loops.pop();
            }
            "TSTypeAnnotation" | "TSTypeParameterInstantiation" => {}
            _ => fields.values().for_each(|value| self.each(value, loops, inside)),
        }
    }

    /// The lists more may be put in: none is held by anything else by the time it is.
    fn grown(self) -> std::collections::HashSet<String> {
        self.written
            .iter()
            .filter(|(name, _)| self.declared.get(*name) == Some(&1) && !self.lost.contains(*name))
            .filter(|(name, around)| {
                let of = |uses: &[(String, u64, Vec<u64>)]| -> Vec<(u64, Vec<u64>)> {
                    uses.iter()
                        .filter(|(known, ..)| known == *name)
                        .map(|(_, at, loops)| (*at, loops[around.len().min(loops.len())..].to_vec()))
                        .collect()
                };
                let (put, held) = (of(&self.put), of(&self.held));
                held.iter().all(|(at, loops)| {
                    put.iter()
                        .all(|(put, around)| at > put && !loops.iter().any(|one| around.contains(one)))
                })
            })
            .map(|(name, _)| name.clone())
            .collect()
    }
}

/// The names a pattern declares.
fn declared(pattern: &Json, out: &mut std::collections::HashSet<String>) {
    match pattern["type"].as_str() {
        Some("Identifier") => {
            if let Some(name) = pattern["name"].as_str() {
                out.insert(name.to_string());
            }
        }
        Some("ObjectPattern") => {
            for property in pattern["properties"].as_array().into_iter().flatten() {
                if property["type"] == "RestElement" {
                    declared(&property["argument"], out);
                } else {
                    declared(&property["value"], out);
                }
            }
        }
        Some("ArrayPattern") => {
            for element in pattern["elements"].as_array().into_iter().flatten() {
                declared(element, out);
            }
        }
        Some("AssignmentPattern") => declared(&pattern["left"], out),
        Some("RestElement") => declared(&pattern["argument"], out),
        Some("TSParameterProperty") => declared(&pattern["parameter"], out),
        _ => {}
    }
}

/// Every name written anywhere under a node.
fn named(node: &Json, out: &mut std::collections::HashSet<String>) {
    match node {
        Json::Object(fields) => {
            if fields.get("type").and_then(Json::as_str) == Some("Identifier")
                && let Some(name) = fields.get("name").and_then(Json::as_str)
            {
                out.insert(name.to_string());
            }
            for value in fields.values() {
                named(value, out);
            }
        }
        Json::Array(items) => items.iter().for_each(|item| named(item, out)),
        _ => {}
    }
}

/// The methods of a list, a map and a set that write to it.
const WRITES: [&str; 13] = [
    "add",
    "clear",
    "copyWithin",
    "delete",
    "fill",
    "pop",
    "push",
    "reverse",
    "set",
    "shift",
    "sort",
    "splice",
    "unshift",
];

/// The names a file may give another value after it declares them, or change what they hold: each
/// it assigns to or writes to anywhere, and each a statement of the file itself is about, which
/// runs once as the file is loaded. What one holds is then not what it was declared with.
fn altered(tree: &Json) -> std::collections::HashSet<String> {
    type Names = std::collections::HashSet<String>;
    let mut holds: Vec<(&str, &Json)> = Vec::new();
    let body = || tree["body"].as_array().into_iter().flatten();
    for statement in body() {
        let declaration = match statement["type"] == "ExportNamedDeclaration" {
            true => &statement["declaration"],
            false => statement,
        };
        if let ("FunctionDeclaration", Some(name)) = (
            declaration["type"].as_str().unwrap_or_default(),
            declaration["id"]["name"].as_str(),
        ) {
            holds.push((name, declaration));
        }
        for declarator in declaration["declarations"].as_array().into_iter().flatten() {
            if let Some(name) = declarator["id"]["name"].as_str() {
                holds.push((name, &declarator["init"]));
            }
        }
    }
    /// A walk over code that knows which names are the file's own, and which a function or a
    /// block declares for itself.
    struct Walk<'a> {
        holds: &'a [(&'a str, &'a Json)],
        inner: Vec<Names>,
        out: Names,
    }
    impl Walk<'_> {
        fn made_by(&self, name: &str, kind: &str) -> bool {
            self.holds
                .iter()
                .any(|(held, by)| *held == name && by["type"] == kind)
        }
        /// Whether calling this writes to what it is called on: `limits.push(3)`.
        fn writes(&self, call: &Json) -> bool {
            let (callee, given) = (&call["callee"], &call["arguments"]);
            let method = callee["property"]["name"].as_str().unwrap_or_default();
            if callee["computed"] == true || !WRITES.contains(&method) {
                return false;
            }
            let on = &callee["object"];
            match on["type"].as_str() {
                // One made there and then: `[...limits].sort()` leaves `limits` be.
                Some("ArrayExpression" | "CallExpression" | "NewExpression") => false,
                Some("Identifier") => {
                    let name = on["name"].as_str().unwrap_or_default();
                    // An object's own function, `Money.add(a, b)`, and a lens's `set`, which
                    // is given a value alone and gives another: a map's takes a key too.
                    let alone = given
                        .as_array()
                        .is_some_and(|given| given.len() == 1 && given[0]["type"] != "SpreadElement");
                    !self.made_by(name, "ObjectExpression")
                        && !(method == "set" && alone && !self.made_by(name, "NewExpression"))
                }
                _ => true,
            }
        }
        /// Walks what `node` runs. With `every`, each of the file's names it reads is taken.
        fn walk(&mut self, node: &Json, every: bool) {
            let Json::Object(fields) = node else {
                node.as_array()
                    .into_iter()
                    .flatten()
                    .for_each(|item| self.walk(item, every));
                return;
            };
            let mut own = Names::default();
            let kind = fields.get("type").and_then(Json::as_str).unwrap_or_default();
            match kind {
                "Identifier" => {
                    let name = node["name"].as_str().unwrap_or_default();
                    if every && !self.inner.iter().any(|inner| inner.contains(name)) {
                        self.out.insert(name.to_string());
                    }
                    return;
                }
                "MemberExpression" => {
                    self.walk(&node["object"], every);
                    if node["computed"] == true {
                        self.walk(&node["property"], every);
                    }
                    return;
                }
                "Property" if node["computed"] != true => {
                    self.walk(&node["value"], every);
                    return;
                }
                "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration" => {
                    declared(&node["id"], &mut own);
                    for param in node["params"].as_array().into_iter().flatten() {
                        declared(param, &mut own);
                    }
                }
                "CatchClause" => declared(&node["param"], &mut own),
                "BlockStatement" => {
                    for statement in node["body"].as_array().into_iter().flatten() {
                        if matches!(
                            statement["type"].as_str(),
                            Some("FunctionDeclaration" | "ClassDeclaration")
                        ) {
                            declared(&statement["id"], &mut own);
                        }
                        for one in statement["declarations"].as_array().into_iter().flatten() {
                            declared(&one["id"], &mut own);
                        }
                    }
                }
                "ForStatement" | "ForOfStatement" | "ForInStatement" => {
                    let head = match kind == "ForStatement" {
                        true => &node["init"],
                        false => &node["left"],
                    };
                    for one in head["declarations"].as_array().into_iter().flatten() {
                        declared(&one["id"], &mut own);
                    }
                }
                _ => {}
            }
            self.inner.push(own);
            match kind {
                "AssignmentExpression" | "ForOfStatement" | "ForInStatement" => {
                    self.walk(&node["left"], true);
                }
                "UpdateExpression" => self.walk(&node["argument"], true),
                "UnaryExpression" if node["operator"] == "delete" => {
                    self.walk(&node["argument"], true);
                }
                "CallExpression" if self.writes(node) => self.walk(&node["callee"]["object"], true),
                _ => {}
            }
            fields.values().for_each(|value| self.walk(value, every));
            self.inner.pop();
        }
    }
    let mut walk = Walk {
        holds: &holds,
        inner: Vec::new(),
        out: Names::default(),
    };
    for statement in body() {
        let kind = statement["type"].as_str().unwrap_or_default();
        if !kind.starts_with("Import") && !kind.starts_with("TS") && !kind.ends_with("Declaration") {
            walk.walk(statement, true);
        }
    }
    // What such a statement calls may change whatever it names in turn.
    loop {
        let before = walk.out.len();
        for (name, held) in &holds {
            if walk.out.contains(*name) {
                walk.walk(held, true);
            }
        }
        if walk.out.len() == before {
            break;
        }
    }
    for statement in body() {
        if statement["type"]
            .as_str()
            .is_some_and(|kind| kind.ends_with("Declaration"))
        {
            walk.walk(statement, false);
        }
    }
    walk.out
}

/// What a function declares and gives other values to, less what the functions inside it do.
fn scope_of(function: &Json) -> Scope {
    fn walk(
        node: &Json,
        scope: &mut Scope,
        assigned: &mut std::collections::HashSet<String>,
        inner: &mut std::collections::HashSet<String>,
    ) {
        match node {
            Json::Object(fields) => {
                match fields.get("type").and_then(Json::as_str) {
                    Some("ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration") => {
                        named(node, inner);
                        return;
                    }
                    // A function a list is asked with is called there and then, and is gone
                    // before anything is given another value: it reads each name as it is.
                    // What it holds inside is looked at as this function's own.
                    Some("CallExpression")
                        if matches!(
                            node["callee"]["property"]["name"].as_str(),
                            Some(name) if ASKED.contains(&name)
                        ) && node["callee"]["computed"] != true =>
                    {
                        walk(&node["callee"], scope, assigned, inner);
                        for argument in node["arguments"].as_array().into_iter().flatten() {
                            if matches!(
                                argument["type"].as_str(),
                                Some("ArrowFunctionExpression" | "FunctionExpression")
                            ) {
                                walk(&argument["body"], scope, assigned, inner);
                            } else {
                                walk(argument, scope, assigned, inner);
                            }
                        }
                        return;
                    }
                    Some("VariableDeclarator") => declared(&node["id"], &mut scope.declared),
                    Some("AssignmentExpression") => {
                        if let Some(name) = node["left"]["name"].as_str() {
                            assigned.insert(name.to_string());
                        }
                    }
                    Some("UpdateExpression") => {
                        if let Some(name) = node["argument"]["name"].as_str() {
                            assigned.insert(name.to_string());
                        }
                    }
                    _ => {}
                }
                for value in fields.values() {
                    walk(value, scope, assigned, inner);
                }
            }
            Json::Array(items) => items.iter().for_each(|item| walk(item, scope, assigned, inner)),
            _ => {}
        }
    }
    let mut scope = Scope::default();
    for param in function["params"].as_array().into_iter().flatten() {
        declared(param, &mut scope.declared);
    }
    let (mut assigned, mut inner) = Default::default();
    walk(&function["body"], &mut scope, &mut assigned, &mut inner);
    scope.shared = assigned.intersection(&inner).cloned().collect();
    let mut uses = Uses::default();
    for param in function["params"].as_array().into_iter().flatten() {
        uses.declare(param);
    }
    uses.each(&function["body"], &mut Vec::new(), false);
    scope.grown = uses.grown();
    scope
}

/// Whether what a class extends is a key of a context: `Context.Service<Self, Shape>()("Key")`
/// or `Context.Reference<Self>()("Key", options)`, called once or twice.
fn service_key(extended: &Json) -> bool {
    let mut node = extended;
    while node["type"] == "CallExpression" {
        node = &node["callee"];
    }
    node["type"] == "MemberExpression"
        && node["object"]["name"] == "Context"
        && matches!(node["property"]["name"].as_str(), Some("Service" | "Reference"))
}

fn kind_of(name: &str) -> Kind {
    match name {
        "Aggregate" => Kind::Aggregate,
        "Event" => Kind::Event,
        "Command" => Kind::Command,
        "Rejection" => Kind::Rejection,
        "Policy" => Kind::Policy,
        "Saga" => Kind::Saga,
        "Model" => Kind::Model,
        "RequestContext" => Kind::Context,
        "ExternalSystem" => Kind::External,
        "Decision" => Kind::Decision,
        "View" => Kind::View,
        "Projection" => Kind::Projection,
        "Rewrite" => Kind::Rewrite,
        "Compaction" => Kind::Compaction,
        _ => Kind::Other,
    }
}

/// A file as it is written, parsed.
pub struct Parsed {
    source: String,
    tree: Json,
    /// What stands for half a letter in a text of it.
    half: Option<char>,
}

/// One file of a model, lowered with how its names go with the others'.
pub fn module(parsed: &Parsed, file: u32, links: Links, names: &mut Names) -> Result<Module, String> {
    lowered(parsed, file, Naming::Early(names), None, links)
}

/// A file of the prelude: a module of the library, written in what the engine runs.
/// The names code is lowered with: all of them a model's own files give before anything
/// runs, and the ones of a file of the prelude as it is first asked for, which is later.
enum Naming<'a> {
    Early(&'a mut Names),
    Late(&'a Names),
}

impl Naming<'_> {
    fn of(&mut self, text: &str) -> Sym {
        match self {
            Naming::Early(names) => names.of(text),
            Naming::Late(names) => names.met(text),
        }
    }
    fn find(&self, text: &str) -> Option<Sym> {
        match self {
            Naming::Early(names) => names.find(text),
            Naming::Late(names) => names.find(text),
        }
    }
}

/// A file of the prelude, lowered while a model runs: the first time something of its
/// module is asked for.
pub fn prelude(source: &str, module: &str, file: u32, names: &Names) -> Result<Module, String> {
    let of = names.met(module);
    let parsed = parse(source.to_string(), &format!("{module}.ts"))?;
    lowered(&parsed, file, Naming::Late(names), Some(of), Links::default())
}

/// The tree as JSON this can read. JSON has no way to hold half a letter that stands alone,
/// which is written as a mark, and a text that has one is not read. And a number too big
/// to hold is written as nothing: what it is is read from how the code writes it.
fn halves_marked(json: &str, mark: Option<char>) -> String {
    let bytes = json.as_bytes();
    let unit = |at: usize| -> Option<u32> {
        (bytes.get(at) == Some(&b'\\') && bytes.get(at + 1) == Some(&b'u'))
            .then(|| json.get(at + 2..at + 6))
            .flatten()
            .and_then(|hex| u32::from_str_radix(hex, 16).ok())
    };
    let mut out = String::with_capacity(json.len());
    let mut at = 0;
    let mut text = false;
    while at < bytes.len() {
        let byte = bytes[at];
        if !text {
            // A number, where one can start: after what opens a value.
            let starts = (byte.is_ascii_digit() || byte == b'-')
                && matches!(out.as_bytes().last(), Some(b':' | b'[' | b','));
            if starts {
                let end = (at..bytes.len())
                    .find(|end| !matches!(bytes[*end], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E'))
                    .unwrap_or(bytes.len());
                let number = &json[at..end];
                out.push_str(if number.parse::<f64>().is_ok_and(f64::is_finite) {
                    number
                } else {
                    "null"
                });
                at = end;
                continue;
            }
            text = byte == b'"';
            out.push(byte as char);
            at += 1;
            continue;
        }
        if byte == b'"' {
            text = false;
            out.push('"');
            at += 1;
            continue;
        }
        if byte != b'\\' {
            // Whole letters are copied as they are: a byte that starts one is followed by its rest.
            let next = (at + 1..=bytes.len())
                .find(|end| json.is_char_boundary(*end))
                .unwrap_or(bytes.len());
            out.push_str(&json[at..next]);
            at = next;
            continue;
        }
        match (unit(at), mark) {
            (Some(0xd800..=0xdbff), Some(mark)) => match unit(at + 6) {
                Some(0xdc00..=0xdfff) => {
                    out.push_str(&json[at..at + 12]);
                    at += 12;
                }
                _ => {
                    out.push(mark);
                    at += 6;
                }
            },
            (Some(0xdc00..=0xdfff), Some(mark)) => {
                out.push(mark);
                at += 6;
            }
            (Some(_), _) => {
                out.push_str(&json[at..at + 6]);
                at += 6;
            }
            // Any other escape is two bytes: the next is not one that starts another.
            (None, _) => {
                out.push_str(&json[at..(at + 2).min(bytes.len())]);
                at += 2;
            }
        }
    }
    out
}

pub fn parse(text: String, path: &str) -> Result<Parsed, String> {
    let source = text.as_str();
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).unwrap_or_else(|_| SourceType::ts());
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if parsed.fatal_error || parsed.diagnostics.has_errors() {
        return Err(format!(
            "{path} does not parse: {}",
            parsed
                .diagnostics
                .errors()
                .next()
                .map(|error| error.to_string())
                .unwrap_or_default()
        ));
    }
    // A text may be written with half a letter in it, which no text here can hold: each
    // is read as a mark no other text of the file has, and a literal with the mark is
    // one the engine does not run.
    let half = ['\u{e000}', '\u{e001}', '\u{f8ff}', '\u{e123}']
        .into_iter()
        .find(|mark| !source.contains(*mark));
    let written = halves_marked(&parsed.program.to_estree_json(true, true), half);
    let mut reader = serde_json::Deserializer::from_str(&written);
    // However deep the code is nested: the engine runs on a stack with room for it.
    reader.disable_recursion_limit();
    let tree: Json = serde::Deserialize::deserialize(&mut reader).map_err(|error| error.to_string())?;
    Ok(Parsed {
        source: text,
        tree,
        half,
    })
}

fn lowered(
    parsed: &Parsed,
    file: u32,
    names: Naming<'_>,
    prelude: Option<Sym>,
    links: Links,
) -> Result<Module, String> {
    let (source, tree, half) = (parsed.source.as_str(), &parsed.tree, parsed.half);
    let mut lowering = Lowering {
        names,
        file,
        source,
        unread: Vec::new(),
        chain: 0,
        versioned: false,
        scopes: Vec::new(),
        links,
        prelude,
        own: Default::default(),
        ambient: Default::default(),
        half,
        ends: source
            .bytes()
            .enumerate()
            .filter_map(|(at, byte)| (byte == b'\n').then_some(at))
            .collect(),
    };
    if prelude.is_some() {
        for name in ["Internal", "Math", "Object", "Optic", "Schema"]
            .into_iter()
            .chain(crate::prelude::MODULES.iter().map(|(name, _)| *name))
        {
            let of = lowering.names.of(name);
            lowering.ambient.insert(name.to_string(), (of, None));
        }
        for statement in tree["body"].as_array().into_iter().flatten() {
            // `import * as Option from "./Option.ts"` and `import { dual } from "./Function.ts"`.
            if statement["type"] == "ImportDeclaration" {
                let from = statement["source"]["value"].as_str().unwrap_or("");
                let from = from.trim_start_matches("./").trim_end_matches(".ts");
                let of = lowering.names.of(from);
                for specifier in statement["specifiers"].as_array().into_iter().flatten() {
                    let Some(local) = specifier["local"]["name"].as_str() else {
                        continue;
                    };
                    let member = match specifier["type"].as_str() {
                        Some("ImportNamespaceSpecifier") => None,
                        _ => Some(
                            lowering
                                .names
                                .of(specifier["imported"]["name"].as_str().unwrap_or(local)),
                        ),
                    };
                    lowering.ambient.insert(local.to_string(), (of, member));
                }
                continue;
            }
            let exported = statement["type"] == "ExportNamedDeclaration";
            let declaration = if exported {
                &statement["declaration"]
            } else {
                statement
            };
            // What a file keeps to itself is under a name no code can write.
            let held = |name: &str| {
                if exported {
                    crate::prelude::exported(name).to_string()
                } else {
                    format!("#{name}")
                }
            };
            for declarator in declaration["declarations"].as_array().into_iter().flatten() {
                if let Some(name) = declarator["id"]["name"].as_str() {
                    lowering.own.insert(name.to_string(), held(name));
                }
            }
            if declaration["type"] == "FunctionDeclaration"
                && let Some(name) = declaration["id"]["name"].as_str()
            {
                lowering.own.insert(name.to_string(), held(name));
            }
        }
    }
    let altered = altered(tree);
    let mut module = Module {
        classes: FxHashMap::default(),
        consts: Vec::new(),
        layers: FxHashMap::default(),
        versioned: false,
        unread: Vec::new(),
        files: Vec::new(),
        aliases: Vec::new(),
        members: Vec::new(),
    };
    for statement in tree["body"].as_array().into_iter().flatten() {
        if statement["type"] == "ImportDeclaration" && prelude.is_some() {
            continue;
        }
        if statement["type"] == "ImportDeclaration" && statement["importKind"] != "type" {
            // `import * as Arr from "effect/Array"` and `import { Array as Arr } from "effect"`.
            let from = statement["source"]["value"].as_str().unwrap_or("");
            for specifier in statement["specifiers"].as_array().into_iter().flatten() {
                let Some(local) = specifier["local"]["name"].as_str() else {
                    continue;
                };
                let Some((named, member)) = of_library(from, specifier) else {
                    continue;
                };
                let local = lowering
                    .links
                    .own
                    .get(local)
                    .map_or(local, String::as_str)
                    .to_string();
                let local = lowering.names.of(&local);
                if let Some(named) = named {
                    module.aliases.push((local, lowering.names.of(&named)));
                }
                if let Some((of, member)) = member {
                    let member = (local, lowering.names.of(&of), lowering.names.of(&member));
                    module.members.push(member);
                }
            }
            continue;
        }
        let declaration = if statement["type"] == "ExportNamedDeclaration" {
            &statement["declaration"]
        } else {
            statement
        };
        // `class Clock extends Context.Service<Clock, Shape>()("Clock") {}`: the class is the
        // key the library makes, under the class's name.
        let keyed;
        let declaration =
            if declaration["type"] == "ClassDeclaration" && service_key(&declaration["superClass"]) {
                keyed = serde_json::json!({
                    "type": "VariableDeclaration",
                    "kind": "const",
                    "start": declaration["start"],
                    "end": declaration["end"],
                    "declarations": [{
                        "type": "VariableDeclarator",
                        "start": declaration["start"],
                        "end": declaration["end"],
                        "id": declaration["id"],
                        "init": declaration["superClass"],
                    }],
                });
                &keyed
            } else {
                declaration
            };
        match declaration["type"].as_str() {
            Some("ClassDeclaration") => {
                let Some(name) = declaration["id"]["name"].as_str() else {
                    continue;
                };
                if lowering
                    .links
                    .only
                    .as_ref()
                    .is_some_and(|only| !only.contains(name))
                {
                    continue;
                }
                let call = &declaration["superClass"];
                // `Domain.Kind(tag, definition)`, or `Domain.Decision(Command, definition)`.
                // `Domain.Kind(tag, definition)`, or `Domain.Kind<Self>()(tag, schema)`.
                let kind = call["callee"]["property"]["name"]
                    .as_str()
                    .or(call["callee"]["callee"]["property"]["name"].as_str())
                    .map(kind_of)
                    .unwrap_or(Kind::Other);
                // `Schema.Class<Self>(id)(fields)` and `Schema.TaggedClass<Self>()(tag, fields)`.
                let kind = match call["callee"]["callee"]["property"]["name"].as_str() {
                    Some("Class") if call["callee"]["callee"]["object"]["name"] == "Schema" => Kind::Class,
                    Some("TaggedClass") if call["callee"]["callee"]["object"]["name"] == "Schema" => {
                        Kind::TaggedClass
                    }
                    _ => kind,
                };
                // `Data.TaggedClass(tag)<Fields>`, `Data.TaggedError(tag)<Fields>`,
                // `Data.Class<Fields>` and `Data.Error<Fields>`.
                let kind = match (
                    call["callee"]["object"]["name"].as_str(),
                    call["callee"]["property"]["name"].as_str(),
                    call["object"]["name"].as_str(),
                    call["property"]["name"].as_str(),
                ) {
                    (Some("Data"), Some("TaggedClass"), ..) => Kind::DataTagged,
                    (Some("Data"), Some("TaggedError"), ..) => Kind::DataTaggedError,
                    (_, _, Some("Data"), Some("Class")) => Kind::DataClass,
                    (_, _, Some("Data"), Some("Error")) => Kind::DataError,
                    _ => kind,
                };
                let arguments = call["arguments"].as_array();
                let tag = arguments
                    .and_then(|list| list.first())
                    .and_then(|first| first["value"].as_str())
                    .unwrap_or(name);
                let definition = match kind {
                    Kind::Aggregate
                    | Kind::Model
                    | Kind::Decision
                    | Kind::Policy
                    | Kind::View
                    | Kind::Projection
                    | Kind::Rewrite
                    | Kind::Compaction => arguments
                        .and_then(|list| list.get(1))
                        // Given as a thunk, `() => ({ ... })`, it is what the thunk gives:
                        // a declaration is one so that it can name what is declared after it.
                        .map(|node| lowering.expr(thunked(node))),
                    // The fields a schema's class declares: what its instances are held to.
                    Kind::Class => arguments
                        .and_then(|list| list.first())
                        .map(|node| lowering.expr(node)),
                    Kind::TaggedClass => arguments
                        .and_then(|list| list.get(1))
                        .map(|node| lowering.expr(node)),
                    _ => None,
                };
                // The fields it is declared with, where they are written out: an object, or a
                // name the file gives one. A command's are its `input`.
                let written = |node: &Json| -> Option<Vec<String>> {
                    let node = if node["type"] == "Identifier" {
                        tree["body"].as_array()?.iter().find_map(|statement| {
                            let declaration = if statement["type"] == "ExportNamedDeclaration" {
                                &statement["declaration"]
                            } else {
                                statement
                            };
                            declaration["declarations"]
                                .as_array()?
                                .iter()
                                .find_map(|declarator| {
                                    (declarator["id"]["name"] == node["name"]).then(|| &declarator["init"])
                                })
                        })?
                    } else {
                        node
                    };
                    if node["type"] != "ObjectExpression" {
                        return None;
                    }
                    node["properties"]
                        .as_array()?
                        .iter()
                        .map(|property| {
                            if property["type"] == "SpreadElement" || property["computed"] == true {
                                return None;
                            }
                            property["key"]["name"]
                                .as_str()
                                .or(property["key"]["value"].as_str())
                                .map(str::to_string)
                        })
                        .collect()
                };
                let fields = arguments.and_then(|list| list.get(1));
                let order = match (kind, fields) {
                    (Kind::Command, Some(fields)) => fields["properties"]
                        .as_array()
                        .and_then(|all| all.iter().find(|property| property["key"]["name"] == "input"))
                        .and_then(|input| written(&input["value"])),
                    (Kind::Event | Kind::Rejection | Kind::TaggedClass, Some(fields)) => written(fields),
                    (Kind::Class, _) => arguments.and_then(|list| list.first()).and_then(written),
                    _ => None,
                }
                .map(|names| names.iter().map(|name| lowering.names.of(name)).collect());
                let schema = match (kind, fields) {
                    (Kind::Command, Some(fields)) => fields["properties"]
                        .as_array()
                        .and_then(|all| all.iter().find(|property| property["key"]["name"] == "input"))
                        .map(|input| lowering.expr(&input["value"])),
                    (Kind::Event | Kind::Rejection, Some(fields)) => Some(lowering.expr(fields)),
                    _ => None,
                };
                let sym = lowering.names.of(name);
                let tag = lowering.names.of(tag);
                module.classes.insert(
                    sym,
                    Declared {
                        kind,
                        tag,
                        definition,
                        schema,
                        order,
                    },
                );
            }
            // `function total(amounts) {}`: a function under its name, as a `const` holds one.
            Some("FunctionDeclaration") => {
                if let Some(name) = declaration["id"]["name"].as_str() {
                    if lowering
                        .links
                        .only
                        .as_ref()
                        .is_some_and(|only| !only.contains(name))
                    {
                        continue;
                    }
                    let held = lowering.own.get(name).or_else(|| lowering.links.own.get(name));
                    let held = held.cloned().unwrap_or_else(|| name.to_string());
                    let sym = lowering.names.of(&held);
                    let lowered = match prelude.is_none() && altered.contains(name) {
                        true => lowering.no(declaration, "a function its file changes after it is declared"),
                        false => Expr::Function(lowering.function(declaration)),
                    };
                    module.consts.push((sym, lowered));
                }
            }
            Some("VariableDeclaration") => {
                for declarator in declaration["declarations"].as_array().into_iter().flatten() {
                    let Some(name) = declarator["id"]["name"].as_str() else {
                        continue;
                    };
                    let init = &declarator["init"];
                    // `Policy.toLayer(...)`: what the policy or saga is built with.
                    if init["type"] == "CallExpression" && init["callee"]["property"]["name"] == "toLayer" {
                        if let (Some(of), Some(argument)) = (
                            init["callee"]["object"]["name"].as_str(),
                            init["arguments"].as_array().and_then(|list| list.first()),
                        ) {
                            let of = lowering.names.of(of);
                            let lowered = lowering.expr(argument);
                            module.layers.insert(of, lowered);
                        }
                        continue;
                    }
                    if lowering
                        .links
                        .only
                        .as_ref()
                        .is_some_and(|only| !only.contains(name))
                    {
                        continue;
                    }
                    // A function of the module, or a plain value: what handlers call by name.
                    if !init.is_null() {
                        let held = lowering
                            .own
                            .get(name)
                            .or_else(|| lowering.links.own.get(name))
                            .cloned()
                            .unwrap_or_else(|| name.to_string());
                        let sym = lowering.names.of(&held);
                        let lowered = match prelude.is_none() && altered.contains(name) {
                            true => lowering.no(init, "a value its file changes after it is declared"),
                            false => lowering.expr(init),
                        };
                        module.consts.push((sym, lowered));
                    }
                }
            }
            _ => {}
        }
    }
    module.versioned = lowering.versioned;
    module.unread = lowering.unread;
    Ok(module)
}

impl Lowering<'_> {
    fn line(&self, node: &Json) -> u32 {
        let start = node["start"].as_u64().unwrap_or(0) as usize;
        // How many lines end before it: each is looked up, not counted again from the top.
        self.file * FILE + 1 + self.ends.partition_point(|end| *end < start) as u32
    }

    fn no(&mut self, node: &Json, what: &str) -> Expr {
        // The prelude is written to be run whole: what of it is not read is a mistake in it.
        if self.prelude.is_some() {
            let line = self.line(node);
            self.unread.push(Unread {
                line,
                what: what.to_string(),
            });
        }
        Expr::Unread(self.line(node), Arc::from(what))
    }

    /// A function of `Internal`, called: what the prelude asks of the engine.
    fn native(&mut self, name: &'static str, args: Vec<Expr>, node: &Json) -> Expr {
        Expr::Call(
            Box::new(Expr::Lit(Value::Lib(Arc::new(Lib::Native(name))))),
            args,
            self.line(node),
        )
    }

    /// In the prelude, a list or an object a function made is given another item or field
    /// in place: `out.push(item)`, `out[key] = value`. The name then stands for the list
    /// or object with that put in, which is the same to code that holds it under one name
    /// only, as the prelude is written to. In a model's own code, only a list that is one of
    /// those is.
    fn put(&mut self, node: &Json) -> Option<Stmt> {
        let expression = &node["expression"];
        let local = |lowering: &Self, target: &Json| -> Option<Sym> {
            let name = target["name"]
                .as_str()
                .filter(|_| target["type"] == "Identifier")?;
            let scope = lowering.scopes.last()?;
            (scope.declared.contains(name) && !scope.shared.contains(name))
                .then(|| lowering.names.find(name))?
        };
        if self.prelude.is_none() {
            let name = Uses::name(&expression["callee"]["object"])?;
            if expression["callee"]["object"]["type"] != "Identifier"
                || !self.scopes.last()?.grown.contains(name)
            {
                return None;
            }
        }
        match expression["type"].as_str() {
            Some("CallExpression")
                if expression["callee"]["type"] == "MemberExpression"
                    && expression["callee"]["computed"] != true
                    && matches!(
                        expression["callee"]["property"]["name"].as_str(),
                        Some("push" | "unshift")
                    ) =>
            {
                let sym = local(self, &expression["callee"]["object"])?;
                let held = Item::Spread(Expr::Var(sym, 0));
                let mut added: Vec<Item> = expression["arguments"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|argument| {
                        if argument["type"] == "SpreadElement" {
                            Item::Spread(self.expr(&argument["argument"]))
                        } else {
                            Item::One(self.expr(argument))
                        }
                    })
                    .collect();
                let items = if expression["callee"]["property"]["name"] == "push" {
                    let mut items = vec![held];
                    items.append(&mut added);
                    items
                } else {
                    added.push(held);
                    added
                };
                Some(Stmt::Assign(sym, Expr::Array(items)))
            }
            Some("AssignmentExpression")
                if expression["operator"] == "=" && expression["left"]["type"] == "MemberExpression" =>
            {
                let left = &expression["left"];
                let sym = local(self, &left["object"])?;
                let key = if left["computed"] == true {
                    self.expr(&left["property"])
                } else {
                    Expr::Lit(Value::str(left["property"]["name"].as_str().unwrap_or("")))
                };
                let value = self.expr(&expression["right"]);
                Some(Stmt::Assign(
                    sym,
                    self.native("set", vec![Expr::Var(sym, 0), key, value], node),
                ))
            }
            _ => None,
        }
    }

    fn key(&mut self, node: &Json) -> Sym {
        let text = node["name"].as_str().map(str::to_string).unwrap_or_else(|| {
            match (&node["bigint"], &node["value"]) {
                // A whole number of any size names the field its digits write.
                (Json::String(digits), _) => digits.clone(),
                (_, Json::String(text)) => text.clone(),
                // A number names the field JavaScript writes it as: `1.50` is `1.5`.
                (_, Json::Number(number)) => written(number.as_f64().unwrap_or(f64::NAN)),
                (_, other) => other.to_string(),
            }
        });
        self.versioned |= matches!(text.as_str(), "version" | "seq");
        // A field the library keeps to itself is written `$name` in the prelude, and is held
        // under a name no model writes: what a model calls `$name` is another field.
        let text = match (
            self.prelude.is_some(),
            text.strip_prefix('$'),
            text.starts_with('\u{1}'),
        ) {
            (true, Some(rest), _) => format!("\u{1}{rest}"),
            (false, _, true) => format!("\u{2}{text}"),
            _ => text,
        };
        self.names.of(&text)
    }

    fn pattern(&mut self, node: &Json) -> Pattern {
        match node["type"].as_str() {
            Some("Identifier") => Pattern::Name(self.names.of(node["name"].as_str().unwrap_or(""))),
            Some("ObjectPattern") => {
                let mut fields = Vec::new();
                let mut rest = None;
                for property in node["properties"].as_array().into_iter().flatten() {
                    if property["type"] == "RestElement" {
                        rest = Some(Box::new(self.pattern(&property["argument"])));
                    } else if property["computed"] == true {
                        let key = Key::Computed(self.expr(&property["key"]));
                        fields.push((key, self.pattern(&property["value"])));
                    } else {
                        let key = Key::Named(self.key(&property["key"]));
                        fields.push((key, self.pattern(&property["value"])));
                    }
                }
                Pattern::Object(fields, rest)
            }
            Some("ArrayPattern") => {
                let mut items = Vec::new();
                let mut rest = None;
                for element in node["elements"].as_array().into_iter().flatten() {
                    if element.is_null() {
                        items.push(Pattern::Ignore);
                    } else if element["type"] == "RestElement" {
                        rest = Some(Box::new(self.pattern(&element["argument"])));
                    } else {
                        items.push(self.pattern(element));
                    }
                }
                Pattern::Array(items, rest)
            }
            // A parameter with a type and nothing else is its name.
            Some("TSParameterProperty") => self.pattern(&node["parameter"]),
            // `a = 1`: the value it takes where none is given.
            Some("AssignmentPattern") => Pattern::Default(
                Box::new(self.pattern(&node["left"])),
                Box::new(self.expr(&node["right"])),
            ),
            _ => {
                let line = self.line(node);
                self.unread.push(Unread {
                    line,
                    what: "a pattern other than a name or an object of names".into(),
                });
                Pattern::Ignore
            }
        }
    }

    fn function(&mut self, node: &Json) -> Arc<Function> {
        let mut params: Vec<Pattern> = Vec::new();
        let mut rest = None;
        for param in node["params"].as_array().into_iter().flatten() {
            if param["type"] == "RestElement" {
                rest = Some(self.pattern(&param["argument"]));
            } else {
                params.push(self.pattern(param));
            }
        }
        self.scopes.push(scope_of(node));
        let body = &node["body"];
        let body = if node["async"] == true {
            // What it gives is a promise, which nothing here waits for.
            Body::Expr(self.no(node, "an async function: yield an effect"))
        } else if body["type"] == "BlockStatement" {
            Body::Block(self.block(body))
        } else {
            Body::Expr(self.expr(body))
        };
        // What it was written as, less how it was spaced.
        let written = {
            use std::hash::{Hash, Hasher};
            let (start, end) = (
                node["start"].as_u64().unwrap_or(0) as usize,
                node["end"].as_u64().unwrap_or(0) as usize,
            );
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            match self.source.get(start..end) {
                Some(text) if !text.is_empty() => {
                    text.split_whitespace().for_each(|part| part.hash(&mut hasher));
                    hasher.finish() | 1
                }
                _ => 0,
            }
        };
        self.scopes.pop();
        Arc::new(Function {
            params,
            rest,
            body,
            generator: node["generator"] == true,
            written,
        })
    }

    fn block(&mut self, node: &Json) -> Vec<Stmt> {
        node["body"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|statement| self.stmt(statement))
            .collect()
    }

    fn stmt(&mut self, node: &Json) -> Vec<Stmt> {
        let form = node["type"].as_str().unwrap_or("?");
        let written = self.prelude.is_some() && matches!(form, "ThrowStatement" | "TryStatement");
        if !written && !crate::support::runs_form("syntax", form) {
            let what = format!("a statement the engine does not run: {form}");
            return vec![Stmt::Expr(self.no(node, &what))];
        }
        match node["type"].as_str() {
            // `var` is declared for the whole function, wherever it is written.
            Some("VariableDeclaration") if node["kind"] == "var" => {
                vec![Stmt::Expr(self.no(node, "var: write const"))]
            }
            Some("VariableDeclaration") => node["declarations"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|declarator| {
                    let pattern = self.pattern(&declarator["id"]);
                    // `let a;` is not there until it is given something.
                    let init = &declarator["init"];
                    Stmt::Let(
                        pattern,
                        if init.is_null() {
                            Expr::Lit(Value::Undef)
                        } else {
                            self.expr(init)
                        },
                    )
                })
                .collect(),
            Some("ExpressionStatement") if self.put(node).is_some() => self.put(node).into_iter().collect(),
            // In the prelude, a throw is a call that stops what runs it: it is said that the
            // code throws, and with what where that is written out.
            Some("ThrowStatement") if self.prelude.is_some() => {
                let thrown = &node["argument"];
                let what = thrown["arguments"][0]["value"]
                    .as_str()
                    .or(thrown["value"].as_str())
                    .unwrap_or("a call of the library")
                    .to_string();
                vec![Stmt::Expr(self.native(
                    "throw",
                    vec![Expr::Lit(Value::str(&what))],
                    node,
                ))]
            }
            // And what is tried is run: where it throws, that is said, and nothing is caught.
            Some("TryStatement") if self.prelude.is_some() => self.block(&node["block"]),
            // A name given another value, as a statement of its own.
            Some("ExpressionStatement")
                if matches!(
                    node["expression"]["type"].as_str(),
                    Some("AssignmentExpression" | "UpdateExpression")
                ) =>
            {
                vec![self.assign(&node["expression"])]
            }
            Some("ExpressionStatement") => vec![Stmt::Expr(self.expr(&node["expression"]))],
            Some("ContinueStatement") if node["label"].is_null() => vec![Stmt::Continue],
            Some("ContinueStatement") => vec![Stmt::Expr(self.no(node, "a continue to a label"))],
            Some("WhileStatement" | "DoWhileStatement") => {
                let test = self.expr(&node["test"]);
                let body = self.branch(&node["body"]);
                vec![Stmt::Loop(
                    test,
                    body,
                    Vec::new(),
                    node["type"] == "DoWhileStatement",
                )]
            }
            // `for (init; test; update)`: what `init` declares is the loop's own.
            Some("ForStatement") => {
                let mut block = if node["init"].is_null() {
                    Vec::new()
                } else if node["init"]["type"] == "VariableDeclaration" {
                    self.stmt(&node["init"])
                } else if matches!(
                    node["init"]["type"].as_str(),
                    Some("AssignmentExpression" | "UpdateExpression")
                ) {
                    vec![self.assign(&node["init"])]
                } else {
                    vec![Stmt::Expr(self.expr(&node["init"]))]
                };
                let test = if node["test"].is_null() {
                    Expr::Lit(Value::Bool(true))
                } else {
                    self.expr(&node["test"])
                };
                let step = if node["update"].is_null() {
                    Vec::new()
                } else if matches!(
                    node["update"]["type"].as_str(),
                    Some("AssignmentExpression" | "UpdateExpression")
                ) {
                    vec![self.assign(&node["update"])]
                } else {
                    vec![Stmt::Expr(self.expr(&node["update"]))]
                };
                let body = self.branch(&node["body"]);
                block.push(Stmt::Loop(test, body, step, false));
                vec![Stmt::If(Expr::Lit(Value::Bool(true)), block, Vec::new())]
            }
            Some("ReturnStatement") => {
                let argument = &node["argument"];
                vec![Stmt::Return(if argument.is_null() {
                    None
                } else {
                    Some(self.expr(argument))
                })]
            }
            Some("IfStatement") => {
                let test = self.expr(&node["test"]);
                let then = self.branch(&node["consequent"]);
                let otherwise = if node["alternate"].is_null() {
                    Vec::new()
                } else {
                    self.branch(&node["alternate"])
                };
                vec![Stmt::If(test, then, otherwise)]
            }
            // What a block declares is gone at its end: it is run as a branch always taken.
            Some("BlockStatement") => {
                vec![Stmt::If(
                    Expr::Lit(Value::Bool(true)),
                    self.block(node),
                    Vec::new(),
                )]
            }
            Some("EmptyStatement") => Vec::new(),
            Some("BreakStatement") if node["label"].is_null() => vec![Stmt::Break],
            Some("BreakStatement") => vec![Stmt::Expr(self.no(node, "a break to a label"))],
            Some("ForOfStatement")
                if node["await"] != true
                    && node["left"]["type"] == "VariableDeclaration"
                    && node["left"]["declarations"]
                        .as_array()
                        .is_some_and(|all| all.len() == 1) =>
            {
                let pattern = self.pattern(&node["left"]["declarations"][0]["id"]);
                let list = self.expr(&node["right"]);
                let body = self.branch(&node["body"]);
                vec![Stmt::Each(pattern, list, body)]
            }
            Some("SwitchStatement") => {
                let on = self.expr(&node["discriminant"]);
                let cases = node["cases"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|case| {
                        let test = if case["test"].is_null() {
                            None
                        } else {
                            Some(self.expr(&case["test"]))
                        };
                        let body = case["consequent"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .flat_map(|statement| self.stmt(statement))
                            .collect();
                        (test, body)
                    })
                    .collect();
                vec![Stmt::Switch(on, cases)]
            }
            other => {
                let what = format!("a statement the engine does not run: {}", other.unwrap_or("?"));
                vec![Stmt::Expr(self.no(node, &what))]
            }
        }
    }

    /// `name = value`, `name += value`, `name++`: a name of this function given another
    /// value. Only a name the function declares itself, that no function inside it reads.
    fn assign(&mut self, node: &Json) -> Stmt {
        let update = node["type"] == "UpdateExpression";
        let target = if update { &node["argument"] } else { &node["left"] };
        let Some(name) = target["name"].as_str().filter(|_| target["type"] == "Identifier") else {
            return Stmt::Expr(self.no(
                node,
                "a field or a place given another value: make another object or list",
            ));
        };
        let allowed = match self.scopes.last() {
            Some(scope) if !scope.declared.contains(name) => {
                Err("a name given another value that the function around it does not declare")
            }
            Some(scope) if scope.shared.contains(name) => {
                Err("a name given another value that a function inside reads")
            }
            Some(_) => Ok(()),
            None => Err("a name given another value outside a function"),
        };
        if let Err(why) = allowed {
            return Stmt::Expr(self.no(node, why));
        }
        let sym = self.names.of(name);
        let held = || Box::new(Expr::Var(sym, 0));
        let operator = node["operator"].as_str().unwrap_or("");
        if update {
            // `n++` and `n--`: the number it is, and one more or less.
            let number = Box::new(Expr::Neg(Box::new(Expr::Neg(held()))));
            let by = if operator == "++" {
                Binary::Add
            } else {
                Binary::Sub
            };
            return Stmt::Assign(
                sym,
                Expr::Binary(by, number, Box::new(Expr::Lit(Value::Num(1.0)))),
            );
        }
        let right = Box::new(self.expr(&node["right"]));
        let value = match operator {
            "=" => *right,
            "+=" => Expr::Binary(Binary::Add, held(), right),
            "-=" => Expr::Binary(Binary::Sub, held(), right),
            "*=" => Expr::Binary(Binary::Mul, held(), right),
            "/=" => Expr::Binary(Binary::Div, held(), right),
            "%=" => Expr::Binary(Binary::Rem, held(), right),
            "??=" => Expr::Coalesce(held(), right),
            "||=" => Expr::Or(held(), right),
            "&&=" => Expr::And(held(), right),
            other => {
                let what = format!("the operator {other}");
                return Stmt::Expr(self.no(node, &what));
            }
        };
        Stmt::Assign(sym, value)
    }

    fn branch(&mut self, node: &Json) -> Vec<Stmt> {
        if node["type"] == "BlockStatement" {
            self.block(node)
        } else {
            self.stmt(node)
        }
    }

    /// The arguments of a call: `...list` among them is each of its items.
    fn list(&mut self, nodes: &Json) -> Vec<Expr> {
        nodes
            .as_array()
            .into_iter()
            .flatten()
            .map(|node| {
                if node["type"] == "SpreadElement" {
                    Expr::Spread(Box::new(self.expr(&node["argument"])))
                } else {
                    self.expr(node)
                }
            })
            .collect()
    }

    fn expr(&mut self, node: &Json) -> Expr {
        let form = node["type"].as_str().unwrap_or("?");
        // A name is given another value by a statement of its own: one inside an expression
        // gives its value too, and in an order the engine does not follow.
        if matches!(form, "AssignmentExpression" | "UpdateExpression") {
            return self.no(
                node,
                "a name given another value inside an expression: write it as a statement of its own",
            );
        }
        if !crate::support::runs_form("syntax", form) {
            let what = format!("an expression the engine does not run: {form}");
            return self.no(node, &what);
        }
        match node["type"].as_str() {
            // `/a+/g`: read here, once. One the engine does not match is said, and so is
            // one that is no pattern at all.
            Some("Literal") if node["regex"].is_object() => {
                let pattern = node["regex"]["pattern"].as_str().unwrap_or("");
                let flags = node["regex"]["flags"].as_str().unwrap_or("");
                match crate::regex::Regex::new(pattern, flags) {
                    Ok(regex) => Expr::Lit(Value::Lib(Arc::new(Lib::Regex(Arc::new(regex))))),
                    Err(why) => self.no(node, &why),
                }
            }
            Some("Literal") => match &node["value"] {
                Json::String(text) if self.half.is_some_and(|half| text.contains(half)) => {
                    self.no(node, "a text that holds half a letter")
                }
                Json::String(text) => Expr::Lit(Value::str(text)),
                Json::Bool(value) => Expr::Lit(Value::Bool(*value)),
                Json::Number(number) => Expr::Lit(Value::Num(number.as_f64().unwrap_or(f64::NAN))),
                Json::Null if node["raw"] == "null" => Expr::Lit(Value::Null),
                // A number too big to hold is written out in the code: it is infinite.
                Json::Null
                    if node["raw"]
                        .as_str()
                        .is_some_and(|raw| raw.parse::<f64>().is_ok_and(f64::is_infinite)) =>
                {
                    Expr::Lit(Value::Num(f64::INFINITY))
                }
                // A whole number of any size, where it is one the engine holds.
                _ if node["bigint"].is_string() => {
                    let digits = node["bigint"].as_str().unwrap_or("").replace('_', "");
                    match digits.parse::<Whole>() {
                        Ok(value) => Expr::Lit(Value::big(value)),
                        Err(_) => self.no(node, "a whole number the engine does not read"),
                    }
                }
                _ => self.no(node, "a literal that is no text, number, boolean or null"),
            },
            Some("TemplateLiteral")
                if self.half.is_some_and(|half| {
                    node["quasis"].as_array().into_iter().flatten().any(|quasi| {
                        quasi["value"]["cooked"]
                            .as_str()
                            .is_some_and(|text| text.contains(half))
                    })
                }) =>
            {
                self.no(node, "a text that holds half a letter")
            }
            Some("TemplateLiteral") if node["expressions"].as_array().is_some_and(Vec::is_empty) => {
                Expr::Lit(Value::str(
                    node["quasis"][0]["value"]["cooked"].as_str().unwrap_or(""),
                ))
            }
            Some("TemplateLiteral") => {
                let texts = node["quasis"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|quasi| Arc::from(quasi["value"]["cooked"].as_str().unwrap_or("")))
                    .collect();
                Expr::Template(texts, self.list(&node["expressions"]))
            }
            Some("Identifier") => {
                let name = node["name"].as_str().unwrap_or("");
                if name == "undefined" {
                    return Expr::Lit(Value::Undef);
                }
                if let Some(of) = self.prelude
                    && !self.scopes.iter().any(|scope| scope.declared.contains(name))
                {
                    // Another function of the same module, or a module of the library.
                    if let Some(held) = self.own.get(name).cloned() {
                        let member = self.names.of(&held);
                        return Expr::Member(
                            Box::new(Expr::Lit(Value::Lib(Arc::new(Lib::Module(of))))),
                            member,
                        );
                    }
                    match self.ambient.get(name) {
                        Some((module, None)) => {
                            return Expr::Lit(Value::Lib(Arc::new(Lib::Module(*module))));
                        }
                        Some((module, Some(member))) => {
                            return Expr::Member(
                                Box::new(Expr::Lit(Value::Lib(Arc::new(Lib::Module(*module))))),
                                *member,
                            );
                        }
                        None if !matches!(name, "NaN" | "Infinity") => {
                            let what = format!("{name}, which the prelude does not declare");
                            return self.no(node, &what);
                        }
                        None => {}
                    }
                }
                if matches!(name, "NaN" | "Infinity")
                    && !self.scopes.iter().any(|scope| scope.declared.contains(name))
                {
                    return Expr::Lit(Value::Num(if name == "NaN" { f64::NAN } else { f64::INFINITY }));
                }
                let hidden = self.scopes.iter().any(|scope| scope.declared.contains(name));
                let name = match (self.import_of(name), self.links.own.get(name)) {
                    (Some(Imported::Renamed(declared)), _) => declared.clone(),
                    (None, Some(held)) if !hidden => held.clone(),
                    _ => name.to_string(),
                };
                Expr::Var(self.names.of(&name), self.line(node))
            }
            Some("ArrayExpression") => Expr::Array(
                node["elements"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|element| {
                        if element["type"] == "SpreadElement" {
                            Item::Spread(self.expr(&element["argument"]))
                        } else {
                            Item::One(self.expr(element))
                        }
                    })
                    .collect(),
            ),
            Some("ObjectExpression") => Expr::Object(
                node["properties"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|property| {
                        if property["type"] == "SpreadElement" {
                            Field::Spread(self.expr(&property["argument"]))
                        } else if matches!(property["kind"].as_str(), Some("get" | "set")) {
                            // What it reads is worked out when it is read, not when it is written.
                            Field::Spread(self.no(property, "a getter or a setter: write a field"))
                        } else if property["computed"] == true {
                            Field::Computed(self.expr(&property["key"]), self.expr(&property["value"]))
                        } else {
                            let key = self.key(&property["key"]);
                            Field::One(key, self.expr(&property["value"]))
                        }
                    })
                    .collect(),
            ),
            Some("ArrowFunctionExpression" | "FunctionExpression") => Expr::Function(self.function(node)),
            Some("ConditionalExpression") => Expr::Cond(
                Box::new(self.expr(&node["test"])),
                Box::new(self.expr(&node["consequent"])),
                Box::new(self.expr(&node["alternate"])),
            ),
            Some("LogicalExpression") => {
                let left = Box::new(self.expr(&node["left"]));
                let right = Box::new(self.expr(&node["right"]));
                match node["operator"].as_str() {
                    Some("&&") => Expr::And(left, right),
                    Some("||") => Expr::Or(left, right),
                    Some("??") => Expr::Coalesce(left, right),
                    other => {
                        let what = format!("the operator {}", other.unwrap_or("?"));
                        self.no(node, &what)
                    }
                }
            }
            // `x == null` is true of nothing and of what is not there, and of nothing else:
            // `(x ?? null) === null`. Any other `==` turns one kind of value into another.
            Some("BinaryExpression") if matches!(node["operator"].as_str(), Some("==" | "!=")) => {
                let nothing = |side: &Json| {
                    (side["type"] == "Literal" && side["raw"] == "null")
                        || (side["type"] == "Identifier" && side["name"] == "undefined")
                };
                let other = if nothing(&node["right"]) {
                    &node["left"]
                } else if nothing(&node["left"]) {
                    &node["right"]
                } else {
                    return self.no(node, "== between two things that are not nothing: write ===");
                };
                Expr::Binary(
                    if node["operator"] == "==" {
                        Binary::Eq
                    } else {
                        Binary::Ne
                    },
                    Box::new(Expr::Coalesce(
                        Box::new(self.expr(other)),
                        Box::new(Expr::Lit(Value::Null)),
                    )),
                    Box::new(Expr::Lit(Value::Null)),
                )
            }
            Some("BinaryExpression") => {
                let operator = match node["operator"].as_str() {
                    Some("===") => Binary::Eq,
                    Some("!==") => Binary::Ne,
                    Some("<") => Binary::Lt,
                    Some("<=") => Binary::Le,
                    Some(">") => Binary::Gt,
                    Some(">=") => Binary::Ge,
                    Some("+") => Binary::Add,
                    Some("-") => Binary::Sub,
                    Some("*") => Binary::Mul,
                    Some("/") => Binary::Div,
                    Some("%") => Binary::Rem,
                    // A power: of whole numbers of any size it is multiplied out, and of
                    // numbers it is not followed.
                    Some("**") => {
                        let args = vec![self.expr(&node["left"]), self.expr(&node["right"])];
                        return self.native("power", args, node);
                    }
                    other => {
                        let what = format!("the operator {}", other.unwrap_or("?"));
                        return self.no(node, &what);
                    }
                };
                Expr::Binary(
                    operator,
                    Box::new(self.expr(&node["left"])),
                    Box::new(self.expr(&node["right"])),
                )
            }
            Some("UnaryExpression") => match node["operator"].as_str() {
                Some("!") => Expr::Not(Box::new(self.expr(&node["argument"]))),
                Some("-") => Expr::Neg(Box::new(self.expr(&node["argument"]))),
                // `+x` is the number `x` is: what negating it twice gives.
                Some("+") => Expr::Neg(Box::new(Expr::Neg(Box::new(self.expr(&node["argument"]))))),
                Some("void") => Expr::Lit(Value::Undef),
                Some("typeof") => Expr::Call(
                    Box::new(Expr::Lit(Value::Lib(Arc::new(Lib::Native("typeof"))))),
                    vec![self.expr(&node["argument"])],
                    self.line(node),
                ),
                other => {
                    let what = format!("the operator {}", other.unwrap_or("?"));
                    self.no(node, &what)
                }
            },
            // `Rules.OneTurn`, of a file imported as a namespace: the name that file declares.
            Some("MemberExpression")
                if node["computed"] != true
                    && node["object"]["type"] == "Identifier"
                    && node["property"]["type"] == "Identifier"
                    && node["object"]["name"]
                        .as_str()
                        .is_some_and(|name| matches!(self.import_of(name), Some(Imported::Namespace(_)))) =>
            {
                let member = node["property"]["name"].as_str().unwrap_or("");
                let member = match self.import_of(node["object"]["name"].as_str().unwrap_or("")) {
                    Some(Imported::Namespace(members)) => members.get(member).cloned(),
                    _ => None,
                }
                .unwrap_or_else(|| member.to_string());
                Expr::Var(self.names.of(&member), self.line(node))
            }
            Some("MemberExpression") => {
                let object = self.expr(&node["object"]);
                // Inside a `?.` chain, what is read of nothing is nothing: an object with no
                // fields stands in for it.
                let object = Box::new(if self.chain > 0 {
                    Expr::Coalesce(Box::new(object), Box::new(Expr::Object(Vec::new())))
                } else {
                    object
                });
                if node["computed"] == true {
                    Expr::Index(object, Box::new(self.expr(&node["property"])))
                } else {
                    Expr::Member(object, self.key(&node["property"]))
                }
            }
            Some("ChainExpression") => {
                self.chain += 1;
                let chained = self.expr(&node["expression"]);
                self.chain -= 1;
                chained
            }
            Some("ParenthesizedExpression") => self.expr(&node["expression"]),
            Some("TSAsExpression" | "TSSatisfiesExpression" | "TSNonNullExpression" | "TSTypeAssertion") => {
                self.expr(&node["expression"])
            }
            Some("CallExpression") => {
                let line = self.line(node);
                let call = Expr::Call(
                    Box::new(self.expr(&node["callee"])),
                    self.list(&node["arguments"]),
                    line,
                );
                if self.chain == 0 {
                    return call;
                }
                // Inside a `?.` chain, calling what is not there gives nothing: the call is
                // made only where there is something to call.
                let callee = self.expr(&node["callee"]);
                Expr::Cond(
                    Box::new(Expr::Binary(
                        Binary::Eq,
                        Box::new(Expr::Coalesce(Box::new(callee), Box::new(Expr::Lit(Value::Null)))),
                        Box::new(Expr::Lit(Value::Null)),
                    )),
                    Box::new(Expr::Lit(Value::Undef)),
                    Box::new(call),
                )
            }
            // `new RegExp(pattern, flags)`: read when it is come to.
            Some("NewExpression") if node["callee"]["name"] == "RegExp" => {
                let args = self.list(&node["arguments"]);
                self.native("regexp", args, node)
            }
            Some("NewExpression") => match node["callee"]["name"].as_str() {
                Some(name) => Expr::New(
                    self.names.of(name),
                    self.list(&node["arguments"]),
                    self.line(node),
                ),
                // `new SchemaIssue.MissingKey(...)`: why an optic the code wrote leads nowhere.
                // Nothing reads inside one.
                None if node["callee"]["object"]["name"] == "SchemaIssue" => {
                    Expr::Lit(Value::Lib(Arc::new(Lib::Issue)))
                }
                // `new Cause.TimeoutError(...)`: a class the library gives, made as the library
                // makes one. What is no class of it says so where it is made.
                None if node["callee"]["type"] == "MemberExpression"
                    && node["callee"]["computed"] != true
                    && node["callee"]["object"]["type"] == "Identifier" =>
                {
                    let mut args = vec![self.expr(&node["callee"])];
                    args.extend(self.list(&node["arguments"]));
                    self.native("construct", args, node)
                }
                None => self.no(node, "new of something that is not a class by name"),
            },
            Some("YieldExpression") => Expr::Yield(Box::new(self.expr(&node["argument"]))),
            other => {
                let what = format!("an expression the engine does not run: {}", other.unwrap_or("?"));
                self.no(node, &what)
            }
        }
    }
}
