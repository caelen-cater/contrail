# Contrail conformance suite

This program checks an implementation of the [Contrail protocol](../PROTOCOL.md) from the outside. It can check:

- a **relay**, by talking to it
- a **client** (the code that speaks the protocol inside your app), through a small program you write around it
- a whole **receiver app** or **sender app** that is running on a real device

It has its own implementation of the protocol, written from the document and not from the Rust core or the relay. When it and your code disagree, one of them reads the document wrongly, and every failure names the section to look at.

## Before you start

You need [Bun](https://bun.sh) 1.4 or later. In the root of the repository:

```bash
bun install
cd spec/conformance
bun src/main.ts --help
```

## Which mode do I need?

| You are writing | Run, in this order |
| --- | --- |
| The protocol in another language | `vectors` with your driver, then `client` with your driver |
| An app on top of the core or an SDK | `receiver` or `sender` against the running app |
| A relay | `relay` |

## Reading the output

```
pass  relay.routing.forward  334 ms
skip  relay.limits.pake  it uses up this address's rate limits. Run with --limits
FAIL  relay.routing.spoofed-from  2 ms
      An envelope with another device's from is answered with not_allowed (section 5.2)
      what happened: the code of relay.error for an envelope in someone else's name is wrong
      expected:      "not_allowed"
      got:           "peer_offline"
```

A test that did not run is `skip`, with the reason. It never counts as passed. The exit code is 1 when a test failed, 2 when the command was wrong, and 0 otherwise.

Options for every mode:

| Option | What it does |
| --- | --- |
| `--list` | Shows the tests, with the section each one checks, and runs nothing |
| `--only <pattern>` | Runs the tests whose id has the text in it. `*` stands for anything, and `,` separates several |
| `--json <file>` | Writes a report for machines: every test with its id, section, outcome, reason, `expected` and `actual` |
| `--verbose` | Shows what went back and forth, for tests that pass too |
| `--slow` | Also runs the tests that wait for a minute or more |

Test ids do not change, so CI can refer to them.

## `vectors`: encodings and cryptography

```bash
bun src/main.ts vectors                       # the suite's own code, and whether the files are up to date
bun src/main.ts vectors -- ./my-driver        # your code
```

[`../vectors`](../vectors) holds inputs and results for every function: identity, signatures, CBOR, codes, links, CPace and Noise. You can also read the files from your own unit tests and leave the driver for later. Start here: a client whose vectors fail cannot finish a handshake, and a handshake does not tell you why.

`bun run vectors` writes the files again after a change to the generator.

## `relay`: a running relay

```bash
bun src/main.ts relay http://localhost:8080
bun src/main.ts relay https://relay.example.org --limits
```

| Option | When |
| --- | --- |
| `--insecure`, `--ca <file>` | The relay has a self-signed certificate |
| `--host <host value>` | You reach the relay at an address that is not its name, such as a port forward. Devices sign the name |
| `--limits` | Checks the rate limits of section 16. This uses up the allowance of your address, for up to an hour, so do not do it to a relay that people use. The longest of these need `--slow` as well |
| `--restart <command>` | A command that restarts the relay, to check that codes survive it |

The default run opens about 50 sockets, which fits in the 60 a minute that every relay has to allow. Two runs within a minute may make the suite wait.

## `client`: your implementation, through a driver

The suite starts your **driver**, a program that wraps your client, and talks to it in lines of JSON. It plays the relay and everyone else, honest or not: relays that lie about their name, replay, drop and reorder, receivers with someone else's keys, senders that guess codes.

```bash
bun src/main.ts client --role receiver -- ./my-driver
bun src/main.ts client --role sender --only sender.pair -- java -jar driver.jar
```

`--lanes <n>` sets how many drivers run side by side (8 by default). Use 1 while you debug. What the driver writes to standard error is shown when it dies.

### Writing a driver

[`DRIVER.md`](DRIVER.md) has the whole contract. The shape is always the same: read a line, do it, answer with the same `id`. This is a complete driver in Python for one function. It is enough to run, because a driver may answer `unknown` to everything it does not have yet, and the suite skips those tests and says so.

```python
#!/usr/bin/env python3
import json, sys

ALPHABET = "23456789ACDEFGHJKMNPQRTVWXY"

def parse_code(text):
    code = "".join(c for c in text.upper() if not c.isspace() and c not in "-\u2010\u2011\u2012\u2013\u2014\u2015")
    code = code.translate(str.maketrans("BSZU", "852V"))
    if not 6 <= len(code) <= 16 or any(c not in ALPHABET for c in code):
        raise ValueError
    return {"public": code[:-4], "secret": code[-4:]}

FUNCTIONS = {
    "hello": lambda r: {"name": "my-client", "version": "0.1.0", "roles": [], "vectors": True},
    "code.parse": lambda r: parse_code(r["text"]),
}

for line in sys.stdin:
    request = json.loads(line)
    try:
        answer = {"ok": True, **FUNCTIONS[request["do"]](request)}
    except KeyError:
        answer = {"ok": False, "error": "unknown"}
    except ValueError:
        answer = {"ok": False, "error": "bad_request"}
    print(json.dumps({"id": request["id"], **answer}), flush=True)
```

```bash
$ bun src/main.ts vectors --only code.parse -- python3 driver.py
...
40 passed, 0 failed, 0 skipped, in 0.0 s
```

Then add the rest of the functions, set `roles`, and go on with `sender.start` or `receiver.start`. Those run your real client on real sockets, and report what happens as events:

```
suite   -> {"id":7,"do":"sender.start","target":{"link":"http://127.0.0.1:40123/c/bpeftl7a5d5t5i6cpoil?r=127.0.0.1:40123#k=..."},"identity":{...},"name":"Ada's phone"}
driver  -> {"id":7,"ok":true,"handle":1}
driver  -> {"event":"presence","handle":1,"online":true}
driver  -> {"event":"pair.state","handle":1,"body":{"state":"accepted","remember":true}}
driver  -> {"event":"paired","handle":1,"pairing":"anything you need to connect again"}
suite   -> {"id":8,"do":"sender.send","handle":1,"type":"session.open","body":{"sid":"t0000000001","mode":"url"}}
driver  -> {"id":8,"ok":true,"answer":{"type":"ok","body":{}}}
```

Things that catch people out:

- **Answer while you work.** Requests overlap: `sender.send` answers when the receiver has, and the suite may send others meanwhile. One driver also runs several senders and receivers at once, told apart by `handle`.
- **Flush** after every line, and write nothing else to standard output. Logs go to standard error.
- **Player orders have the fields of the message they come from**, with the same names. After `media.load` that is `{"event":"player","handle":1,"order":"load","sid":"...","url":"...","mime":"...","startAt":90000}`.
- **Use the real client**, not a copy for tests. Timers, reconnecting and storage are what these tests are about.

[`src/model/driver.ts`](src/model/driver.ts) is a finished driver of about 130 lines for the suite's own client. Try it to see a run that passes:

```bash
bun src/main.ts client -- bun src/model/driver.ts
```

## `receiver`: a receiver app that is running

For an app on a device, an emulator or a TV. The suite plays two senders. Start the app and copy the link from its QR code, or read the code off its screen:

```bash
bun src/main.ts receiver "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=..." --media https://example.org/clip.mp4
bun src/main.ts receiver --code "K7 4M9X" --relay contrail.sh
```

It says what it is waiting for:

```
  >> The receiver should ask about "Conformance A". Allow it on its screen, or with POST /v1/approval on its local API.
```

Then it casts `--media`, uses the controls from both senders, takes the cast over, comes back after leaving, and says goodbye so that nothing stays paired. The receiver has to be able to fetch `--media`, a video of at least 20 seconds. Without it, the steps that need a cast are skipped. Press Enter to pass over a step, and use `--wait <seconds>` when two minutes for each is not right.

For an Android TV emulator with a relay on your computer, start the relay with a name that both can reach, such as its address on your network.

## `sender`: a sender app that is running

```bash
bun src/main.ts sender --port 8790
```

This runs a small relay with a pretend receiver, and prints a link and a code. Open the link in your sender app and do what the suite asks: type a number, cast an address, pause, seek, stop. It checks every message the app sends, and cuts its connection once to see that it comes back. The pretend receiver plays nothing. With `--file` it also asks for a photo or a video, reads some of it over the data channel, and looks whether every read is answered, one at the end of the file too: that is how a display finds out that the sender is still there. If the app reaches your computer at another address than the one shown, set it with `--host`.

A web sender counts as a sender app too, but the relay here does not serve one. Paste the link into yours.

## Working on the suite

```bash
bun run check                  # types
bun test                       # about a minute
bun run vectors --check        # are the vector files up to date?
```

| Folder | What is in it |
| --- | --- |
| `src/protocol` | The protocol: CBOR, identity, codes, links, CPace, Noise. Only `@noble` underneath |
| `src/vectors` | The generator of `../vectors`, and the mode that checks them |
| `src/relay` | The relay tests, and a small relay of the suite's own |
| `src/client` | The client tests, the relay that misbehaves on request, and the scripted peers |
| `src/live` | The modes for running apps |
| `src/model` | A sender and a receiver that follow the protocol, and their driver |
| `src/schema` | Checks against `contrail.cddl` and the OpenAPI files |
| `src/harness` | The runner and the report |

**Tests of the tests.** `test/mutation.test.ts` breaks the suite's own relay and client on purpose, one fault at a time, and expects the right test to fail. A new test comes with a fault that it catches.

**Separate on purpose.** Do not import anything from `core` or `relay` here, and do not copy from them. If the suite shared their code, it would share their mistakes.

The check of `contrail.cddl` uses the reference implementation of CDDL: `gem install cddl -v 0.12.14`. Without Ruby and that gem, this one test is skipped. The `cddl` crate for Rust, at 0.10.7, cannot be used: it reads a key such as `sid:` as the rule `sid` and not as the text "sid".
