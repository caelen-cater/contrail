import type { Log, LogLevel } from "@contrail/relay-core";

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function isLogLevel(text: string): text is LogLevel {
  return Object.hasOwn(ORDER, text);
}

/** One JSON object per line on standard output. */
export function jsonLog(least: LogLevel, write = (line: string) => void process.stdout.write(line)): Log {
  return (level, event, fields) => {
    if (ORDER[level] < ORDER[least]) return;
    write(`${JSON.stringify({ time: new Date().toISOString(), level, event, ...fields })}\n`);
  };
}

/** The shape of a path, without the codes and device IDs in it. */
export function route(pathname: string): string {
  if (pathname.startsWith("/v1/pair/code/")) return "/v1/pair/code/:code";
  if (pathname.startsWith("/c/")) return "/c/:deviceId";
  return pathname.slice(0, 100);
}
