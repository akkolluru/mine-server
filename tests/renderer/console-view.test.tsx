// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcHostLogEntry, IpcHostState } from '../../src/shared';
import {
  MAX_CONSOLE_LOG_LINES,
  appendLogEntries,
  appendLogEntry,
  formatLogEntryLine,
  serializeLogsForDownload,
  type ConsoleLogEntry,
} from '../../src/renderer/src/utils/log-buffer';
import { ConsoleView } from '../../src/renderer/src/views/ConsoleView';
import { createMockWorldPass } from './mock-worldpass';

function makeLogEntry(index: number, overrides?: Partial<IpcHostLogEntry>): ConsoleLogEntry {
  return {
    id: index,
    source: 'minecraft',
    stream: 'stdout',
    line: `Line ${index}`,
    timestamp: '2026-12-23T10:15:30.000Z',
    ...overrides,
  };
}

describe('log-buffer utilities', () => {
  it('caps the ring buffer strictly at 1,000 lines and drops oldest entries', () => {
    expect(MAX_CONSOLE_LOG_LINES).toBe(1000);

    let buffer: IpcHostLogEntry[] = [];
    for (let i = 0; i < 1050; i += 1) {
      buffer = appendLogEntry(buffer, makeLogEntry(i));
    }

    expect(buffer).toHaveLength(1000);
    expect(buffer[0]?.line).toBe('Line 50');
    expect(buffer[999]?.line).toBe('Line 1049');
  });

  it('caps batch appends without mutating the input array', () => {
    const initial = Array.from({ length: 600 }, (_, i) => makeLogEntry(i));
    const snapshot = [...initial];
    const incoming = Array.from({ length: 500 }, (_, i) => makeLogEntry(600 + i));

    const result = appendLogEntries(initial, incoming);

    expect(initial).toEqual(snapshot);
    expect(result).toHaveLength(1000);
    expect(result[0]?.line).toBe('Line 100');
    expect(result[999]?.line).toBe('Line 1099');
  });

  it('formats log lines as [HH:MM:SS] [source/stream] line and handles invalid timestamps', () => {
    const valid = makeLogEntry(1, {
      source: 'playit',
      stream: 'info',
      line: 'Tunnel connected',
      timestamp: '2026-12-23T10:15:30.000Z',
    });
    const formattedValid = formatLogEntryLine(valid);
    expect(formattedValid).toMatch(/^\[\d{2}:\d{2}:\d{2}\] \[playit\/info\] Tunnel connected$/);

    const invalid = makeLogEntry(2, {
      source: 'system',
      stream: 'stderr',
      line: 'Bad date entry',
      timestamp: 'not-a-valid-date',
    });
    expect(formatLogEntryLine(invalid)).toBe('[not-a-valid-date] [system/stderr] Bad date entry');

    const serialized = serializeLogsForDownload([valid, invalid]);
    expect(serialized).toBe(`${formattedValid}\n[not-a-valid-date] [system/stderr] Bad date entry`);
  });
});

