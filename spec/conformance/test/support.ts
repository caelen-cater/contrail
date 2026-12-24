import { type Result, type Test, runTests } from "../src/harness/runner.ts";
import { receiverTests } from "../src/client/receiver-tests.ts";
import type { ClientEnv } from "../src/client/rig.ts";
import { senderTests } from "../src/client/sender-tests.ts";
import { ModelDriver } from "../src/model/driver.ts";
import type { ReceiverFault } from "../src/model/receiver.ts";
import type { SenderFault } from "../src/model/sender.ts";
import { RelayTarget } from "../src/relay/client.ts";
import { ModelRelay, type RelayFault } from "../src/relay/model.ts";
import { type RelayEnv, makeDuo, relayTests } from "../src/relay/tests.ts";

export const clientTests: Test<ClientEnv>[] = [...receiverTests, ...senderTests];

/** Runs relay tests against the suite's own relay, broken in the ways given. */
export async function runRelay(faults: RelayFault[], only?: string, limits = false): Promise<Result[]> {
  const relay = new ModelRelay({ faults });
  const target = new RelayTarget(`http://${relay.host}`);
  await target.prepare();
  const env: RelayEnv = { target, duo: makeDuo(target) };
  try {
    return await runTests([...relayTests], { only, limits, lanes: 12, env: async () => env });
  } finally {
    await target.closeAll();
    await relay.stop();
  }
}

/** Runs client tests against the suite's own client, broken in the ways given. */
export async function runClient(faults: { sender?: SenderFault[]; receiver?: ReceiverFault[] }, only?: string): Promise<Result[]> {
  const drivers: ModelDriver[] = [];
  try {
    return await runTests(clientTests, {
      only,
      lanes: 10,
      env: async () => {
        const driver = new ModelDriver(faults);
        drivers.push(driver);
        return { roles: ["sender", "receiver"], driver: async () => driver };
      },
    });
  } finally {
    await Promise.all(drivers.map((d) => d.stop()));
  }
}

export const failures = (results: Result[]): string[] =>
  results.filter((r) => r.outcome === "failed").map((r) => `${r.id}: ${r.reason} (expected ${r.expected}, got ${r.actual})`);
