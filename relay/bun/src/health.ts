/** Exits with 0 when the relay on this machine answers. For Docker's HEALTHCHECK. */
import { readSettings } from "./settings.ts";

const { httpPort, httpsPort, bind } = readSettings(process.env);
const host = bind === null || bind === "0.0.0.0" || bind === "::" ? "127.0.0.1" : bind.includes(":") ? `[${bind}]` : bind;
const address = httpPort !== null ? `http://${host}:${httpPort}/healthz` : `https://${host}:${httpsPort}/healthz`;
const healthy = await fetch(address, {
  signal: AbortSignal.timeout(3_000),
  // It asks itself, and only whether anything answers.
  tls: { rejectUnauthorized: false },
}).then(
  (response) => response.ok,
  () => false,
);
process.exit(healthy ? 0 : 1);
