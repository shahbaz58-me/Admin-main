import React, { useState, useMemo } from 'react';
import {
  Layers,
  Clock,
  FileCheck,
  ChevronRight,
  MessageSquare,
  LayoutGrid,
  List,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  RefreshCw,
  Bell,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Order, OrderStatus } from '../types';
import { ORDER_STATUS_STEPS, STATUS_CONFIG, PAYMENT_STATUS_CONFIG } from '../lib/statusConfig';
import { CURRENCY_SYMBOLS, canDeleteBriefOrder, formatCurrency } from '../lib/validation';
import { computeOrderDashboardStats } from '../lib/orderMetrics';
import { useOrders } from '../context/OrderContext';
import { OrdersSummaryDashboard } from './OrdersSummaryDashboard';
import { ConfirmDialog } from './ConfirmDialog';

interface OrdersBoardProps {
  onSelectOrder: (order: Order) => void;
  onOpenChat: (order: Order) => void;
  searchQuery: string;
}

export const OrdersBoard: React.FC<OrdersBoardProps> = ({
  onSelectOrder,
  onOpenChat,
  searchQuery,
}) => {
  const { orders, loading, syncError, updateOrderStatus, deleteOrder } = useOrders();
  const [selectedStatusTab, setSelectedStatusTab] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'table' | 'pipeline'>('table');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [deleteSuccess, setDeleteSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Order | null>(null);
  const [deletingOrder, setDeletingOrder] = useState<boolean>(false);

  const stats = useMemo(() => computeOrderDashboardStats(orders), [orders]);

  const newBriefs = useMemo(
    () => orders.filter((o) => o.status === 'Under Review'),
    [orders]
  );
  const activeRevisions = useMemo(
    () => orders.filter((o) => o.status === 'In Revision'),
    [orders]
  );
  const acceptedDeliveries = useMemo(
    () =>
      orders
        .filter((o) => Boolean(o.acceptedAt) || o.status === 'Completed')
        .slice(0, 3),
    [orders]
  );
  const paymentConfirmations = useMemo(
    () =>
      orders.filter(
        (o) => Boolean(o.clientPaymentConfirmedAt) && o.paymentStatus !== 'Paid' && o.paymentStatus !== 'Waived'
      ),
    [orders]
  );

  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      if (selectedStatusTab !== 'all' && order.status !== selectedStatusTab) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesOrder = order.orderNumber.toLowerCase().includes(q);
        const matchesClient =
          order.clientName.toLowerCase().includes(q) ||
          order.clientEmail.toLowerCase().includes(q);
        const matchesDesign = order.designName.toLowerCase().includes(q);
        const matchesSpecs =
          order.briefInstructions.toLowerCase().includes(q) ||
          (order.artworkComplexity || '').toLowerCase().includes(q) ||
          (order.turnaroundUrgency || '').toLowerCase().includes(q);
        if (!matchesOrder && !matchesClient && !matchesDesign && !matchesSpecs) {
          return false;
        }
      }
      return true;
    });
  }, [orders, selectedStatusTab, searchQuery]);

  const handleQuickStatusChange = async (orderId: string, newStatus: OrderStatus) => {
    setStatusError(null);
    setDeleteSuccess(null);
    try {
      await updateOrderStatus(orderId, newStatus);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to update order status.');
    }
  };

  const executeDeleteOrder = async () => {
    if (!deleteTarget) return;
    setDeletingOrder(true);
    setStatusError(null);
    setDeleteSuccess(null);
    try {
      await deleteOrder(deleteTarget.id);
      setDeleteSuccess(
        `Completely deleted ${deleteTarget.orderNumber} (${deleteTarget.designName}) from dashboard and backend.`
      );
      setDeleteTarget(null);
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : 'Failed to delete order and backend data.'
      );
      setDeleteTarget(null);
    } finally {
      setDeletingOrder(false);
    }
  };

  return (
    <div className="space-y-6">
      {(syncError || statusError) && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-sm text-rose-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
            <span>{syncError || statusError}</span>
          </div>
          {statusError && (
            <button
              onClick={() => setStatusError(null)}
              className="text-xs font-bold text-rose-700 hover:underline cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {deleteSuccess && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-sm text-emerald-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{deleteSuccess}</span>
          </div>
          <button
            onClick={() => setDeleteSuccess(null)}
            className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Live In-App Alerts: New Brief, Payment Confirmation, Revision Request, Client Acceptance */}
      {(newBriefs.length > 0 ||
        paymentConfirmations.length > 0 ||
        activeRevisions.length > 0 ||
        acceptedDeliveries.length > 0) && (
        <div
          className={`grid grid-cols-1 gap-3.5 ${
            paymentConfirmations.length > 0 ? 'md:grid-cols-2 lg:grid-cols-4' : 'md:grid-cols-3'
          }`}
        >
          {/* Alert 1: New Briefs Pending Review */}
          {newBriefs.length > 0 ? (
            <div className="p-4 bg-white border border-amber-200/80 rounded-2xl flex flex-col justify-between gap-3 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200/60">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-pulse" />
                    New Brief
                  </span>
                  <span className="text-xs font-semibold text-amber-900">
                    {newBriefs.length} Active
                  </span>
                </div>
                <h4 className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-amber-600" />
                  <span>Awaiting Studio Review</span>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  <strong className="font-mono text-slate-800">{newBriefs[0].orderNumber}</strong> · {newBriefs[0].clientName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(newBriefs[0])}
                className="w-full py-2 px-3 text-xs font-semibold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-black/[0.06] rounded-xl transition-all cursor-pointer text-center"
              >
                Review &amp; Set Quote &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-white border border-black/[0.05] rounded-2xl flex items-center gap-3 text-xs text-slate-400">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>All client briefs quoted.</span>
            </div>
          )}

          {/* Alert 2: Active Revision Requests */}
          {activeRevisions.length > 0 ? (
            <div className="p-4 bg-white border border-rose-200/80 rounded-2xl flex flex-col justify-between gap-3 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-900 border border-rose-200/60">
                    <RefreshCw className="w-3 h-3 text-rose-600 animate-spin" />
                    Revision
                  </span>
                  <span className="text-xs font-semibold text-rose-900">
                    {activeRevisions.length} Active
                  </span>
                </div>
                <h4 className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                  <span>Revision Requested</span>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {activeRevisions[0].orderNumber}: {activeRevisions[0].revisionNotes || 'Changes requested'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(activeRevisions[0])}
                className="w-full py-2 px-3 text-xs font-semibold text-rose-950 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 rounded-xl transition-all cursor-pointer text-center"
              >
                Upload Revised Proof &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-white border border-black/[0.05] rounded-2xl flex items-center gap-3 text-xs text-slate-400">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>No open client revisions.</span>
            </div>
          )}

          {/* Alert 3: Client Deliveries Accepted */}
          {acceptedDeliveries.length > 0 ? (
            <div className="p-4 bg-white border border-emerald-200/80 rounded-2xl flex flex-col justify-between gap-3 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-900 border border-emerald-200/60">
                    <Sparkles className="w-3 h-3 text-emerald-600" />
                    Completed
                  </span>
                  <span className="text-xs font-semibold text-emerald-900">
                    {acceptedDeliveries.length} Accepted
                  </span>
                </div>
                <h4 className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Delivery Accepted</span>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {acceptedDeliveries[0].orderNumber} ({acceptedDeliveries[0].clientName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(acceptedDeliveries[0])}
                className="w-full py-2 px-3 text-xs font-semibold text-emerald-950 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-xl transition-all cursor-pointer text-center"
              >
                View Deliverables &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-white border border-black/[0.05] rounded-2xl flex items-center gap-3 text-xs text-slate-400">
              <Clock className="w-4 h-4 text-slate-300 shrink-0" />
              <span>Accepted deliveries appear here.</span>
            </div>
          )}

          {/* Alert 4: Client Payment Confirmation */}
          {paymentConfirmations.length > 0 && (
            <div className="p-4 bg-white border border-orange-200/80 rounded-2xl flex flex-col justify-between gap-3 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-orange-50 text-orange-950 border border-orange-200/60">
                    Payment Claim
                  </span>
                  <span className="text-xs font-semibold text-orange-950">
                    {paymentConfirmations.length} Pending
                  </span>
                </div>
                <h4 className="text-sm font-semibold text-slate-900 mt-2 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-orange-600" />
                  <span>Verify Client Payment</span>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {paymentConfirmations[0].orderNumber} ({paymentConfirmations[0].clientName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(paymentConfirmations[0])}
                className="w-full py-2 px-3 text-xs font-semibold text-orange-950 bg-orange-50 hover:bg-orange-100 border border-orange-200/80 rounded-xl transition-all cursor-pointer text-center"
              >
                Verify Funds &amp; Start Order &rarr;
              </button>
            </div>
          )}
        </div>
      )}

      {/* Summary Dashboard */}
      <OrdersSummaryDashboard
        stats={stats}
        loading={loading}
        selectedStatusTab={selectedStatusTab}
        onSelectStatus={setSelectedStatusTab}
      />

      {/* Apple-style Segmented Navigation Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Apple Segmented Pill Tabs */}
        <div className="p-1 bg-black/[0.04] rounded-2xl flex items-center gap-1 overflow-x-auto scrollbar-none max-w-full">
          {ORDER_STATUS_STEPS.map((status) => {
            const count = orders.filter((o) => o.status === status).length;
            const isActive = selectedStatusTab === status;
            return (
              <button
                key={status}
                onClick={() => setSelectedStatusTab(isActive ? 'all' : status)}
                className={`px-3.5 py-1.5 text-xs sm:text-sm font-medium rounded-xl transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                  isActive
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>{STATUS_CONFIG[status]?.displayLabel || status}</span>
                {count > 0 && (
                  <span
                    className={`text-[11px] px-1.5 py-0.2 rounded-md font-mono tabular-nums ${
                      isActive
                        ? 'bg-slate-900 text-white font-bold'
                        : 'bg-black/[0.06] text-slate-600 font-medium'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* View Toggle */}
        <div className="flex items-center gap-1 bg-black/[0.04] p-1 rounded-xl shrink-0">
          <button
            onClick={() => setViewMode('table')}
            className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'table'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Table View"
          >
            <List className="w-3.5 h-3.5" />
            <span>Table</span>
          </button>
          <button
            onClick={() => setViewMode('pipeline')}
            className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'pipeline'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Pipeline View"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>Pipeline</span>
          </button>
        </div>
      </div>

      {/* Orders List / Pipeline */}
      {loading ? (
        <div className="p-16 text-center text-sm font-medium text-slate-500 bg-white rounded-2xl border border-black/[0.06] shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
          <Clock className="w-6 h-6 text-slate-400 mx-auto mb-3 animate-spin" />
          Loading real-time orders...
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="p-16 text-center bg-white rounded-2xl border border-black/[0.06] shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
          <Layers className="w-8 h-8 text-slate-300 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-slate-900">No artwork orders found</h3>
          <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
            {searchQuery
              ? `No orders matching "${searchQuery}".`
              : 'New client briefs will appear here automatically in real time.'}
          </p>
        </div>
      ) : viewMode === 'table' ? (
        <div className="bg-white border border-black/[0.06] rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-black/[0.06] bg-black/[0.015] text-slate-400 font-semibold text-[11px] uppercase tracking-wider">
                  <th className="py-3 px-5">Order #</th>
                  <th className="py-3 px-5">Client</th>
                  <th className="py-3 px-5">Brief Details</th>
                  <th className="py-3 px-5">Payment</th>
                  <th className="py-3 px-5">Lifecycle Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.04]">
                {filteredOrders.map((order) => {
                  const statusConf = STATUS_CONFIG[order.status] || STATUS_CONFIG['Under Review'];
                  const paymentConf =
                    PAYMENT_STATUS_CONFIG[order.paymentStatus] || PAYMENT_STATUS_CONFIG['Unquoted'];
                  const sym = CURRENCY_SYMBOLS[order.currency] || '$';
                  const briefMetaParts = [
                    order.numberOfItems !== undefined
                      ? `${order.numberOfItems} item${order.numberOfItems === 1 ? '' : 's'}`
                      : null,
                    order.artworkComplexity || null,
                    order.turnaroundUrgency || null,
                  ].filter(Boolean);

                  const isRevisionOrder = order.status === 'In Revision';
                  const hasClientPayClaim =
                    Boolean(order.clientPaymentConfirmedAt) &&
                    order.paymentStatus !== 'Paid' &&
                    order.paymentStatus !== 'Waived';
                  const deleteCheck = canDeleteBriefOrder(order);

                  return (
                    <tr
                      key={order.id}
                      onClick={() => onSelectOrder(order)}
                      className={`cursor-pointer transition-colors group ${
                        isRevisionOrder
                          ? 'bg-rose-50/50 hover:bg-rose-50'
                          : 'hover:bg-black/[0.015]'
                      }`}
                    >
                      <td className="py-3.5 px-5">
                        <div className="font-mono font-semibold text-slate-900 text-sm tabular-nums flex items-center gap-1.5">
                          <span>{order.orderNumber}</span>
                          {isRevisionOrder && (
                            <span className="inline-block w-2 h-2 rounded-full bg-rose-600 animate-pulse" title="Revision Requested" />
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {new Date(order.createdAt).toLocaleDateString([], {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </div>
                      </td>

                      <td className="py-3.5 px-5">
                        <div className="font-medium text-slate-900 text-sm truncate max-w-[190px]">
                          {order.clientName}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate max-w-[190px] mt-0.5">
                          {order.clientEmail}
                        </div>
                      </td>

                      <td className="py-3.5 px-5">
                        <div className="font-medium text-slate-900 text-sm truncate max-w-[230px]">
                          {order.designName}
                        </div>
                        <div
                          className={`text-xs truncate max-w-[230px] mt-0.5 ${
                            isRevisionOrder ? 'text-rose-700 font-medium' : 'text-slate-500'
                          }`}
                        >
                          {isRevisionOrder
                            ? `Revision Requested${order.revisionNotes ? `: ${order.revisionNotes}` : ''}`
                            : briefMetaParts.length > 0
                            ? briefMetaParts.join(' · ')
                            : 'Artwork Brief'}
                        </div>
                      </td>

                      <td className="py-3.5 px-5">
                        <div className="font-mono font-semibold text-slate-900 text-sm tabular-nums">
                          {sym}
                          {order.quoteAmount.toFixed(2)}{' '}
                          <span className="text-[11px] font-normal text-slate-400">{order.currency}</span>
                        </div>
                        <div className={`text-[11px] font-medium mt-0.5 flex items-center gap-1 ${paymentConf.textColor}`}>
                          {order.paymentVerifiedAt && <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />}
                          <span>{paymentConf.label}</span>
                        </div>
                        {hasClientPayClaim && (
                          <div className="text-[11px] font-medium text-orange-700 mt-0.5">
                            Client confirmed paid · Verify
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-5" onClick={(e) => e.stopPropagation()}>
                        <div className="relative inline-block">
                          <select
                            value={order.status}
                            disabled={order.status === 'Completed'}
                            onChange={(e) => handleQuickStatusChange(order.id, e.target.value as OrderStatus)}
                            className={`text-xs font-medium px-3 py-1.5 rounded-xl border border-black/[0.08] cursor-pointer focus:outline-none transition-all shadow-2xs disabled:opacity-80 disabled:cursor-not-allowed ${statusConf.textColor} ${statusConf.bgColor}`}
                          >
                            {ORDER_STATUS_STEPS.map((s) => (
                              <option key={s} value={s} className="bg-white text-slate-800">
                                {STATUS_CONFIG[s]?.displayLabel || s}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>

                      <td className="py-3.5 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenChat(order)}
                            className="p-1.5 text-slate-400 hover:text-slate-900 hover:bg-black/[0.04] rounded-lg transition-colors cursor-pointer"
                            title="Open Client Chat"
                          >
                            <MessageSquare className="w-4 h-4" />
                          </button>
                          {deleteCheck.allowed && (
                            <button
                              type="button"
                              onClick={() => {
                                setStatusError(null);
                                setDeleteSuccess(null);
                                setDeleteTarget(order);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200/70 rounded-lg transition-colors cursor-pointer"
                              title={
                                deleteCheck.reason === 'completed'
                                  ? 'Delete completed task completely'
                                  : 'Delete unverified brief completely'
                              }
                              aria-label={`Delete ${order.orderNumber}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectOrder(order)}
                            className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-black/[0.04] hover:bg-black/[0.08] rounded-lg transition-colors cursor-pointer"
                          >
                            <span>Open</span>
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto pb-4">
          <div className="flex gap-4 min-w-[1650px]">
            {ORDER_STATUS_STEPS.map((status) => {
              const statusOrders = filteredOrders.filter((o) => o.status === status);
              const conf = STATUS_CONFIG[status];
              return (
                <div
                  key={status}
                  className="w-76 shrink-0 bg-black/[0.025] rounded-2xl border border-black/[0.05] flex flex-col max-h-[750px]"
                >
                  <div className="p-3.5 border-b border-black/[0.05] bg-white rounded-t-2xl flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${conf.dotColor}`}></span>
                      <span className="text-sm font-semibold text-slate-900">
                        {conf?.displayLabel || status}
                      </span>
                    </div>
                    <span className="text-xs font-mono font-medium text-slate-600 bg-black/[0.04] px-2 py-0.5 rounded-md">
                      {statusOrders.length}
                    </span>
                  </div>

                  <div className="p-3 space-y-3 overflow-y-auto flex-1">
                    {statusOrders.length === 0 ? (
                      <div className="py-10 text-center text-xs text-slate-400 font-medium">
                        No orders in this stage
                      </div>
                    ) : (
                      statusOrders.map((order) => {
                        const sym = CURRENCY_SYMBOLS[order.currency] || '$';
                        const isRev = order.status === 'In Revision';
                        const deleteCheck = canDeleteBriefOrder(order);
                        return (
                          <div
                            key={order.id}
                            onClick={() => onSelectOrder(order)}
                            className={`p-4 border rounded-2xl cursor-pointer shadow-xs hover:shadow-md transition-all group ${
                              isRev
                                ? 'bg-white border-rose-200 hover:border-rose-300'
                                : 'bg-white border-black/[0.06] hover:border-black/[0.12]'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                              <span className="font-mono font-semibold text-slate-900 text-sm tabular-nums">
                                {order.orderNumber}
                              </span>
                              <span className="text-[11px] font-medium text-slate-500 bg-black/[0.03] px-2 py-0.5 rounded">
                                {order.artworkComplexity || order.turnaroundUrgency || 'Brief'}
                              </span>
                            </div>

                            <div className="text-sm font-semibold text-slate-900 mt-2 truncate">
                              {order.designName}
                            </div>
                            <div className="text-xs text-slate-400 truncate mt-0.5">
                              {order.clientName}
                            </div>

                            <div className="mt-3 pt-2.5 border-t border-black/[0.05] flex items-center justify-between text-xs">
                              <span className="font-mono font-semibold text-slate-900 text-sm tabular-nums flex items-center gap-1">
                                {sym}
                                {order.quoteAmount.toFixed(2)}
                                {order.paymentVerifiedAt && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                )}
                              </span>
                              <div className="flex items-center gap-1.5">
                                {order.deliverables?.length > 0 && (
                                  <span className="flex items-center gap-1 text-slate-600 font-medium text-xs">
                                    <FileCheck className="w-3.5 h-3.5 text-emerald-600" />
                                    <span className="font-mono">{order.deliverables.length}</span>
                                  </span>
                                )}
                                {deleteCheck.allowed && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setStatusError(null);
                                      setDeleteSuccess(null);
                                      setDeleteTarget(order);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors cursor-pointer"
                                    title={
                                      deleteCheck.reason === 'completed'
                                        ? 'Delete completed task completely'
                                        : 'Delete unverified brief completely'
                                    }
                                    aria-label={`Delete ${order.orderNumber}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Delete</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenChat(order);
                                  }}
                                  className="text-slate-400 hover:text-slate-800 p-1 cursor-pointer"
                                  title="Open Client Chat"
                                >
                                  <MessageSquare className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={
          deleteTarget
            ? `Permanently Delete ${deleteTarget.orderNumber}?`
            : 'Permanently Delete Brief?'
        }
        description="This permanently removes the brief and all related backend data (database record, client messages, notifications, payment proofs, reference artwork, and deliverable files). This action cannot be undone."
        confirmLabel="Delete Permanently"
        variant="danger"
        busy={deletingOrder}
        onConfirm={executeDeleteOrder}
        onCancel={() => {
          if (!deletingOrder) setDeleteTarget(null);
        }}
      >
        {deleteTarget && (
          <div className="text-xs text-slate-700 space-y-1 font-mono break-all">
            <div>
              <strong>Order:</strong> {deleteTarget.orderNumber} · {deleteTarget.designName}
            </div>
            <div>
              <strong>Client:</strong> {deleteTarget.clientName} ({deleteTarget.clientEmail})
            </div>
            <div>
              <strong>Status / Payment:</strong> {deleteTarget.status} ·{' '}
              {deleteTarget.paymentStatus} (
              {formatCurrency(deleteTarget.quoteAmount, deleteTarget.currency || 'USD')})
            </div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
};