describe('ConsoleView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders log entries with source/stream classes and line count badge', () => {
    const logs: ConsoleLogEntry[] = [
      makeLogEntry(1, { source: 'minecraft', stream: 'stdout', line: 'Done (2.1s)!' }),
      makeLogEntry(2, { source: 'playit', stream: 'info', line: 'Tunnel ready' }),
      makeLogEntry(3, { source: 'system', stream: 'stderr', line: 'Fatal warning' }),
    ];

    render(<ConsoleView logs={logs} hostState="hosting" onClear={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Live Console' })).toBeInTheDocument();
    expect(screen.getByLabelText('Console line count')).toHaveTextContent('3 / 1,000 lines');

    const viewport = screen.getByRole('log', { name: 'Console log output' });
    expect(viewport).toHaveAttribute('tabindex', '0');

    const mcLine = screen.getByText('Done (2.1s)!').closest('.console-line');
    const playitLine = screen.getByText('Tunnel ready').closest('.console-line');
    const stderrLine = screen.getByText('Fatal warning').closest('.console-line');

    expect(mcLine).toHaveClass('console-line--minecraft');
    expect(playitLine).toHaveClass('console-line--playit');
    expect(stderrLine).toHaveClass('console-line--system', 'console-line--stderr');
  });

  it('calls onClear when Clear is clicked and disables Clear/Save when empty', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();

    const { rerender } = render(<ConsoleView logs={[]} hostState="idle" onClear={onClear} />);
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Log' })).toBeDisabled();

    rerender(<ConsoleView logs={[makeLogEntry(1)]} hostState="hosting" onClear={onClear} />);

    const clearButton = screen.getByRole('button', { name: 'Clear' });
    expect(clearButton).toBeEnabled();
    await user.click(clearButton);

    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('exports formatted .log content via onSaveLog and default Blob download', async () => {
    const user = userEvent.setup();
    const logs = [
      makeLogEntry(1, { source: 'system', stream: 'info', line: 'Booting', timestamp: 'bad-ts' }),
      makeLogEntry(2, {
        source: 'minecraft',
        stream: 'stdout',
        line: 'World loaded',
        timestamp: 'invalid-timestamp',
      }),
    ];
    const onSaveLog = vi.fn();

    const { rerender } = render(
      <ConsoleView
        logs={logs}
        hostState="hosting"
        worldName="Survival SMP"
        onClear={vi.fn()}
        onSaveLog={onSaveLog}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Save Log' }));
    expect(onSaveLog).toHaveBeenCalledWith(
      '[bad-ts] [system/info] Booting\n[invalid-timestamp] [minecraft/stdout] World loaded',
      'worldpass-survival-smp.log',
    );

    // Verify default Blob + anchor download + URL revocation path
    const createObjectURL = vi.fn().mockReturnValue('blob:worldpass-test');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      writable: true,
      configurable: true,
    });

    let downloadedName = '';
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedName = this.download;
    });

    rerender(<ConsoleView logs={logs} hostState="hosting" onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Save Log' }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(downloadedName).toBe('worldpass-console.log');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await waitFor(
      () => {
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:worldpass-test');
      },
      { timeout: 2000 },
    );
  });

  it('preserves DOM element identity via stable monotonic entry.id keys when older entries drop', () => {
    const entry1 = makeLogEntry(101, { line: 'First line' });
    const entry2 = makeLogEntry(102, { line: 'Second line' });
    const entry3 = makeLogEntry(103, { line: 'Third line' });

    const { rerender } = render(
      <ConsoleView logs={[entry1, entry2]} hostState="hosting" onClear={vi.fn()} />,
    );

    const secondLineElBefore = screen.getByText('Second line').closest('.console-line');
    expect(secondLineElBefore).not.toBeNull();

    // Drop entry1 and append entry3 (simulating ring buffer rollover)
    rerender(<ConsoleView logs={[entry2, entry3]} hostState="hosting" onClear={vi.fn()} />);

    const secondLineElAfter = screen.getByText('Second line').closest('.console-line');
    expect(secondLineElAfter).toBe(secondLineElBefore);
  });

  it('toggles Auto-scroll on and off and scrolls output to bottom when enabled', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ConsoleView logs={[makeLogEntry(1)]} hostState="hosting" onClear={vi.fn()} />,
    );

    const viewport = screen.getByRole('log', { name: 'Console log output' });
    Object.defineProperty(viewport, 'scrollHeight', {
      value: 420,
      configurable: true,
    });
    viewport.scrollTop = 10;

    const autoScrollBtn = screen.getByRole('button', { name: 'Auto-scroll' });
    expect(autoScrollBtn).toHaveAttribute('aria-pressed', 'true');

    rerender(
      <ConsoleView
        logs={[makeLogEntry(1), makeLogEntry(2)]}
        hostState="hosting"
        onClear={vi.fn()}
      />,
    );
    expect(viewport.scrollTop).toBe(420);

    await user.click(autoScrollBtn);
    expect(autoScrollBtn).toHaveAttribute('aria-pressed', 'false');

    viewport.scrollTop = 25;
    Object.defineProperty(viewport, 'scrollHeight', {
      value: 900,
      configurable: true,
    });

    rerender(
      <ConsoleView
        logs={[makeLogEntry(1), makeLogEntry(2), makeLogEntry(3)]}
        hostState="hosting"
        onClear={vi.fn()}
      />,
    );
    expect(viewport.scrollTop).toBe(25);
  });

  it('disables command input in every non-hosting state and enables it only while hosting', () => {
    const nonHostingStates: readonly IpcHostState[] = [
      'idle',
      'checking',
      'conflict',
      'downloading',
      'starting',
      'stopping',
      'uploading',
      'upload_failed',
      'fenced',
      'error',
    ];

    const { rerender } = render(<ConsoleView logs={[]} hostState="idle" onClear={vi.fn()} />);

    for (const state of nonHostingStates) {
      rerender(<ConsoleView logs={[]} hostState={state} onClear={vi.fn()} />);
      const input = screen.getByLabelText('Server command');
      const sendButton = screen.getByRole('button', { name: 'Send' });
      expect(input).toBeDisabled();
      expect(sendButton).toBeDisabled();
      expect(input).toHaveAttribute('placeholder', 'Server must be hosting to send commands');
    }

    rerender(<ConsoleView logs={[]} hostState="hosting" onClear={vi.fn()} />);
    expect(screen.getByLabelText('Server command')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('submits commands via Enter to window.worldpass.host.sendCommand, clears on success, and shows IPC errors', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();

    render(<ConsoleView logs={[]} hostState="hosting" onClear={vi.fn()} />);

    const input = screen.getByLabelText('Server command');

    // Whitespace-only input is ignored
    await user.type(input, '   {Enter}');
    expect(mocks.hostSendCommand).not.toHaveBeenCalled();

    // Valid command trims whitespace, dispatches IPC, and clears input
    await user.type(input, '  list  {Enter}');
    await waitFor(() => {
      expect(mocks.hostSendCommand).toHaveBeenCalledWith({ command: 'list' });
    });
    expect(input).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // IPC error keeps input text and renders an accessible inline error
    mocks.hostSendCommand.mockResolvedValueOnce({
      ok: false,
      error: { code: 'HOST_NOT_RUNNING', message: 'Server stdin is unavailable' },
    });

    await user.type(input, 'save-all{Enter}');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Server stdin is unavailable');
    expect(input).toHaveValue('save-all');
    expect(input).toHaveAttribute('aria-invalid', 'true');

    // Editing input clears the stale error
    await user.type(input, '!');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('pauses auto-scroll when scrolled up away from bottom and resumes when scrolled back to bottom', () => {
    render(
      <ConsoleView
        logs={[makeLogEntry(1), makeLogEntry(2), makeLogEntry(3)]}
        hostState="hosting"
        onClear={vi.fn()}
      />,
    );

    const viewport = screen.getByRole('log', { name: 'Console log output' });
    const autoScrollBtn = screen.getByRole('button', { name: 'Auto-scroll' });
    expect(autoScrollBtn).toHaveAttribute('aria-pressed', 'true');

    Object.defineProperty(viewport, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 300, configurable: true });

    // Scroll up away from bottom: 1000 - 400 - 300 = 300 (> 24)
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);
    expect(autoScrollBtn).toHaveAttribute('aria-pressed', 'false');

    // Scroll back near bottom: 1000 - 680 - 300 = 20 (<= 24)
    viewport.scrollTop = 680;
    fireEvent.scroll(viewport);
    expect(autoScrollBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters log entries by source and stderr without mutating buffer count', async () => {
    const user = userEvent.setup();
    const logs: ConsoleLogEntry[] = [
      makeLogEntry(1, { source: 'minecraft', stream: 'stdout', line: 'MC stdout line' }),
      makeLogEntry(2, { source: 'playit', stream: 'info', line: 'Playit info line' }),
      makeLogEntry(3, { source: 'system', stream: 'info', line: 'System info line' }),
      makeLogEntry(4, { source: 'minecraft', stream: 'stderr', line: 'MC stderr warning' }),
    ];

    render(<ConsoleView logs={logs} hostState="hosting" onClear={vi.fn()} />);

    const allBtn = screen.getByRole('button', { name: 'ALL' });
    const mcBtn = screen.getByRole('button', { name: 'MC' });
    const playitBtn = screen.getByRole('button', { name: 'PLAYIT' });
    const sysBtn = screen.getByRole('button', { name: 'SYS' });
    const errBtn = screen.getByRole('button', { name: 'ERR' });

    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('MC stdout line')).toBeInTheDocument();
    expect(screen.getByText('Playit info line')).toBeInTheDocument();
    expect(screen.getByText('System info line')).toBeInTheDocument();
    expect(screen.getByText('MC stderr warning')).toBeInTheDocument();

    // Filter to MC
    await user.click(mcBtn);
    expect(mcBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('MC stdout line')).toBeInTheDocument();
    expect(screen.getByText('MC stderr warning')).toBeInTheDocument();
    expect(screen.queryByText('Playit info line')).not.toBeInTheDocument();
    expect(screen.queryByText('System info line')).not.toBeInTheDocument();
    // Total buffer count remains unchanged
    expect(screen.getByLabelText('Console line count')).toHaveTextContent('4 / 1,000 lines');

    // Filter to PLAYIT
    await user.click(playitBtn);
    expect(playitBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Playit info line')).toBeInTheDocument();
    expect(screen.queryByText('MC stdout line')).not.toBeInTheDocument();

    // Filter to SYS
    await user.click(sysBtn);
    expect(sysBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('System info line')).toBeInTheDocument();
    expect(screen.queryByText('Playit info line')).not.toBeInTheDocument();

    // Filter to ERR (stderr only)
    await user.click(errBtn);
    expect(errBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('MC stderr warning')).toBeInTheDocument();
    expect(screen.queryByText('MC stdout line')).not.toBeInTheDocument();
    expect(screen.queryByText('System info line')).not.toBeInTheDocument();

    // Back to ALL restores full stream
    await user.click(allBtn);
    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('MC stdout line')).toBeInTheDocument();
    expect(screen.getByText('Playit info line')).toBeInTheDocument();
    expect(screen.getByText('System info line')).toBeInTheDocument();
    expect(screen.getByText('MC stderr warning')).toBeInTheDocument();
  });

  it('shows filtered empty state when buffer is non-empty but no lines match the selected filter', async () => {
    const user = userEvent.setup();
    const logs: ConsoleLogEntry[] = [
      makeLogEntry(1, { source: 'minecraft', stream: 'stdout', line: 'Only minecraft stdout' }),
    ];

    render(<ConsoleView logs={logs} hostState="hosting" onClear={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'ERR' }));

    expect(screen.queryByText('Only minecraft stdout')).not.toBeInTheDocument();
    expect(screen.getByText('No console lines match the selected filter.')).toBeInTheDocument();
    expect(screen.getByLabelText('Console line count')).toHaveTextContent('1 / 1,000 lines');
    // Save Log and Clear remain enabled because underlying buffer is non-empty
    expect(screen.getByRole('button', { name: 'Save Log' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();
  });
});
