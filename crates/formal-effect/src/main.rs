//! Checks a Domain model natively.
//!
//! It is given one request, as JSON on standard input, and prints one report,
//! as JSON. Nothing else passes between it and what started it.

mod engine;
mod eval;
mod ir;
mod lower;
mod model;
mod reads;

use std::io::Read;

// A search makes and drops small values by the million, on every core at once.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        fail(&format!("the request could not be read: {error}"));
    }
    let request: model::Request = match serde_json::from_str(&input) {
        Ok(request) => request,
        Err(error) => fail(&format!("the request is not one this engine reads: {error}")),
    };
    let engine = match engine::named(request.engine.as_deref()) {
        Ok(engine) => engine,
        Err(error) => fail(&error),
    };
    let model = match model::Model::load(&request) {
        Ok(model) => model,
        Err(error) => fail(&error),
    };
    let report = engine.check(&model);
    println!("{}", serde_json::to_string(&report).unwrap());
}

fn fail(reason: &str) -> ! {
    println!("{}", serde_json::json!({ "failed": reason }));
    std::process::exit(2);
}
