export class UsageError extends Error {}

export interface Options {
  positional: string[];
  /** Everything after --. */
  command: string[];
  flags: Set<string>;
  values: Record<string, string>;
}

const FLAGS = ["list", "verbose", "slow", "limits", "insecure", "check", "file"];
const VALUES = ["only", "json", "ca", "host", "restart", "role", "code", "relay", "media", "port", "lanes", "wait"];

export function parseOptions(args: string[]): Options {
  const o: Options = { positional: [], command: [], flags: new Set(), values: {} };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      o.command = args.slice(i + 1);
      break;
    }
    if (!arg.startsWith("--")) {
      o.positional.push(arg);
      continue;
    }
    const [name = "", inline] = arg.slice(2).split(/=(.*)/s);
    if (FLAGS.includes(name) && inline === undefined) {
      o.flags.add(name);
    } else if (VALUES.includes(name)) {
      const value = inline ?? args[++i];
      if (value === undefined) throw new UsageError(`--${name} needs a value.`);
      o.values[name] = value;
    } else {
      throw new UsageError(`There is no option ${arg}.`);
    }
  }
  return o;
}

export const usage = (): string => `Contrail conformance suite

  conformance vectors [-- <driver command>]
      Check the test vectors against the suite's own code, or against your client.
  conformance relay <url>
      Check a running relay from the outside.
  conformance client [--role sender|receiver] -- <driver command>
      Check a client. The suite plays the relay and everyone else.
  conformance receiver <link>
  conformance receiver --code "K7 4M9X" --relay <relay host>
      Cast to a real receiver app that is running.
  conformance sender [--port <n>]
      Run a small relay and a pretend receiver, and check the sender app that connects.

For every mode:
  --only <pattern>   Tests whose id has this in it. "*" stands for anything, "," separates several
  --list             Show the tests and do nothing
  --json <file>      Write a report for machines
  --verbose          Show what each test did
  --slow             Also run the tests that wait for a minute or more

relay:
  --limits           Also run the rate limit tests. They use up this address's allowance for up to an hour
  --insecure         Accept any certificate
  --ca <file>        Accept certificates signed by this one
  --host <value>     The relay's own host value, when it is not the one in the URL
  --restart <cmd>    Command that restarts the relay, for the test that needs it

receiver, sender:
  --wait <seconds>   How long to wait for a person at each step. Default 120. Enter skips a step
receiver:
  --media <url>      What to cast. The receiver has to be able to fetch it. Without it, nothing is cast
sender:
  --host <host>      The address that the sender app reaches this machine at. Default: its address on the network
  --file             Also ask for a photo or a video, and read it over WebRTC

client:
  --lanes <n>        How many drivers to run at once. Default 8

Exit code: 0 when nothing failed, 1 when a test failed, 2 when the command is wrong.`;
