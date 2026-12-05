export interface RealtimeStatusMonitorOptions {
  graceMs?: number;
  pollIntervalMs?: number;
  refresh: () => Promise<boolean>;
  onPersistentError: (message: string) => void;
  onRecovered?: () => void;
  formatFallbackError?: (status: string, err?: unknown) => string;
}

export function isTransientSocketCloseError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('socket closed: 1001') ||
    lower.includes('socket closed: 1000') ||
    lower.includes('socket closed: 1006') ||
    lower.includes('going away') ||
    lower.includes('connection closed')
  );
}

export function formatRealtimeChannelError(status: string, err?: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const parts = [rec.message, rec.code, rec.details, rec.hint].filter(
      (value): value is string => typeof value === 'string' && Boolean(value.trim())
    );
    if (parts.length > 0) {
      return parts.join(' · ');
    }
  }
  return status === 'TIMED_OUT'
    ? 'Realtime subscription timed out.'
    : 'Realtime subscription disconnected.';
}

export function createRealtimeStatusMonitor(options: RealtimeStatusMonitorOptions) {
  const graceMs = options.graceMs ?? 12_000;
  const pollIntervalMs = options.pollIntervalMs ?? 20_000;

  let disposed = false;
  let hasSubscribedOnce = false;
  let errorTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const clearTimers = () => {
    if (errorTimer !== null) {
      clearTimeout(errorTimer);
      errorTimer = null;
    }
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const startFallbackPolling = () => {
    if (disposed || pollTimer !== null) return;
    pollTimer = setInterval(() => {
      if (disposed) {
        clearTimers();
        return;
      }
      void options.refresh();
    }, pollIntervalMs);
  };

  const handleStatus = (status: string, err?: unknown) => {
    if (disposed) return;

    if (status === 'SUBSCRIBED') {
      const wasReconnecting = hasSubscribedOnce || errorTimer !== null || pollTimer !== null;
      hasSubscribedOnce = true;
      clearTimers();
      options.onRecovered?.();
      if (wasReconnecting) {
        void options.refresh();
      }
      return;
    }

    if (status === 'CLOSED') {
      return;
    }

    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      if (errorTimer !== null) {
        return;
      }

      const fallbackMessage = options.formatFallbackError
        ? options.formatFallbackError(status, err)
        : formatRealtimeChannelError(status, err);

      errorTimer = setTimeout(() => {
        errorTimer = null;
        if (disposed) return;

        void options.refresh().then((restHealthy) => {
          if (disposed) return;
          if (restHealthy) {
            options.onRecovered?.();
            startFallbackPolling();
          } else {
            options.onPersistentError(fallbackMessage);
          }
        });
      }, graceMs);
    }
  };

  const dispose = () => {
    disposed = true;
    clearTimers();
  };

  return {
    handleStatus,
    dispose,
  };
}
