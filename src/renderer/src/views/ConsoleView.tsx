/// <reference types="vite/client" />
import {
  useEffect,
  useId,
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

export function ConsoleView({
  logs,
  hostState,
  worldName,
  onClear,
  onSendCommand,
  onSaveLog,
}: ConsoleViewProps): ReactElement {
  const [autoScroll, setAutoScroll] = useState(true);
  const [command, setCommand] = useState('');
  const [commandError, setCommandError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  const outputRef = useRef<HTMLDivElement | null>(null);
  const commandInputId = useId();
  const commandErrorId = useId();

  const isHosting = hostState === 'hosting';
  const isLogEmpty = logs.length === 0;
  const visibleError = isHosting ? commandError : null;

  useEffect(() => {
    if (!autoScroll || !outputRef.current) {
      return;
    }
    outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [autoScroll, logs]);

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
      <header className="console-header">
        <div className="console-heading-group">
          <div className="console-title-row">
            <h1>Live Console</h1>
            <span className="console-count-badge" aria-label="Console line count">
              {formatLineCountBadge(logs.length)}
            </span>
          </div>
          <p className="console-subtitle">
            Live output stream from Minecraft, playit.gg, and WorldPass with stdin command input.
          </p>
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
        ) : (
          logs.map((entry) => (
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

      <div className="console-command-area">
        <form className="console-form" onSubmit={handleCommandSubmit}>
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
    </section>
  );
}
