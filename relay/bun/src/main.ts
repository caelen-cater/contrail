import { banner } from "./banner.ts";
import { jsonLog } from "./log.ts";
import { thisMachine } from "./machine.ts";
import { startRelay } from "./server.ts";
import { readSettings, SettingsError } from "./settings.ts";

function giveUp(message: string): never {
  process.stderr.write(`Contrail relay cannot start. ${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const settings = readSettings(process.env);
  const log = jsonLog(settings.logLevel);
  const relay = await startRelay(settings, log);
  // On standard error, so that standard output stays one JSON object per line.
  process.stderr.write(banner(settings, relay, thisMachine()));

  const stop = (signal: string) => {
    log("info", "stopping", { signal });
    relay.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        log("error", "stop_failed", { error: String(error) });
        process.exit(1);
      },
    );
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((error: unknown) => {
  const { code, message } = error as NodeJS.ErrnoException;
  if (error instanceof SettingsError) giveUp(message);
  if (code === "EADDRINUSE") giveUp(`${message}. Another program uses that port. Set HTTP_PORT or HTTPS_PORT to a free one.`);
  if (code === "EACCES" || code === "EROFS") giveUp(`${message}. The data folder has to be writable for the user that runs the relay.`);
  giveUp(String((error as Error).stack ?? error));
});
