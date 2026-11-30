import React, { useEffect, useRef } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  DollarSign,
  ExternalLink,
  FileText,
  MessageSquare,
  X,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import { useOrders } from '../context/OrderContext';
import { NotificationItem } from '../types';

function playNotificationCue(isUrgent: boolean) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isUrgent ? 784 : 659.25, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(isUrgent ? 1046.5 : 880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 350);
  } catch {
    // Ignore audio cue blocks in headless/autoplay-restricted browsers
  }
}

function getToastMeta(type: NotificationItem['type']) {
  switch (type) {
    case 'new_brief':
      return {
        label: 'New Brief',
        accent: 'border-amber-300 bg-amber-50/95',
        badge: 'bg-amber-200/80 text-amber-950',
        icon: <FileText className="w-4 h-4 text-amber-700" />,
        urgent: true,
      };
    case 'revision_requested':
      return {
        label: 'Revision Requested',
        accent: 'border-rose-300 bg-rose-50/95',
        badge: 'bg-rose-200/80 text-rose-950',
        icon: <AlertCircle className="w-4 h-4 text-rose-700" />,
        urgent: true,
      };
    case 'payment_made':
      return {
        label: 'Payment Confirmation',
        accent: 'border-emerald-300 bg-emerald-50/95',
        badge: 'bg-emerald-200/80 text-emerald-950',
        icon: <DollarSign className="w-4 h-4 text-emerald-700" />,
        urgent: false,
      };
    case 'order_completed':
      return {
        label: 'Delivery Accepted',
        accent: 'border-emerald-300 bg-emerald-50/95',
        badge: 'bg-emerald-200/80 text-emerald-950',
        icon: <CheckCircle2 className="w-4 h-4 text-emerald-700" />,
        urgent: false,
      };
    case 'new_message':
      return {
        label: 'Client Message',
        accent: 'border-sky-300 bg-sky-50/95',
        badge: 'bg-sky-200/80 text-sky-950',
        icon: <MessageSquare className="w-4 h-4 text-sky-700" />,
        urgent: false,
      };
    default:
      return {
        label: 'Order Update',
        accent: 'border-slate-300 bg-white/95',
        badge: 'bg-slate-200 text-slate-900',
        icon: <Bell className="w-4 h-4 text-slate-700" />,
        urgent: false,
      };
  }
}

export const NotificationToastStack: React.FC = () => {
  const { liveAlertNotifications, dismissLiveToast, markAsRead } = useNotifications();
  const { orders, setSelectedOrder } = useOrders();
  const lastSoundIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (liveAlertNotifications.length === 0) return;
    const top = liveAlertNotifications[0];
    if (lastSoundIdRef.current !== top.id) {
      lastSoundIdRef.current = top.id;
      const meta = getToastMeta(top.type);
      playNotificationCue(meta.urgent);
    }
  }, [liveAlertNotifications]);

  if (liveAlertNotifications.length === 0) {
    return null;
  }

  const handleOpen = (n: NotificationItem) => {
    void markAsRead(n.id).catch(() => {});
    dismissLiveToast(n.id);
    const matched = orders.find((o) => o.id === n.orderId || o.orderNumber === n.orderNumber);
    if (matched) {
      setSelectedOrder(matched);
    }
  };

  return (
    <div
      aria-live="polite"
      className="fixed top-20 right-4 sm:right-6 z-50 w-[calc(100%-2rem)] max-w-sm space-y-2.5 pointer-events-none"
    >
      {liveAlertNotifications.map((n) => {
        const meta = getToastMeta(n.type);
        const hasOrder = orders.some((o) => o.id === n.orderId || o.orderNumber === n.orderNumber);

        return (
          <div
            key={n.id}
            role="status"
            className={`pointer-events-auto p-3.5 rounded-2xl border shadow-lg backdrop-blur-xs transition-all ${meta.accent}`}
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className="shrink-0">{meta.icon}</span>
                <span
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wide ${meta.badge}`}
                >
                  {meta.label}
                </span>
                {n.orderNumber && (
                  <span className="text-xs font-mono font-bold text-slate-800 truncate">
                    {n.orderNumber}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissLiveToast(n.id)}
                className="p-1 text-slate-500 hover:text-slate-900 rounded-lg transition-colors cursor-pointer shrink-0"
                aria-label="Dismiss notification toast"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-2">
              <div className="text-sm font-bold text-slate-900 leading-snug">{n.title}</div>
              <p className="text-xs text-slate-700 mt-0.5 line-clamp-2 leading-relaxed">
                {n.message}
              </p>
            </div>

            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void markAsRead(n.id).catch(() => {})}
                className="px-2.5 py-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Mark Read
              </button>
              {hasOrder && (
                <button
                  type="button"
                  onClick={() => handleOpen(n)}
                  className="inline-flex items-center gap-1 px-3 py-1 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs transition-colors cursor-pointer"
                >
                  <span>Open Brief</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
