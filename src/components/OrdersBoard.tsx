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
} from 'lucide-react';
import { Order, OrderStatus } from '../types';
import { ORDER_STATUS_STEPS, STATUS_CONFIG, PAYMENT_STATUS_CONFIG } from '../lib/statusConfig';
import { CURRENCY_SYMBOLS } from '../lib/validation';
import { computeOrderDashboardStats } from '../lib/orderMetrics';
import { useOrders } from '../context/OrderContext';
import { OrdersSummaryDashboard } from './OrdersSummaryDashboard';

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
  const { orders, loading, syncError, updateOrderStatus } = useOrders();
  const [selectedStatusTab, setSelectedStatusTab] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'table' | 'pipeline'>('table');
  const [statusError, setStatusError] = useState<string | null>(null);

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
    try {
      await updateOrderStatus(orderId, newStatus);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to update order status.');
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

      {/* Prominent Live In-App Alerts: New Brief, Payment Confirmation, Revision Request, Client Acceptance */}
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
            <div className="p-4 bg-amber-50/90 border border-amber-300/80 rounded-2xl flex flex-col justify-between gap-3 shadow-xs">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-200/80 text-amber-900 font-mono">
                    <span className="w-2 h-2 rounded-full bg-amber-600 animate-pulse" />
                    LIVE ON SNAPSHOT
                  </span>
                  <span className="text-xs font-bold text-amber-900">
                    {newBriefs.length} New Brief{newBriefs.length === 1 ? '' : 's'}
                  </span>
                </div>
                <h4 className="text-sm font-bold text-slate-900 mt-2 flex items-center gap-1.5">
                  <Bell className="w-4 h-4 text-amber-600" />
                  <span>Awaiting Studio Review</span>
                </h4>
                <p className="text-xs text-slate-600 mt-0.5">
                  Recent: <strong className="font-mono text-slate-900">{newBriefs[0].orderNumber}</strong> ({newBriefs[0].clientName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(newBriefs[0])}
                className="w-full py-1.5 px-3 text-xs font-bold text-amber-950 bg-white hover:bg-amber-100/60 border border-amber-300 rounded-xl transition-colors cursor-pointer text-center"
              >
                Review &amp; Set Quote &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center gap-3 text-xs text-slate-500">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>All client briefs have been reviewed and quoted.</span>
            </div>
          )}

          {/* Alert 2: Active Revision Requests */}
          {activeRevisions.length > 0 ? (
            <div className="p-4 bg-rose-50/90 border border-rose-300/80 rounded-2xl flex flex-col justify-between gap-3 shadow-xs">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-200/80 text-rose-900 font-mono">
                    <RefreshCw className="w-3 h-3 text-rose-700 animate-spin" />
                    IN REVISION
                  </span>
                  <span className="text-xs font-bold text-rose-900 font-mono">
                    {activeRevisions.length} Active
                  </span>
                </div>
                <h4 className="text-sm font-bold text-slate-900 mt-2 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  <span>Client Revision Requested</span>
                </h4>
                <p className="text-xs text-slate-600 mt-0.5 truncate">
                  {activeRevisions[0].orderNumber}: &ldquo;{activeRevisions[0].revisionNotes || 'Changes requested'}&rdquo;
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(activeRevisions[0])}
                className="w-full py-1.5 px-3 text-xs font-bold text-rose-950 bg-white hover:bg-rose-100/60 border border-rose-300 rounded-xl transition-colors cursor-pointer text-center"
              >
                Upload Revised Proof &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center gap-3 text-xs text-slate-500">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>No open client revision requests.</span>
            </div>
          )}

          {/* Alert 3: Client Deliveries Accepted */}
          {acceptedDeliveries.length > 0 ? (
            <div className="p-4 bg-emerald-50/90 border border-emerald-300/80 rounded-2xl flex flex-col justify-between gap-3 shadow-xs">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-200/80 text-emerald-900 font-mono">
                    <Sparkles className="w-3 h-3 text-emerald-700" />
                    COMPLETED
                  </span>
                  <span className="text-xs font-bold text-emerald-900 font-mono">
                    {acceptedDeliveries.length} Accepted
                  </span>
                </div>
                <h4 className="text-sm font-bold text-slate-900 mt-2 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  <span>Delivery Accepted by Client</span>
                </h4>
                <p className="text-xs text-slate-600 mt-0.5 truncate">
                  {acceptedDeliveries[0].orderNumber} ({acceptedDeliveries[0].clientName}) · Final files unlocked
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(acceptedDeliveries[0])}
                className="w-full py-1.5 px-3 text-xs font-bold text-emerald-950 bg-white hover:bg-emerald-100/60 border border-emerald-300 rounded-xl transition-colors cursor-pointer text-center"
              >
                View Deliverables &rarr;
              </button>
            </div>
          ) : (
            <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center gap-3 text-xs text-slate-500">
              <Clock className="w-4 h-4 text-slate-400 shrink-0" />
              <span>Accepted deliveries will be announced here.</span>
            </div>
          )}

          {/* Alert 4 (when active): Client Payment Confirmation Awaiting Admin Verification */}
          {paymentConfirmations.length > 0 && (
            <div className="p-4 bg-orange-50/90 border border-orange-300/80 rounded-2xl flex flex-col justify-between gap-3 shadow-xs">
              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-orange-200/80 text-orange-950 font-mono">
                    PAYMENT SENT
                  </span>
                  <span className="text-xs font-bold text-orange-950 font-mono">
                    {paymentConfirmations.length} Pending Check
                  </span>
                </div>
                <h4 className="text-sm font-bold text-slate-900 mt-2 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-orange-600" />
                  <span>Verify Client Payment</span>
                </h4>
                <p className="text-xs text-slate-600 mt-0.5 truncate">
                  {paymentConfirmations[0].orderNumber} ({paymentConfirmations[0].clientName})
                  {paymentConfirmations[0].clientPaymentReference
                    ? ` · Ref: ${paymentConfirmations[0].clientPaymentReference}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectOrder(paymentConfirmations[0])}
                className="w-full py-1.5 px-3 text-xs font-bold text-orange-950 bg-white hover:bg-orange-100/60 border border-orange-300 rounded-xl transition-colors cursor-pointer text-center"
              >
                Verify Funds &amp; Start Order &rarr;
              </button>
            </div>
          )}
        </div>
      )}

      {/* Summary Dashboard & Pipeline Chart */}
      <OrdersSummaryDashboard
        stats={stats}
        loading={loading}
        selectedStatusTab={selectedStatusTab}
        onSelectStatus={setSelectedStatusTab}
      />

      {/* Control Bar: Status Tabs & View Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
          {ORDER_STATUS_STEPS.map((status) => {
            const count = orders.filter((o) => o.status === status).length;
            const isActive = selectedStatusTab === status;
            return (
              <button
                key={status}
                onClick={() => setSelectedStatusTab(isActive ? 'all' : status)}
                className={`px-4 py-2.5 text-sm font-semibold rounded-t-xl transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                  isActive
                    ? 'bg-white text-emerald-800 border-b-2 border-emerald-600 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <span>{STATUS_CONFIG[status]?.displayLabel || status}</span>
                {count > 0 && (
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full font-mono tabular-nums ${
                      isActive
                        ? 'bg-emerald-600 text-white font-bold'
                        : 'bg-slate-200/80 text-slate-700 font-semibold'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200/80 shrink-0 mb-2">
          <button
            onClick={() => setViewMode('table')}
            className={`px-3 py-1.5 rounded-lg text-sm font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'table'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Table View"
          >
            <List className="w-4 h-4" />
            <span>Table</span>
          </button>
          <button
            onClick={() => setViewMode('pipeline')}
            className={`px-3 py-1.5 rounded-lg text-sm font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
              viewMode === 'pipeline'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Pipeline View"
          >
            <LayoutGrid className="w-4 h-4" />
            <span>Pipeline</span>
          </button>
        </div>
      </div>

      {/* Orders List / Pipeline */}
      {loading ? (
        <div className="p-16 text-center text-sm font-medium text-slate-500 bg-white rounded-2xl border border-slate-200 shadow-2xs">
          <Clock className="w-7 h-7 text-emerald-600 mx-auto mb-3 animate-spin" />
          Loading real-time orders from Firestore...
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="p-16 text-center bg-white rounded-2xl border border-dashed border-slate-300 shadow-2xs">
          <Layers className="w-10 h-10 text-slate-400 mx-auto mb-3" />
          <h3 className="text-base font-bold text-slate-900">No artwork orders found</h3>
          <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
            {searchQuery
              ? `No orders matching "${searchQuery}". Try clearing search or filters.`
              : 'New client briefs submitted to Firestore will appear here automatically in real time.'}
          </p>
        </div>
      ) : viewMode === 'table' ? (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-700 font-bold text-xs uppercase tracking-wider">
                  <th className="py-3.5 px-5">Order #</th>
                  <th className="py-3.5 px-5">Client</th>
                  <th className="py-3.5 px-5">Brief Details</th>
                  <th className="py-3.5 px-5">Payment</th>
                  <th className="py-3.5 px-5">Lifecycle Status</th>
                  <th className="py-3.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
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

                  return (
                    <tr
                      key={order.id}
                      onClick={() => onSelectOrder(order)}
                      className={`cursor-pointer transition-colors group ${
                        isRevisionOrder
                          ? 'bg-rose-50/75 hover:bg-rose-100/70'
                          : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-4 px-5">
                        <div className="font-mono font-bold text-slate-900 text-sm tabular-nums flex items-center gap-1.5">
                          <span>{order.orderNumber}</span>
                          {isRevisionOrder && (
                            <span className="inline-block w-2 h-2 rounded-full bg-rose-600 animate-pulse" title="Revision Requested" />
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {new Date(order.createdAt).toLocaleDateString([], {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </div>
                      </td>

                      <td className="py-4 px-5">
                        <div className="font-semibold text-slate-900 text-sm truncate max-w-[190px]">
                          {order.clientName}
                        </div>
                        <div className="text-xs font-mono text-slate-500 truncate max-w-[190px] mt-0.5">
                          {order.clientEmail}
                        </div>
                      </td>

                      <td className="py-4 px-5">
                        <div className="font-semibold text-slate-900 text-sm truncate max-w-[230px]">
                          {order.designName}
                        </div>
                        <div
                          className={`text-xs font-medium truncate max-w-[230px] mt-0.5 ${
                            isRevisionOrder ? 'text-rose-700 font-semibold' : 'text-emerald-700'
                          }`}
                        >
                          {isRevisionOrder
                            ? `Revision Requested${order.revisionNotes ? `: ${order.revisionNotes}` : ''}`
                            : briefMetaParts.length > 0
                            ? briefMetaParts.join(' · ')
                            : 'Artwork Brief'}
                        </div>
                      </td>

                      <td className="py-4 px-5">
                        <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                          {sym}
                          {order.quoteAmount.toFixed(2)}{' '}
                          <span className="text-xs font-normal text-slate-500">{order.currency}</span>
                        </div>
                        <div className={`text-xs font-semibold mt-0.5 flex items-center gap-1 ${paymentConf.textColor}`}>
                          {order.paymentVerifiedAt && <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />}
                          <span>{paymentConf.label}</span>
                        </div>
                        {hasClientPayClaim && (
                          <div className="text-[11px] font-bold text-orange-700 mt-0.5">
                            Client confirmed paid · Verify
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-5" onClick={(e) => e.stopPropagation()}>
                        <div className="relative inline-block">
                          <select
                            value={order.status}
                            disabled={order.status === 'Completed'}
                            onChange={(e) => handleQuickStatusChange(order.id, e.target.value as OrderStatus)}
                            className={`text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer focus:outline-none transition-all shadow-2xs disabled:opacity-80 disabled:cursor-not-allowed ${statusConf.textColor} ${statusConf.bgColor} ${statusConf.borderColor}`}
                          >
                            {ORDER_STATUS_STEPS.map((s) => (
                              <option key={s} value={s} className="bg-white text-slate-800">
                                {STATUS_CONFIG[s]?.displayLabel || s}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>

                      <td className="py-4 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => onOpenChat(order)}
                            className="p-2 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                            title="Open Client Chat"
                          >
                            <MessageSquare className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => onSelectOrder(order)}
                            className="flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-lg transition-colors shadow-2xs cursor-pointer"
                          >
                            <span>Review</span>
                            <ChevronRight className="w-3.5 h-3.5 text-emerald-700" />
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
                  className="w-76 shrink-0 bg-slate-100/80 rounded-2xl border border-slate-200 flex flex-col max-h-[750px]"
                >
                  <div className="p-3.5 border-b border-slate-200 bg-white/70 rounded-t-2xl flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`w-2.5 h-2.5 rounded-full ${conf.dotColor}`}></span>
                      <span className="text-sm font-bold text-slate-900">
                        {conf?.displayLabel || status}
                      </span>
                    </div>
                    <span className="text-xs font-mono font-bold text-slate-700 bg-white px-2 py-0.5 rounded-md border border-slate-200 shadow-2xs">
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
                        return (
                          <div
                            key={order.id}
                            onClick={() => onSelectOrder(order)}
                            className={`p-4 border rounded-xl cursor-pointer shadow-2xs hover:shadow-md transition-all group ${
                              isRev
                                ? 'bg-rose-50/70 border-rose-300 hover:border-rose-400'
                                : 'bg-white border-slate-200 hover:border-emerald-300'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                              <span className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                                {order.orderNumber}
                              </span>
                              <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                                {order.artworkComplexity || order.turnaroundUrgency || 'Brief'}
                              </span>
                            </div>

                            <div className="text-sm font-bold text-slate-900 mt-2 truncate">
                              {order.designName}
                            </div>
                            <div className="text-xs text-slate-500 truncate mt-0.5">
                              {order.clientName} · {order.clientEmail}
                            </div>

                            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs">
                              <span className="font-mono font-bold text-slate-900 text-sm tabular-nums flex items-center gap-1">
                                {sym}
                                {order.quoteAmount.toFixed(2)}
                                {order.paymentVerifiedAt && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                )}
                              </span>
                              <div className="flex items-center gap-2.5">
                                {order.deliverables?.length > 0 && (
                                  <span className="flex items-center gap-1 text-emerald-700 font-semibold">
                                    <FileCheck className="w-3.5 h-3.5" />
                                    <span className="font-mono">{order.deliverables.length}</span>
                                  </span>
                                )}
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenChat(order);
                                  }}
                                  className="text-slate-400 hover:text-emerald-700 p-1 cursor-pointer"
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
    </div>
  );
};
