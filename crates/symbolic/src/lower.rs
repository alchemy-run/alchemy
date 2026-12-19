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
    /// The files it imports by a path of its own: `./Account.aggregate.ts`.
    pub imports: Vec<String>,
    /// A module of the library under a name of the file's own, with the name the library
    /// gives it: `import * as Arr from "effect/Array"`.
    pub aliases: Vec<(Sym, Sym)>,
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
        self.unread.extend(other.unread);
        self.versioned |= other.versioned;
    }
}

/// A place in the model's code: which file, and the line in it. One number, so that
/// lowered code stays small: `Program::place` writes it out.
pub const FILE: u32 = 1_000_000;

struct Lowering<'a> {
    names: &'a mut Names,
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
    /// What each name a file of the model imports stands for there. The model's files are
    /// one namespace, so a name imported under another (`{ a as b }`) is the name it is
    /// declared as, and a file imported as a namespace (`* as Rules`) is that namespace.
    imported: FxHashMap<String, Imported>,
}

/// What a name a file imports from another of the model's files stands for.
enum Imported {
    /// `import { declared as local }`: the name the other file declares.
    Renamed(String),
    /// `import * as local`: the other file, whose members are the names it declares.
    Namespace,
}

impl Lowering<'_> {
    /// What an imported name stands for where it is read: nothing where a function around
    /// declares a name of its own that hides it.
    fn import_of(&self, name: &str) -> Option<&Imported> {
        if self.scopes.iter().any(|scope| scope.declared.contains(name)) {
            return None;
        }
        self.imported.get(name)
    }
}

/// The names a file imports from the model's other files, by what they stand for.
fn imports_of(tree: &Json) -> FxHashMap<String, Imported> {
    let mut imported = FxHashMap::default();
    for statement in tree["body"].as_array().into_iter().flatten() {
        let relative = statement["source"]["value"]
            .as_str()
            .is_some_and(|from| from.starts_with('.'));
        if statement["type"] != "ImportDeclaration" || statement["importKind"] == "type" || !relative {
            continue;
        }
        for specifier in statement["specifiers"].as_array().into_iter().flatten() {
            let Some(local) = specifier["local"]["name"].as_str() else {
                continue;
            };
            match specifier["type"].as_str() {
                Some("ImportNamespaceSpecifier") => {
                    imported.insert(local.to_string(), Imported::Namespace);
                }
                Some("ImportSpecifier") if specifier["importKind"] != "type" => {
                    let declared = specifier["imported"]["name"]
                        .as_str()
                        .or(specifier["imported"]["value"].as_str())
                        .unwrap_or(local);
                    if declared != local {
                        imported.insert(local.to_string(), Imported::Renamed(declared.to_string()));
                    }
                }
                _ => {}
            }
        }
    }
    imported
}

