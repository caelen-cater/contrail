import { listed, runMode } from "../harness/cli.ts";
import { type Options, UsageError } from "../options.ts";
import { RelayTarget } from "./client.ts";
import { type RelayEnv, makeDuo, relayTests } from "./tests.ts";

export async function relayMode(o: Options): Promise<number> {
  if (listed(relayTests, o)) return 0;
  const url = o.positional[0];
  if (url === undefined) throw new UsageError("Which relay? Give its address, such as http://localhost:8787.");
  const target = new RelayTarget(url, {
    ...(o.flags.has("insecure")
      ? { tls: { rejectUnauthorized: false } }
      : o.values["ca"]
        ? { tls: { ca: await Bun.file(o.values["ca"]).text() } }
        : {}),
    ...(o.values["host"] ? { host: o.values["host"] } : {}),
    log: (line) => console.log(`      ${line}`),
  });
  await target.prepare();
  console.log(`Checking ${target.origin.origin}, which runs ${target.info.software}\n`);
  const env: RelayEnv = { target, duo: makeDuo(target), restart: o.values["restart"] };
  try {
    return await runMode("relay", target.origin.origin, relayTests, o, { lanes: 12, env: async () => env });
  } finally {
    await target.closeAll();
  }
}
