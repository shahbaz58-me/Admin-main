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
    markAsRead(n.id);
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 bg-white border border-slate-200 rounded-2xl shadow-2xs">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2.5">
            <Bell className="w-5 h-5 text-emerald-600" />
            <span>Activity & Notification Center</span>
            {unreadCount > 0 && (
              <span className="text-xs px-2.5 py-0.5 rounded-full font-mono font-bold bg-emerald-600 text-white shadow-2xs">
                {unreadCount} unread
              </span>
            )}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            Real-time notifications triggered by client brief submissions, messages, revisions, payments, and order acceptance.
          </p>
        </div>

        {notifications.length > 0 && (
          <button
            onClick={markAllAsRead}
            disabled={unreadCount === 0}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-xl transition-colors whitespace-nowrap self-start sm:self-auto cursor-pointer"
          >
            <CheckCheck className="w-4 h-4 text-emerald-600" />
            <span>Mark All Read</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1 text-sm font-semibold">
        {[
          { id: 'all', label: `All (${notifications.length})` },
          { id: 'unread', label: `Unread (${unreadCount})` },
          { id: 'new_brief', label: 'New Briefs' },
          { id: 'revision_requested', label: 'Revisions' },
          { id: 'payment_made', label: 'Payments & Confirmations' },
          { id: 'order_completed', label: 'Completed' },
          { id: 'new_message', label: 'Messages' },
        ].map((chip) => (
          <button
            key={chip.id}
            onClick={() => setFilterType(chip.id)}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap cursor-pointer ${
              filterType === chip.id
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 bg-white border border-slate-200'
            }`}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {missingOrderNotice && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-sm text-amber-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4.5 h-4.5 text-amber-600 shrink-0" />
            <span>{missingOrderNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setMissingOrderNotice(null)}
            className="text-xs font-bold text-amber-800 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100 shadow-2xs">
        {loading ? (
          <div className="p-12 text-center text-sm font-medium text-slate-500">
            <Clock className="w-6 h-6 mx-auto mb-2 animate-spin text-emerald-600" />
            Loading real-time notifications...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-16 text-center text-sm text-slate-500 space-y-2">
            <Bell className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-semibold text-slate-800">No notifications found matching this filter.</p>
          </div>
        ) : (
          filtered.map((n) => (
            <div
              key={n.id}
              onClick={() => handleOpenOrder(n)}
              className={`p-4 sm:p-5 flex items-start justify-between gap-4 cursor-pointer transition-colors hover:bg-slate-50/80 ${
                !n.read ? 'bg-emerald-50/40' : ''
              }`}
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 shrink-0 mt-0.5">
                  {getIcon(n.type)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-emerald-800 tabular-nums">
                      {n.orderNumber}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-500">
                      {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })},{' '}
                      {new Date(n.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                    </span>
                    {!n.read && <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 shrink-0"></span>}
                  </div>
                  <h4 className="text-sm font-bold text-slate-900 mt-1">{n.title}</h4>
                  <p className="text-sm text-slate-600 mt-0.5 leading-relaxed">{n.message}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                <button
                  onClick={() => handleOpenOrder(n)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors shadow-2xs cursor-pointer"
                >
                  <span>Open Brief</span>
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-700" />
                </button>
                <button
                  onClick={() => deleteNotification(n.id)}
                  className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                  title="Delete alert"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
