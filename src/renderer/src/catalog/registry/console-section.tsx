/// <reference types="vite/client" />
import { useId, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react';
import type { IpcHostLogEntry, IpcHostState, IpcResult } from '../../../../shared';
import {
  MAX_CONSOLE_LOG_LINES,
  formatLogTimestamp,
  type ConsoleLogEntry,
} from '../../utils/log-buffer';
import { ConsoleView } from '../../views/ConsoleView';
import '../../views/ConsoleView.css';
import type { CatalogGroup } from '../catalog-types';
import { CATALOG_LOGS } from '../mock-bridge';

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

interface ConsoleToolbarPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function ConsoleToolbarPreview({ presetId, notify }: ConsoleToolbarPreviewProps): ReactElement {
  const [autoScroll, setAutoScroll] = useState(true);
  const isLogEmpty = presetId === 'empty';

  const handleToggleAutoScroll = (): void => {
    setAutoScroll((prev) => {
      const next = !prev;
      notify(`Auto-scroll ${next ? 'enabled' : 'paused'}.`);
      return next;
    });
  };

  return (
    <div className="console-view">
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
          onClick={() => notify('Saved worldpass-smp-season-4.log.')}
        >
          Save Log
        </button>
        <button
          type="button"
          className="console-btn"
          disabled={isLogEmpty}
          onClick={() => notify('Cleared console log output.')}
        >
          Clear
        </button>
      </div>
    </div>
  );
}

interface ConsoleCommandBarPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function ConsoleCommandBarPreview({
  presetId,
  notify,
}: ConsoleCommandBarPreviewProps): ReactElement {
  const isDisabled = presetId === 'disabled';
  const [command, setCommand] = useState('');
  const [commandError, setCommandError] = useState<string | null>(
    presetId === 'with_error' ? 'Server stdin is not writable.' : null,
  );
  const inputId = useId();
  const errorId = useId();

  const visibleError = isDisabled ? null : commandError;

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isDisabled) {
      return;
    }
    const trimmed = command.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (presetId === 'with_error') {
      const message = 'Server stdin is not writable.';
      setCommandError(message);
      notify(`Command failed: ${message}`);
      return;
    }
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
      <div className="console-command-area">
        <form className="console-form" onSubmit={handleSubmit}>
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
            disabled={isDisabled}
            placeholder={
              isDisabled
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
          <button type="submit" className="console-btn console-btn--primary" disabled={isDisabled}>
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
  );
}

export const consoleCatalogGroup: CatalogGroup = {
  id: 'console',
  title: 'Page: Live Console',
  description:
    'Live Console view and isolated header, action toolbar, log stream, and stdin command input sections.',
  items: [
    {
      id: 'console-full',
      title: 'ConsoleView (Full Page)',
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
      id: 'console-header',
      title: 'Console Header & Line Count Badge',
      kind: 'section',
      description:
        'Page title row with subtitle and monospace line count capacity badge (.console-count-badge).',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'populated',
      presets: [
        {
          id: 'populated',
          label: 'Populated Count',
          description: 'Displays count badge for populated stream.',
        },
        {
          id: 'empty',
          label: 'Zero Count',
          description: 'Displays 0 / 1,000 lines count badge.',
        },
      ],
      render: (ctx) => {
        const lineCount = ctx.presetId === 'empty' ? 0 : CATALOG_LOGS.length;
        return (
          <div className="console-view">
            <header className="console-header">
              <div className="console-heading-group">
                <div className="console-title-row">
                  <h1>Live Console</h1>
                  <span className="console-count-badge" aria-label="Console line count">
                    {formatLineCountBadge(lineCount)}
                  </span>
                </div>
                <p className="console-subtitle">
                  Live output stream from Minecraft, playit.gg, and WorldPass with stdin command
                  input.
                </p>
              </div>
            </header>
          </div>
        );
      },
    },
    {
      id: 'console-toolbar',
      title: 'Console Action Toolbar',
      kind: 'section',
      description:
        'Toolbar containing interactive Auto-scroll toggle (aria-pressed), Save Log, and Clear actions.',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'active',
      presets: [
        {
          id: 'active',
          label: 'Logs Present',
          description: 'Save Log and Clear actions enabled.',
        },
        {
          id: 'empty',
          label: 'Empty Logs',
          description: 'Save Log and Clear actions disabled when buffer is empty.',
        },
      ],
      render: (ctx) => (
        <ConsoleToolbarPreview key={ctx.presetId} presetId={ctx.presetId} notify={ctx.notify} />
      ),
    },
    {
      id: 'console-log-stream',
      title: 'Log Output Stream',
      kind: 'section',
      description:
        'Scrollable dark monospace log terminal showing system, playit, minecraft, and stderr styling.',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'populated',
      presets: [
        {
          id: 'populated',
          label: 'Populated Stream',
          description: 'Includes minecraft, playit, system, and stderr warning lines.',
        },
        {
          id: 'empty',
          label: 'Empty Stream',
          description: 'Renders the .console-empty placeholder message.',
        },
      ],
      render: (ctx) => {
        const logs = ctx.presetId === 'empty' ? [] : CATALOG_LOGS;
        return (
          <div className="console-view">
            <div
              className="console-output"
              role="log"
              aria-label="Console log output"
              aria-live="off"
              tabIndex={0}
            >
              {logs.length === 0 ? (
                <div className="console-empty">
                  No console output yet. Start hosting to stream live server logs.
                </div>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className={getLogLineClassName(entry)}>
                    <span className="console-line__time">
                      [{formatLogTimestamp(entry.timestamp)}]
                    </span>
                    <span className="console-line__tag">
                      [{entry.source}/{entry.stream}]
                    </span>
                    <span className="console-line__text">{entry.line}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        );
      },
    },
    {
      id: 'console-command-bar',
      title: 'Stdin Command Input & Error Alert',
      kind: 'section',
      description:
        'Server command input form with accessible label, disabled idle state, and inline role="alert" error banner.',
      sourceFile: 'src/renderer/src/views/ConsoleView.tsx',
      defaultPresetId: 'enabled',
      presets: [
        {
          id: 'enabled',
          label: 'Enabled (Hosting)',
          description: 'Interactive stdin form ready for server commands.',
        },
        {
          id: 'disabled',
          label: 'Disabled (Idle)',
          description: 'Input and Send button disabled while server is not hosting.',
        },
        {
          id: 'with_error',
          label: 'With Error Alert',
          description: 'Displays aria-invalid="true" input and inline .console-error alert.',
        },
      ],
      render: (ctx) => (
        <ConsoleCommandBarPreview key={ctx.presetId} presetId={ctx.presetId} notify={ctx.notify} />
      ),
    },
  ],
};
