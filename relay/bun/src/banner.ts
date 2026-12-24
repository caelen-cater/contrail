import { fingerprint } from "./certificate.ts";
import type { Machine } from "./machine.ts";
import type { RunningRelay } from "./server.ts";
import type { Settings } from "./settings.ts";

function origin(scheme: "http" | "https", host: string, port: number): string {
  return `${scheme}://${host}${port === (scheme === "https" ? 443 : 80) ? "" : `:${port}`}`;
}

/** What a person needs to know after starting the relay: which address to open. */
export function banner(
  settings: Pick<Settings, "origins" | "tlsFiles">,
  relay: Pick<RunningRelay, "httpPort" | "httpsPort" | "certificate">,
  machine: Machine,
): string {
  const { httpPort, httpsPort, certificate } = relay;
  const { origins, tlsFiles } = settings;
  const lines = ["", "Contrail relay is running.", ""];
  const row = (label: string, address: string) => lines.push(`  ${label.padEnd(28)}${address}`);

  origins.forEach((address, index) => row(index === 0 ? "Open:" : "", address));
  if (httpPort !== null) row("On this computer:", origin("http", "localhost", httpPort));
  else row("On this computer:", origin("https", "localhost", httpsPort!));
  if (origins.length === 0) {
    const hosts = [...machine.v4, ...machine.names.filter((name) => name.endsWith(".local"))];
    hosts.forEach((host, index) =>
      row(
        index === 0 ? "From another computer:" : "",
        httpsPort !== null ? origin("https", host, httpsPort) : origin("http", host, httpPort!),
      ),
    );
    if (httpsPort === null) lines.push("", "  Browsers only share a screen from an https address, or on this computer itself.");
  }
  if (certificate !== null && tlsFiles === null && httpsPort !== null) {
    lines.push(
      "",
      `  The certificate on port ${httpsPort} is one the relay made itself, so a browser warns the`,
      "  first time. Its SHA-256 fingerprint, to compare with what the browser shows:",
      `  ${fingerprint(certificate).slice(0, 48)}`,
      `  ${fingerprint(certificate).slice(48)}`,
    );
  }
  return `${lines.join("\n")}\n\n`;
}
