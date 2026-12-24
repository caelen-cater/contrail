import { listed, runMode } from "../harness/cli.ts";
import { type Options, UsageError } from "../options.ts";
import { Driver, ask } from "./driver.ts";
import { receiverTests } from "./receiver-tests.ts";
import type { ClientEnv } from "./rig.ts";
import { senderTests } from "./sender-tests.ts";

export async function clientMode(o: Options): Promise<number> {
  const role = o.values["role"];
  if (role !== undefined && role !== "sender" && role !== "receiver") throw new UsageError("--role is sender or receiver.");
  const tests = [...(role === "sender" ? [] : receiverTests), ...(role === "receiver" ? [] : senderTests)];
  if (listed(tests, o)) return 0;
  if (o.command.length === 0) throw new UsageError("Which driver? Put its command after --.");
  const lanes = Number(o.values["lanes"] ?? 8);
  if (!Number.isInteger(lanes) || lanes < 1) throw new UsageError("--lanes is a number from 1.");

  const drivers = new Set<Driver>();
  /** A driver per lane, so that one that dies takes only its own test with it. */
  const start = async (): Promise<{ driver: Driver; hello: Record<string, any> }> => {
    const driver = new Driver(o.command);
    drivers.add(driver);
    return { driver, hello: await ask(driver, "hello") };
  };
  const first = await start();
  console.log(`Checking ${first.hello["name"]} ${first.hello["version"]}, which can be ${(first.hello["roles"] ?? []).join(" and ")}\n`);
  try {
    return await runMode("client", o.command.join(" "), tests, o, {
      lanes,
      env: async (lane): Promise<ClientEnv> => {
        let mine: Driver | null = lane === 0 ? first.driver : null;
        return {
          roles: first.hello["roles"] ?? [],
          driver: async () => {
            if (!mine?.running) mine = (await start()).driver;
            return mine;
          },
        };
      },
    });
  } finally {
    await Promise.all([...drivers].map((d) => d.stop()));
  }
}
