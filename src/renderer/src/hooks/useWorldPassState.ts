import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type {
  IpcHostControllerSnapshot,
  IpcHostLogEntry,
  IpcHostWarning,
  LocalConfig,
} from '../../../shared';
import { EMPTY_HOST_SNAPSHOT } from '../types';

export const MAX_LOG_LINES = 1000;

export interface WorldPassStateResult {
  readonly snapshot: IpcHostControllerSnapshot;
  readonly config: LocalConfig | null;
  readonly logs: readonly IpcHostLogEntry[];
  readonly lastWarning: IpcHostWarning | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly lastSnapshotAtMs: number;
  readonly clearLogs: () => void;
  readonly dismissWarning: () => void;
  readonly refreshConfig: () => Promise<LocalConfig | null>;
  readonly setConfig: Dispatch<SetStateAction<LocalConfig | null>>;
}

function appendBoundedLog(
  prev: readonly IpcHostLogEntry[],
  entry: IpcHostLogEntry,
): IpcHostLogEntry[] {
  if (prev.length >= MAX_LOG_LINES) {
    const overflow = prev.length - MAX_LOG_LINES + 1;
    return [...prev.slice(overflow), entry];
  }
  return [...prev, entry];
}

export function useWorldPassState(): WorldPassStateResult {
  const [snapshot, setSnapshot] = useState<IpcHostControllerSnapshot>(EMPTY_HOST_SNAPSHOT);
  const [config, setConfig] = useState<LocalConfig | null>(null);
  const [logs, setLogs] = useState<IpcHostLogEntry[]>([]);
  const [lastWarning, setLastWarning] = useState<IpcHostWarning | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSnapshotAtMs, setLastSnapshotAtMs] = useState<number>(() => Date.now());

  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let receivedLiveSnapshot = false;

    const unsubscribeState = window.worldpass.state.onStateChange((nextSnapshot) => {
      if (!active) {
        return;
      }
      receivedLiveSnapshot = true;
      setSnapshot(nextSnapshot);
      setLastSnapshotAtMs(Date.now());
    });

    const unsubscribeLog = window.worldpass.state.onLog((entry) => {
      if (!active) {
        return;
      }
      setLogs((prev) => appendBoundedLog(prev, entry));
    });

    const unsubscribeWarning = window.worldpass.state.onWarning((warning) => {
      if (!active) {
        return;
      }
      setLastWarning(warning);
    });

    async function loadInitialState(): Promise<void> {
      try {
        const [stateResult, configResult] = await Promise.all([
          window.worldpass.state.get(),
          window.worldpass.config.getConfig(),
        ]);

        if (!active) {
          return;
        }

        const errors: string[] = [];

        if (stateResult.ok) {
          if (!receivedLiveSnapshot) {
            setSnapshot(stateResult.data);
            setLastSnapshotAtMs(Date.now());
          }
        } else {
          errors.push(stateResult.error.message);
        }

        if (configResult.ok) {
          setConfig(configResult.data);
        } else {
          errors.push(configResult.error.message);
        }

        setError(errors.length > 0 ? errors.join('; ') : null);
      } catch (err: unknown) {
        if (!active) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadInitialState();

    return () => {
      active = false;
      mountedRef.current = false;
      unsubscribeState();
      unsubscribeLog();
      unsubscribeWarning();
    };
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const dismissWarning = useCallback(() => {
    setLastWarning(null);
  }, []);

  const refreshConfig = useCallback(async (): Promise<LocalConfig | null> => {
    try {
      const result = await window.worldpass.config.getConfig();
      if (!mountedRef.current) {
        return null;
      }
      if (!result.ok) {
        setError(result.error.message);
        return null;
      }
      setConfig(result.data);
      setError(null);
      return result.data;
    } catch (err: unknown) {
      if (!mountedRef.current) {
        return null;
      }
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, []);

  return {
    snapshot,
    config,
    logs,
    lastWarning,
    loading,
    error,
    lastSnapshotAtMs,
    clearLogs,
    dismissWarning,
    refreshConfig,
    setConfig,
  };
}
