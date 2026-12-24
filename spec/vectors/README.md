# Test vectors

One JSON file per function of the [driver protocol](../conformance/DRIVER.md). Each file is

```json
{
  "do": "code.parse",
  "cases": [
    { "name": "what it checks", "in": { "text": "k7-4m9x" }, "out": { "public": "K7", "secret": "4M9X" } },
    { "name": "what must fail", "in": { "text": "K7 4M9I" }, "error": true }
  ]
}
```

`in` and `out` are the fields of the request and of its answer. A client passes when every case gives `out`, or any error where `error` is `true`. Fields in the answer that `out` does not have are ignored, at any depth: a reader may keep an unknown field or drop it. Text in the files is JSON, so `\u00a0` is one character.

A link can be percent encoded in more than one right way (`r=localhost:8080` and `r=localhost%3A8080`). For `link.build`, compare what the two links mean, for example by parsing both, and not their text.

The files are made by `bun run vectors` in `spec/conformance`, which has its own implementation of every step, separate from the Rust core. `bun run vectors --check` fails when a file is not what the generator makes. Do not edit them by hand. `cpace-draft.json` holds the official vectors: "Test vectors from draft-irtf-cfrg-cpace-21, Copyright (c) 2026 IETF Trust and the persons identified as the document authors; subject to BCP 78 and the IETF Trust Legal Provisions." The draft's example has associated data, which Contrail leaves empty, so the two cases with its keys check the shares and not the ISK. `cpace.json` checks the ISK, and the suite's own code is tested against the draft's ISK.
