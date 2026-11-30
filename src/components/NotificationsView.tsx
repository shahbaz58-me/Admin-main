import React, { useState } from 'react';
import {
  Bell,
  CheckCheck,
  Trash2,
  ExternalLink,
  MessageSquare,
  FileText,
  DollarSign,
  AlertCircle,
  Clock,
  CheckCircle2,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import { useOrders } from '../context/OrderContext';
import { NotificationItem, Order } from '../types';

interface NotificationsViewProps {
  onSelectOrder: (order: Order) => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({ onSelectOrder }) => {
  const { notifications, loading, markAsRead, markAllAsRead, deleteNotification, unreadCount } =
    useNotifications();
  const { orders } = useOrders();
  const [filterType, setFilterType] = useState<string>('all');
  const [missingOrderNotice, setMissingOrderNotice] = useState<string | null>(null);

  const filtered = notifications.filter((n) => {
    if (filterType === 'all') return true;
    if (filterType === 'unread') return !n.read;
    return n.type === filterType;
  });

  const handleOpenOrder = (n: NotificationItem) => {
    setMissingOrderNotice(null);
    void markAsRead(n.id).catch(() => {});
    const matched = orders.find((o) => o.id === n.orderId || o.orderNumber === n.orderNumber);
    if (matched) {
      onSelectOrder(matched);
    } else {
      setMissingOrderNotice(`Order ${n.orderNumber || n.orderId} is no longer present in active orders.`);
    }
  };

  const getIcon = (type: NotificationItem['type']) => {
    switch (type) {
      case 'new_brief':
        return <FileText className="w-5 h-5 text-emerald-700" />;
      case 'new_message':
        return <MessageSquare className="w-5 h-5 text-sky-600" />;
      case 'revision_requested':
        return <AlertCircle className="w-5 h-5 text-rose-600" />;
      case 'payment_made':
        return <DollarSign className="w-5 h-5 text-emerald-600" />;
      case 'order_completed':
        return <CheckCircle2 className="w-5 h-5 text-emerald-700" />;
      default:
        return <Bell className="w-5 h-5 text-slate-500" />;
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6 bg-white border border-black/[0.06] rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div>
          <h2 className="text-sm font-semibold text-[#1D1D1F] flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-emerald-600" />
            <span>Activity & Notification Center</span>
            {unreadCount > 0 && (
              <span className="text-[11px] px-2 py-0.5 rounded-full font-mono font-medium bg-[#1D1D1F] text-white">
                {unreadCount} unread
              </span>
            )}
          </h2>
          <p className="text-xs text-[#86868B] mt-1">
            Real-time notifications triggered by client brief submissions, messages, revisions, payments, and order acceptance.
          </p>
        </div>

        {notifications.length > 0 && (
          <button
            onClick={() => void markAllAsRead().catch(() => {})}
            disabled={unreadCount === 0}
            className="flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold text-[#1D1D1F] bg-black/[0.04] hover:bg-black/[0.08] disabled:opacity-40 rounded-xl transition-all whitespace-nowrap self-start sm:self-auto cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>Mark All Read</span>
          </button>
        )}
      </div>

      <div className="p-1 bg-black/[0.04] rounded-2xl flex items-center gap-1 overflow-x-auto scrollbar-none">
        {[
          { id: 'all', label: `All (${notifications.length})` },
          { id: 'unread', label: `Unread (${unreadCount})` },
          { id: 'new_brief', label: 'New Briefs' },
          { id: 'revision_requested', label: 'Revisions' },
          { id: 'payment_made', label: 'Payments' },
          { id: 'order_completed', label: 'Completed' },
          { id: 'new_message', label: 'Messages' },
        ].map((chip) => {
          const isActive = filterType === chip.id;
          return (
            <button
              key={chip.id}
              onClick={() => setFilterType(chip.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                isActive
                  ? 'bg-white text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                  : 'text-[#86868B] hover:text-[#1D1D1F]'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {missingOrderNotice && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{missingOrderNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setMissingOrderNotice(null)}
            className="text-xs font-semibold text-amber-800 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="bg-white border border-black/[0.06] rounded-2xl overflow-hidden divide-y divide-black/[0.04] shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="p-12 text-center text-xs font-medium text-[#86868B]">
            <Clock className="w-5 h-5 mx-auto mb-2 animate-spin text-emerald-600" />
            Loading real-time notifications...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-16 text-center text-xs text-[#86868B] space-y-2">
            <Bell className="w-8 h-8 text-black/15 mx-auto" />
            <p className="font-semibold text-[#1D1D1F]">No notifications found matching this filter.</p>
          </div>
        ) : (
          filtered.map((n) => (
            <div
              key={n.id}
              onClick={() => handleOpenOrder(n)}
              className={`p-4 sm:p-5 flex items-start justify-between gap-4 cursor-pointer transition-colors hover:bg-black/[0.01] ${
                !n.read ? 'bg-emerald-500/[0.04]' : ''
              }`}
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-black/[0.03] border border-black/[0.06] flex items-center justify-center shrink-0 mt-0.5">
                  {getIcon(n.type)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#1D1D1F] tabular-nums">
                      {n.orderNumber}
                    </span>
                    <span className="text-black/20">·</span>
                    <span className="text-[11px] text-[#86868B]">
                      {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })},{' '}
                      {new Date(n.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                    </span>
                    {!n.read && <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>}
                  </div>
                  <h4 className="text-xs font-semibold text-[#1D1D1F] mt-1">{n.title}</h4>
                  <p className="text-xs text-[#86868B] mt-0.5 leading-relaxed">{n.message}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => handleOpenOrder(n)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] bg-black/[0.04] hover:bg-black/[0.08] rounded-xl transition-all cursor-pointer"
                >
                  <span>Open</span>
                  <ExternalLink className="w-3 h-3 text-[#86868B]" />
                </button>
                <button
                  onClick={() => void deleteNotification(n.id).catch(() => {})}
                  className="p-1.5 text-[#86868B] hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                  title="Delete alert"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
