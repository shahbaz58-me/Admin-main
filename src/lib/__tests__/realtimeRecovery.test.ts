import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createRealtimeStatusMonitor,
  formatRealtimeChannelError,
  isTransientSocketCloseError,
} from '../realtimeRecovery';

describe('realtimeRecovery transient disconnect guard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recognizes socket closed 1001 and transient close messages', () => {
    expect(isTransientSocketCloseError(new Error('socket closed: 1001'))).toBe(true);
    expect(isTransientSocketCloseError({ message: 'WebSocket connection closed (1006)' })).toBe(true);
    expect(isTransientSocketCloseError('permission denied')).toBe(false);
    expect(formatRealtimeChannelError('TIMED_OUT')).toContain('timed out');
  });

  it('suppresses brief socket closed: 1001 errors when channel re-subscribes within grace window', async () => {
    const refresh = vi.fn().mockResolvedValue(true);
    const onPersistentError = vi.fn();
    const onRecovered = vi.fn();

    const monitor = createRealtimeStatusMonitor({
      graceMs: 12_000,
      refresh,
      onPersistentError,
      onRecovered,
    });

    monitor.handleStatus('SUBSCRIBED');
    expect(refresh).not.toHaveBeenCalled();
    expect(onRecovered).toHaveBeenCalledTimes(1);

    // Transient socket closed: 1001 happens
    monitor.handleStatus('CHANNEL_ERROR', new Error('socket closed: 1001'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onPersistentError).not.toHaveBeenCalled();

    // Channel reconnects automatically 3 seconds later
    monitor.handleStatus('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(15_000);

    expect(onPersistentError).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onRecovered).toHaveBeenCalledTimes(2);

    monitor.dispose();
  });

  it('keeps working without error via fallback polling when WebSocket stays disconnected but HTTPS REST succeeds', async () => {
    const refresh = vi.fn().mockResolvedValue(true);
    const onPersistentError = vi.fn();
    const onRecovered = vi.fn();

    const monitor = createRealtimeStatusMonitor({
      graceMs: 10_000,
      pollIntervalMs: 15_000,
      refresh,
      onPersistentError,
      onRecovered,
    });

    monitor.handleStatus('SUBSCRIBED');
    monitor.handleStatus('CHANNEL_ERROR', new Error('socket closed: 1001'));

    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onPersistentError).not.toHaveBeenCalled();
    expect(onRecovered).toHaveBeenCalledTimes(2);

    // Fallback polling keeps data fresh until WebSocket reconnects
    await vi.advanceTimersByTimeAsync(15_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(onPersistentError).not.toHaveBeenCalled();

    monitor.dispose();
  });

  it('surfaces a persistent error if both realtime and HTTPS REST refresh fail past the grace window', async () => {
    const refresh = vi.fn().mockResolvedValue(false);
    const onPersistentError = vi.fn();

    const monitor = createRealtimeStatusMonitor({
      graceMs: 10_000,
      refresh,
      onPersistentError,
    });

    monitor.handleStatus('SUBSCRIBED');
    monitor.handleStatus('CHANNEL_ERROR', new Error('socket closed: 1001'));

    await vi.advanceTimersByTimeAsync(9_500);
    expect(onPersistentError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onPersistentError).toHaveBeenCalledWith('socket closed: 1001');

    monitor.dispose();
  });

  it('cancels pending timers on dispose and ignores CLOSED events', async () => {
    const refresh = vi.fn().mockResolvedValue(false);
    const onPersistentError = vi.fn();

    const monitor = createRealtimeStatusMonitor({
      graceMs: 5_000,
      refresh,
      onPersistentError,
    });

    monitor.handleStatus('CLOSED');
    monitor.handleStatus('TIMED_OUT');
    monitor.dispose();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(onPersistentError).not.toHaveBeenCalled();
  });
});