/// What a function may give another value to: a name it declares itself, that no function
/// written inside it reads. A function inside holds the name as it was when the function
/// was made, where JavaScript has it see every later value, so such a name is not followed.
#[derive(Default)]
struct Scope {
    declared: std::collections::HashSet<String>,
    shared: std::collections::HashSet<String>,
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
                            Some("map" | "filter" | "flatMap" | "some" | "every" | "find" | "reduce")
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
    scope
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

pub fn module(source: &str, path: &str, file: u32, names: &mut Names) -> Result<Module, String> {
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
    let tree: Json = serde_json::from_str(&parsed.program.to_estree_json(true, true))
        .map_err(|error| error.to_string())?;
    let mut lowering = Lowering {
        names,
        file,
        source,
        unread: Vec::new(),
        chain: 0,
        versioned: false,
        scopes: Vec::new(),
        imported: imports_of(&tree),
    };
    let mut module = Module {
        classes: FxHashMap::default(),
        consts: Vec::new(),
        layers: FxHashMap::default(),
        versioned: false,
        unread: Vec::new(),
        files: Vec::new(),
        imports: Vec::new(),
        aliases: Vec::new(),
    };
    for statement in tree["body"].as_array().into_iter().flatten() {
        if statement["type"] == "ImportDeclaration" && statement["importKind"] != "type" {
            // `import * as Arr from "effect/Array"` and `import { Array as Arr } from "effect"`.
            let from = statement["source"]["value"].as_str().unwrap_or("");
            for specifier in statement["specifiers"].as_array().into_iter().flatten() {
                let named = match specifier["type"].as_str() {
                    Some("ImportNamespaceSpecifier") => from.strip_prefix("effect/"),
                    Some("ImportSpecifier") if from == "effect" => specifier["imported"]["name"].as_str(),
                    _ => None,
                };
                if let (Some(named), Some(local)) = (named, specifier["local"]["name"].as_str())
                    && named != local
                {
                    let alias = (lowering.names.of(local), lowering.names.of(named));
                    module.aliases.push(alias);
                }
            }
            if let Some(from) = statement["source"]["value"]
                .as_str()
                .filter(|from| from.starts_with('.'))
            {
                module.imports.push(from.to_string());
            }
            continue;
        }
        let declaration = if statement["type"] == "ExportNamedDeclaration" {
            &statement["declaration"]
        } else {
            statement
        };
        match declaration["type"].as_str() {
            Some("ClassDeclaration") => {
                let Some(name) = declaration["id"]["name"].as_str() else {
                    continue;
                };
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
                let arguments = call["arguments"].as_array();
                let tag = arguments
                    .and_then(|list| list.first())
                    .and_then(|first| first["value"].as_str())
                    .unwrap_or(name);
                let definition = match kind {
                    Kind::Aggregate
                    | Kind::Model
                    | Kind::Decision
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
                let sym = lowering.names.of(name);
                let tag = lowering.names.of(tag);
                module.classes.insert(
                    sym,
                    Declared {
                        kind,
                        tag,
                        definition,
                        order,
                    },
                );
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
                    // A function of the module, or a plain value: what handlers call by name.
                    if !init.is_null() {
                        let sym = lowering.names.of(name);
                        let lowered = lowering.expr(init);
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
        self.file * FILE
            + 1
            + self.source.as_bytes()[..start.min(self.source.len())]
                .iter()
                .filter(|byte| **byte == b'\n')
                .count() as u32
    }

    fn no(&mut self, node: &Json, what: &str) -> Expr {
        Expr::Unread(self.line(node), Arc::from(what))
    }

    fn key(&mut self, node: &Json) -> Sym {
        let text = node["name"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| match &node["value"] {
                Json::String(text) => text.clone(),
                other => other.to_string(),
            });
        self.versioned |= text == "version";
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
        if !crate::support::runs_form("syntax", form) {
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
            Some("Literal") => match &node["value"] {
                Json::String(text) => Expr::Lit(Value::str(text)),
                Json::Bool(value) => Expr::Lit(Value::Bool(*value)),
                Json::Number(number) => Expr::Lit(Value::Num(number.as_f64().unwrap_or(f64::NAN))),
                Json::Null if node["raw"] == "null" => Expr::Lit(Value::Null),
                _ => self.no(node, "a literal that is no text, number, boolean or null"),
            },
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
                let name = match self.import_of(name) {
                    Some(Imported::Renamed(declared)) => declared.clone(),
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
                        .is_some_and(|name| matches!(self.import_of(name), Some(Imported::Namespace))) =>
            {
                let member = node["property"]["name"].as_str().unwrap_or("");
                Expr::Var(self.names.of(member), self.line(node))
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
            Some("NewExpression") => match node["callee"]["name"].as_str() {
                Some(name) => Expr::New(self.names.of(name), self.list(&node["arguments"])),
                // `new SchemaIssue.MissingKey(...)`: why an optic the code wrote leads nowhere.
                // Nothing reads inside one.
                None if node["callee"]["object"]["name"] == "SchemaIssue" => {
                    Expr::Lit(Value::Lib(Arc::new(Lib::Issue)))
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
