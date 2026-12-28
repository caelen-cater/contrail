import type { Log, LogLevel } from "@contrail/relay-core";

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** One JSON object per event. Workers Logs indexes the fields. */
export function workerLog(least: string): Log {
  const threshold = ORDER[least as LogLevel] ?? ORDER.warn;
  return (level, event, fields) => {
    if (ORDER[level] >= threshold) console[level](JSON.stringify({ level, event, ...fields }));
  };
}
