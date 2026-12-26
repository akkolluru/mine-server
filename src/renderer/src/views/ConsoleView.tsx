/// <reference types="vite/client" />
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type { IpcHostLogEntry, IpcHostState, IpcResult } from '../../../shared';
import {
  MAX_CONSOLE_LOG_LINES,
  formatLogTimestamp,
  serializeLogsForDownload,
  type ConsoleLogEntry,
} from '../utils/log-buffer';
import './ConsoleView.css';

export type ConsoleSourceFilter = 'all' | 'minecraft' | 'playit' | 'system' | 'stderr';

interface FilterOption {
  readonly id: ConsoleSourceFilter;
  readonly label: string;
}

const SOURCE_FILTERS: readonly FilterOption[] = [
  { id: 'all', label: 'ALL' },
  { id: 'minecraft', label: 'MC' },
  { id: 'playit', label: 'PLAYIT' },
  { id: 'system', label: 'SYS' },
  { id: 'stderr', label: 'ERR' },
];

export interface ConsoleViewProps {
  readonly logs: readonly ConsoleLogEntry[];
  readonly hostState: IpcHostState;
  readonly worldName?: string | undefined;
  readonly onClear: () => void;
  readonly onSendCommand?: ((command: string) => Promise<IpcResult<void>>) | undefined;
  readonly onSaveLog?: ((content: string, filename: string) => void) | undefined;
}

function buildLogFilename(worldName?: string): string {
  const slug = (worldName ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `worldpass-${slug.length > 0 ? slug : 'console'}.log`;
}

function triggerLogDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

function formatLineCountBadge(count: number): string {
  return `${count.toLocaleString('en-US')} / ${MAX_CONSOLE_LOG_LINES.toLocaleString('en-US')} lines`;
}

function getLogLineClassName(entry: IpcHostLogEntry): string {
  const classes = ['console-line', `console-line--${entry.source}`];
  if (entry.stream === 'stderr') {
    classes.push('console-line--stderr');
  }
  return classes.join(' ');
}

function getCommandPlaceholder(hostState: IpcHostState): string {
  if (hostState === 'hosting') {
    return 'Enter server command (e.g. list, save-all, say hello)...';
  }
  return 'Server must be hosting to send commands';
}

function matchesSourceFilter(entry: ConsoleLogEntry, filter: ConsoleSourceFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'stderr') {
    return entry.stream === 'stderr';
  }
  return entry.source === filter;
}

