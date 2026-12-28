# Working on Contrail

**The most useful thing is a real device.** Nearly everything has run in tests, emulators and simulators only. If you have tried it on a television, a phone, a Raspberry Pi or a PC with a graphics card, [say what happened](https://github.com/caelen-cater/contrail/issues), also when all of it worked.

**Build and test.** The [README](README.md#work-on-it) has the packages and the commands for the core, the relay, the page that sends and the display for Linux. Each folder's own README has the rest. Before you send a change:

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

```bash
bun run check && bun run test          # in the folder that you changed
```

The workflows in [`.github/workflows`](.github/workflows) run all of it, on the systems that each part is for.

**What to know before you change something**

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) says how the parts fit together, and [docs/DECISIONS.md](docs/DECISIONS.md) why they are as they are. If you change a decision, change its line there too, with the reason.
- A change to what devices say to each other begins in [spec/PROTOCOL.md](spec/PROTOCOL.md), with its test vectors and the [conformance suite](spec/conformance).
- A fix comes with a test that fails without it.
- Say that something works only if you have seen it work, and on what.
- Words that people see are plain, short and in British spelling. [`words.ts`](apps/web/src/words.ts) shows how.

Contributions are under the [Apache License 2.0](LICENSE), as everything here is. Nothing under the GPL, LGPL or AGPL can be copied, linked or bundled.

Found a weakness? [SECURITY.md](SECURITY.md) says how to report it in private.
