import type { IpcHostLogEntry } from '../../../shared';

export const MAX_CONSOLE_LOG_LINES = 1000;

export type ConsoleLogEntry = IpcHostLogEntry & { readonly id: number };

function normalizeMaxLines(maxLines: number): number {
  if (!Number.isFinite(maxLines) || maxLines <= 0) {
    return 0;
  }
  return Math.floor(maxLines);
}

/**
 * Appends a batch of log entries to an immutable ring buffer capped at `maxLines`,
 * dropping the oldest entries when the capacity would be exceeded.
 */
export function appendLogEntries<T extends IpcHostLogEntry>(
  entries: readonly T[],
  incoming: readonly T[],
  maxLines = MAX_CONSOLE_LOG_LINES,
): T[] {
  const limit = normalizeMaxLines(maxLines);
  if (limit === 0) {
    return [];
  }

  if (incoming.length >= limit) {
    return incoming.slice(incoming.length - limit);
  }

  const total = entries.length + incoming.length;
  if (total <= limit) {
    return [...entries, ...incoming];
  }

  const dropCount = total - limit;
  return [...entries.slice(dropCount), ...incoming];
}

/**
 * Appends a single log entry to an immutable ring buffer capped at `maxLines`.
 */
export function appendLogEntry<T extends IpcHostLogEntry>(
  entries: readonly T[],
  entry: T,
  maxLines = MAX_CONSOLE_LOG_LINES,
): T[] {
  return appendLogEntries(entries, [entry], maxLines);
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Formats an entry timestamp as `HH:MM:SS`, falling back to the raw timestamp string
 * (or an ISO timestamp when empty) if parsing fails.
 */
export function formatLogTimestamp(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    const trimmed = timestamp.trim();
    return trimmed.length > 0 ? trimmed : new Date(0).toISOString();
  }
  return `${padTwo(parsed.getHours())}:${padTwo(parsed.getMinutes())}:${padTwo(parsed.getSeconds())}`;
}

/**
 * Formats a log entry as `[HH:MM:SS] [source/stream] line`.
 */
export function formatLogEntryLine(entry: IpcHostLogEntry): string {
  const timeLabel = formatLogTimestamp(entry.timestamp);
  return `[${timeLabel}] [${entry.source}/${entry.stream}] ${entry.line}`;
}

/**
 * Serializes console log entries into newline-delimited `.log` text for export.
 */
export function serializeLogsForDownload(entries: readonly IpcHostLogEntry[]): string {
  return entries.map(formatLogEntryLine).join('\n');
}