export function ConsoleView({
  logs,
  hostState,
  worldName,
  onClear,
  onSendCommand,
  onSaveLog,
}: ConsoleViewProps): ReactElement {
  const [autoScroll, setAutoScroll] = useState(true);
  const [activeFilter, setActiveFilter] = useState<ConsoleSourceFilter>('all');
  const [command, setCommand] = useState('');
  const [commandError, setCommandError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  const outputRef = useRef<HTMLDivElement | null>(null);
  const commandInputId = useId();
  const commandErrorId = useId();

  const isHosting = hostState === 'hosting';
  const isLogEmpty = logs.length === 0;
  const visibleError = isHosting ? commandError : null;

  const filteredLogs = useMemo(
    () => (activeFilter === 'all' ? logs : logs.filter((entry) => matchesSourceFilter(entry, activeFilter))),
    [activeFilter, logs],
  );

  useEffect(() => {
    if (!autoScroll || !outputRef.current) {
      return;
    }
    outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [autoScroll, filteredLogs]);

  const handleOutputScroll = (): void => {
    const el = outputRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 24) {
      setAutoScroll(false);
    } else {
      setAutoScroll(true);
    }
  };

  const handleSaveLog = (): void => {
    if (isLogEmpty) {
      return;
    }
    const content = serializeLogsForDownload(logs);
    const filename = buildLogFilename(worldName);
    if (onSaveLog) {
      onSaveLog(content, filename);
      return;
    }
    triggerLogDownload(content, filename);
  };

  const handleCommandSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!isHosting || isSending) {
      return;
    }

    const trimmed = command.trim();
    if (trimmed.length === 0) {
      return;
    }

    setIsSending(true);
    setCommandError(null);

    try {
      const dispatch =
        onSendCommand ?? ((cmd: string) => window.worldpass.host.sendCommand({ command: cmd }));
      const result = await dispatch(trimmed);
      if (result.ok) {
        setCommand('');
      } else {
        setCommandError(result.error.message || 'Failed to send command.');
      }
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsSending(false);
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  return (
    <section className="console-view" aria-label="Live Console">
      <div className="console-monitor">
        {/* Zone 1: Raised Carved-Stone Top Bezel */}
        <header className="console-bezel">
          <div className="console-bezel-left">
            <div className="console-bezel-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" shapeRendering="crispEdges">
                <rect x="1" y="1" width="14" height="14" fill="#9c6a43" />
                <rect x="2" y="2" width="12" height="12" fill="#b77f52" />
                <rect x="4" y="4" width="8" height="8" fill="#1b1815" />
                <rect x="5" y="5" width="2" height="2" fill="#17dd62" />
                <rect x="9" y="5" width="2" height="2" fill="#4aedd9" />
                <rect x="7" y="7" width="2" height="2" fill="#fcee4b" />
                <rect x="5" y="9" width="2" height="2" fill="#ff7a73" />
                <rect x="9" y="9" width="2" height="2" fill="#17dd62" />
              </svg>
            </div>
            <h1>Live Console</h1>
            <span className="console-count-badge" aria-label="Console line count">
              {formatLineCountBadge(logs.length)}
            </span>
          </div>

          <div className="console-filter-tabs" role="group" aria-label="Filter stream by source">
            {SOURCE_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className="console-filter-tab"
                data-filter={filter.id}
                aria-pressed={activeFilter === filter.id}
                onClick={() => setActiveFilter(filter.id)}
              >
                {filter.label}
              </button>
            ))}
          </div>

          <div className="console-toolbar" role="toolbar" aria-label="Console actions">
            <button
              type="button"
              className="console-btn console-btn--toggle"
              aria-pressed={autoScroll}
              onClick={() => setAutoScroll((prev) => !prev)}
            >
              <span className="console-toggle-dot" aria-hidden="true" />
              Auto-scroll
            </button>
            <button
              type="button"
              className="console-btn"
              disabled={isLogEmpty}
              onClick={handleSaveLog}
            >
              Save Log
            </button>
            <button type="button" className="console-btn" disabled={isLogEmpty} onClick={onClear}>
              Clear
            </button>
          </div>
        </header>

        {/* Zone 2: Full-Bleed Obsidian Log Viewport */}
        <div
          ref={outputRef}
          className="console-output"
          role="log"
          aria-label="Console log output"
          aria-live="off"
          tabIndex={0}
          onScroll={handleOutputScroll}
        >
          {isLogEmpty ? (
            <div className="console-empty">
              No console output yet. Start hosting to stream live server logs.
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="console-empty">
              No console lines match the selected filter.
            </div>
          ) : (
            filteredLogs.map((entry) => (
              <div key={entry.id} className={getLogLineClassName(entry)}>
                <span className="console-line__time">[{formatLogTimestamp(entry.timestamp)}]</span>
                <span className="console-line__tag">
                  [{entry.source}/{entry.stream}]
                </span>
                <span className="console-line__text">{entry.line}</span>
              </div>
            ))
          )}
        </div>

        {/* Zone 3: Recessed Bottom Command Shelf */}
        <div className="console-command-area">
          <form className="console-form" onSubmit={handleCommandSubmit}>
            <span className="console-cmd-prefix" aria-hidden="true">
              /
            </span>
            <label htmlFor={commandInputId} className="visually-hidden">
              Server command
            </label>
            <input
              id={commandInputId}
              name="command"
              type="text"
              className="console-input"
              value={command}
              onChange={(event) => {
                setCommand(event.target.value);
                if (commandError !== null) {
                  setCommandError(null);
                }
              }}
              onKeyDown={handleInputKeyDown}
              disabled={!isHosting}
              placeholder={getCommandPlaceholder(hostState)}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="send"
              aria-invalid={visibleError !== null ? 'true' : undefined}
              aria-describedby={visibleError !== null ? commandErrorId : undefined}
            />
            <button
              type="submit"
              className="console-btn console-btn--primary"
              disabled={!isHosting || isSending}
            >
              Send
            </button>
          </form>

          {visibleError !== null ? (
            <p id={commandErrorId} className="console-error" role="alert">
              {visibleError}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
