//! `spec/vectors`, which are made by an implementation of its own in TypeScript, and
//! the official CPace vectors among them.
#![allow(clippy::unwrap_used)]

use std::{collections::BTreeSet, fs, path::PathBuf};

use contrail_testkit::functions;
use serde_json::Value;

fn folder() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../spec/vectors")
}

/// Whether an answer has everything that is expected. More is fine.
fn has(answer: &Value, expected: &Value) -> bool {
    match (answer, expected) {
        (Value::Object(answer), Value::Object(expected)) => expected
            .iter()
            .all(|(key, value)| answer.get(key).is_some_and(|answer| has(answer, value))),
        (Value::Array(answer), Value::Array(expected)) => {
            answer.len() == expected.len()
                && answer
                    .iter()
                    .zip(expected)
                    .all(|(answer, expected)| has(answer, expected))
        }
        _ => answer == expected,
    }
}

/// Runs one file. Gives how many cases it has.
fn run(file: &str) -> usize {
    let path = folder().join(file);
    let text =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let vectors: Value = serde_json::from_str(&text).unwrap();
    let name = vectors["do"].as_str().unwrap();
    let cases = vectors["cases"].as_array().unwrap();
    assert!(!cases.is_empty(), "{file} has no cases");
    let mut wrong = Vec::new();
    for case in cases {
        let result = functions::call(name, &case["in"]).expect("the function exists");
        let right = match (&result, case["error"].as_bool()) {
            (Err(_), Some(true)) => true,
            (Ok(answer), None) => has(answer, &case["out"]),
            _ => false,
        };
        if !right {
            wrong.push(format!("{}: got {result:?}, expected {case}", case["name"]));
        }
    }
    assert!(wrong.is_empty(), "{file}:\n{}", wrong.join("\n"));
    cases.len()
}

macro_rules! vectors {
    ($($test:ident: $file:literal,)*) => {
        $(#[test] fn $test() { run($file); })*

        #[test]
        fn every_file_is_tested_and_every_function_has_one() {
            let tested: BTreeSet<String> = [$($file.to_owned()),*].into();
            let present: BTreeSet<String> = fs::read_dir(folder())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .filter(|name| name.ends_with(".json"))
                .collect();
            assert_eq!(present, tested);
            for name in functions::NAMES.iter().filter(|name| **name != "hello") {
                assert!(tested.contains(&format!("{name}.json")), "{name}");
            }
        }
    };
}

vectors! {
    code_parse: "code.parse.json",
    cpace_of_the_draft: "cpace-draft.json",
    cpace_ci: "cpace.ci.json",
    cpace: "cpace.json",
    envelope_decode: "envelope.decode.json",
    envelope_encode: "envelope.encode.json",
    identity: "identity.json",
    link_build: "link.build.json",
    link_parse: "link.parse.json",
    message_decode: "message.decode.json",
    message_encode: "message.encode.json",
    noise: "noise.json",
    psk: "psk.json",
    relay_host_value: "relay.host_value.json",
    relay_auth: "relay_auth.json",
    verify_proof: "verify_proof.json",
}
