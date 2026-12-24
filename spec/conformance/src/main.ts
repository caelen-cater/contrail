#!/usr/bin/env bun
import { clientMode } from "./client/mode.ts";
import { relayMode } from "./relay/mode.ts";
import { vectorsMode } from "./vectors/mode.ts";
import { Failure } from "./harness/check.ts";
import { receiverMode } from "./live/receiver-app.ts";
import { senderMode } from "./live/sender-app.ts";
import { type Options, UsageError, parseOptions, usage } from "./options.ts";

const MODES: Record<string, (o: Options) => Promise<number>> = {
  vectors: vectorsMode,
  relay: relayMode,
  client: clientMode,
  receiver: receiverMode,
  sender: senderMode,
};

async function main(): Promise<number> {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === undefined || mode === "--help" || mode === "-h" || mode === "help") {
    console.log(usage());
    return mode === undefined ? 2 : 0;
  }
  const run = MODES[mode];
  if (!run) throw new UsageError(`There is no mode called "${mode}".`);
  return run(parseOptions(rest));
}

try {
  process.exit(await main());
} catch (e) {
  if (e instanceof UsageError) {
    console.error(`${e.message}\n\n${usage()}`);
    process.exit(2);
  }
  if (e instanceof Failure) console.error(`${e.message}\n  expected: ${e.expected}\n  got:      ${e.actual}`);
  else console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
