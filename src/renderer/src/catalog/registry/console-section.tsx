/// <reference types="vite/client" />
import {
  useId,
  useMemo,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type { IpcHostLogEntry, IpcHostState, IpcResult } from '../../../../shared';
import { formatLogTimestamp, type ConsoleLogEntry } from '../../utils/log-buffer';
import { ConsoleView, type ConsoleSourceFilter } from '../../views/ConsoleView';
import '../../views/ConsoleView.css';
import type { CatalogGroup } from '../catalog-types';
import { CATALOG_LOGS } from '../mock-bridge';

const SECTION_SOURCE_FILTERS: readonly {
  readonly id: ConsoleSourceFilter;
  readonly label: string;
}[] = [
  { id: 'all', label: 'ALL' },
  { id: 'minecraft', label: 'MC' },
  { id: 'playit', label: 'PLAYIT' },
  { id: 'system', label: 'SYS' },
  { id: 'stderr', label: 'ERR' },
];

function getLogLineClassName(entry: IpcHostLogEntry): string {
  const classes = ['console-line', `console-line--${entry.source}`];
  if (entry.stream === 'stderr') {
    classes.push('console-line--stderr');
  }
  return classes.join(' ');
}

interface ConsoleFullPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function ConsoleFullPreview({ presetId, notify }: ConsoleFullPreviewProps): ReactElement {
  const initialLogs: readonly ConsoleLogEntry[] =
    presetId === 'idle_empty' ? [] : [...CATALOG_LOGS];
  const [logs, setLogs] = useState<readonly ConsoleLogEntry[]>(initialLogs);

  const hostState: IpcHostState = presetId === 'idle_empty' ? 'idle' : 'hosting';

  const handleClear = (): void => {
    setLogs([]);
    notify('Cleared console logs.');
  };

  const handleSaveLog = (content: string, filename: string): void => {
    const lineCount = content.length === 0 ? 0 : content.split('\n').length;
    notify(`Saved ${filename} (${lineCount} lines).`);
  };

  const handleSendCommand = async (command: string): Promise<IpcResult<void>> => {
    if (presetId === 'command_error') {
      const message = 'Server stdin is not writable.';
      notify(`Command failed: ${message}`);
      return {
        ok: false,
        error: {
          code: 'COMMAND_FAILED',
          message,
        },
      };
    }

    const nextId = (logs.at(-1)?.id ?? 0) + 1;
    const entry: ConsoleLogEntry = {
      id: nextId,
      source: 'system',
      stream: 'info',
      line: `> ${command}`,
      timestamp: new Date().toISOString(),
    };
    setLogs((prev) => [...prev, entry]);
    notify(`Sent command: ${command}`);
    return { ok: true, data: undefined };
  };

  return (
    <ConsoleView
      logs={logs}
      hostState={hostState}
      worldName="SMP Season 4"
      onClear={handleClear}
      onSendCommand={handleSendCommand}
      onSaveLog={handleSaveLog}
    />
  );
}

interface ConsoleStreamCommandPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function ConsoleStreamCommandPreview({
  presetId,
  notify,
}: ConsoleStreamCommandPreviewProps): ReactElement {
  const isIdle = presetId === 'idle_empty';
  const [logs, setLogs] = useState<readonly ConsoleLogEntry[]>(() =>
    isIdle ? [] : [...CATALOG_LOGS],
  );
  const [autoScroll, setAutoScroll] = useState(true);
  const [activeFilter, setActiveFilter] = useState<ConsoleSourceFilter>('all');
  const [command, setCommand] = useState('');
  const [commandError, setCommandError] = useState<string | null>(
    presetId === 'command_error' ? 'Server stdin is not writable.' : null,
  );

  const inputId = useId();
  const errorId = useId();

  const isLogEmpty = logs.length === 0;
  const visibleError = isIdle ? null : commandError;
  const filteredLogs = useMemo(
    () =>
      activeFilter === 'all'
        ? logs
        : logs.filter((entry) =>
            activeFilter === 'stderr' ? entry.stream === 'stderr' : entry.source === activeFilter,
          ),
    [activeFilter, logs],
  );

  const handleToggleAutoScroll = (): void => {
    setAutoScroll((prev) => {
      const next = !prev;
      notify(`Auto-scroll ${next ? 'enabled' : 'paused'}.`);
      return next;
    });
  };

  const handleClear = (): void => {
    setLogs([]);
    notify('Cleared console log output.');
  };

  const handleSaveLog = (): void => {
    if (isLogEmpty) {
      return;
    }
    notify(`Saved worldpass-smp-season-4.log (${logs.length} lines).`);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isIdle) {
      return;
    }
    const trimmed = command.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (presetId === 'command_error') {
      const message = 'Server stdin is not writable.';
      setCommandError(message);
      notify(`Command failed: ${message}`);
      return;
    }

    const nextId = (logs.at(-1)?.id ?? 0) + 1;
    const entry: ConsoleLogEntry = {
      id: nextId,
      source: 'system',
      stream: 'info',
      line: `> ${trimmed}`,
      timestamp: new Date().toISOString(),
    };
    setLogs((prev) => [...prev, entry]);
    setCommand('');
    setCommandError(null);
    notify(`Dispatched command: ${trimmed}`);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  return (
    <div className="console-view">
      <div className="console-monitor">
        <div className="console-bezel">
          <div className="console-filter-tabs" role="group" aria-label="Filter stream by source">
            {SECTION_SOURCE_FILTERS.map((filter) => (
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
              onClick={handleToggleAutoScroll}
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
            <button
              type="button"
              className="console-btn"
              disabled={isLogEmpty}
              onClick={handleClear}
            >
              Clear
            </button>
          </div>
        </div>

        <div
          className="console-output"
          role="log"
          aria-label="Console log output"
          aria-live="off"
          tabIndex={0}
        >
          {isLogEmpty ? (
            <div className="console-empty">
              No console output yet. Start hosting to stream live server logs.
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="console-empty">No console lines match the selected filter.</div>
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

        <div className="console-command-area">
          <form className="console-form" onSubmit={handleSubmit}>
            <span className="console-cmd-prefix" aria-hidden="true">
              /
            </span>
            <label htmlFor={inputId} className="visually-hidden">
              Server command
            </label>
            <input
              id={inputId}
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
              disabled={isIdle}
              placeholder={
                isIdle
                  ? 'Server must be hosting to send commands'
                  : 'Enter server command (e.g. list, save-all, say hello)...'
              }
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="send"
              aria-invalid={visibleError !== null ? 'true' : undefined}
              aria-describedby={visibleError !== null ? errorId : undefined}
            />
            <button type="submit" className="console-btn console-btn--primary" disabled={isIdle}>
              Send
            </button>
          </form>

          {visibleError !== null ? (
            <p id={errorId} className="console-error" role="alert">
              {visibleError}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export const consoleCatalogGroup: CatalogGroup = {
  id: 'console',
  title: 'Page: Live Console',
  description:
    'Full Live Console view and combined action toolbar, log output stream, and stdin command bar section.',
  items: [
    {
      id: 'console-full',
      title: 'Full Live Console Page',
      kind: 'page',
      description:
        'Complete live console page with interactive log clearing, command submission, save feedback, and inline error state.',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'hosting_live',
      presets: [
        {
          id: 'hosting_live',
          label: 'Hosting (Live)',
          description: 'Active hosting stream with populated logs and interactive stdin commands.',
        },
        {
          id: 'idle_empty',
          label: 'Idle (Empty)',
          description: 'Idle state with empty log buffer and disabled stdin command bar.',
        },
        {
          id: 'command_error',
          label: 'Command Error',
          description: 'Hosting state where command submission returns an IPC failure alert.',
        },
      ],
      render: (ctx) => (
        <ConsoleFullPreview key={ctx.presetId} presetId={ctx.presetId} notify={ctx.notify} />
      ),
    },
    {
      id: 'console-stream-command',
      title: 'Log Output & Command Bar',
      kind: 'section',
      description:
        'Combined action toolbar, scrollable monospace log output stream, and stdin command input with inline role="alert" error handling.',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'hosting_populated',
      presets: [
        {
          id: 'hosting_populated',
          label: 'Hosting (Populated)',
          description:
            'Active toolbar, populated minecraft/playit/system/stderr stream, and interactive stdin bar.',
        },
        {
          id: 'idle_empty',
          label: 'Idle (Empty)',
          description: 'Disabled toolbar actions, empty log placeholder, and disabled stdin bar.',
        },
        {
          id: 'command_error',
          label: 'Command Error',
          description: 'Populated stream with aria-invalid="true" input and inline error alert.',
        },
      ],
      render: (ctx) => (
        <ConsoleStreamCommandPreview
          key={ctx.presetId}
          presetId={ctx.presetId}
          notify={ctx.notify}
        />
      ),
    },
  ],
};
