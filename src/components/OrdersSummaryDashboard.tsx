import React from 'react';
import { Layers, Clock, CheckCircle2, DollarSign } from 'lucide-react';
import { OrderDashboardStats } from '../lib/orderMetrics';
import { OrderStatus } from '../types';

interface OrdersSummaryDashboardProps {
  stats: OrderDashboardStats;
  loading: boolean;
  selectedStatusTab: string;
  onSelectStatus: (status: string) => void;
}

export const OrdersSummaryDashboard: React.FC<OrdersSummaryDashboardProps> = ({
  stats,
  loading,
  selectedStatusTab,
  onSelectStatus,
}) => {
  const toggleFilter = (status: OrderStatus) => {
    onSelectStatus(selectedStatusTab === status ? 'all' : status);
  };

  if (loading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="p-4 bg-white border border-slate-200/80 rounded-2xl animate-pulse space-y-2.5"
          >
            <div className="h-3.5 w-28 bg-slate-200 rounded" />
            <div className="h-8 w-16 bg-slate-200 rounded" />
            <div className="h-3 w-36 bg-slate-100 rounded" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <section
      aria-label="Orders summary dashboard"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"
    >
      <button
        type="button"
        onClick={() => onSelectStatus('all')}
        className={`text-left p-4 sm:p-5 bg-white border rounded-2xl transition-colors cursor-pointer ${
          selectedStatusTab === 'all'
            ? 'border-emerald-300 ring-1 ring-emerald-200/60'
            : 'border-slate-200/90 hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500">Active orders</span>
          <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
        </div>
        <div className="text-2xl sm:text-3xl font-bold font-mono text-slate-900 mt-1.5 tabular-nums">
          {stats.activeOrders}
        </div>
        <div className="text-xs text-slate-500 mt-1 tabular-nums">
          {stats.inProgress} in progress · {stats.inRevision} revision{stats.inRevision === 1 ? '' : 's'}
        </div>
      </button>

      <button
        type="button"
        onClick={() => toggleFilter('Under Review')}
        className={`text-left p-4 sm:p-5 bg-white border rounded-2xl transition-colors cursor-pointer ${
          selectedStatusTab === 'Under Review'
            ? 'border-amber-300 ring-1 ring-amber-200/70'
            : 'border-slate-200/90 hover:border-amber-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500">Pending reviews</span>
          <Clock className="w-4 h-4 text-amber-600 shrink-0" />
        </div>
        <div className="text-2xl sm:text-3xl font-bold font-mono text-slate-900 mt-1.5 tabular-nums">
          {stats.underReview}
        </div>
        <div className="text-xs text-slate-500 mt-1 tabular-nums">
          {stats.paymentPending} payment pending · {stats.delivered} delivered
        </div>
      </button>

      <button
        type="button"
        onClick={() => toggleFilter('Completed')}
        className={`text-left p-4 sm:p-5 bg-white border rounded-2xl transition-colors cursor-pointer ${
          selectedStatusTab === 'Completed'
            ? 'border-emerald-300 ring-1 ring-emerald-200/70'
            : 'border-slate-200/90 hover:border-emerald-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500">
            Completed ({stats.currentMonthLabel})
          </span>
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        </div>
        <div className="text-2xl sm:text-3xl font-bold font-mono text-slate-900 mt-1.5 tabular-nums">
          {stats.completedThisMonth}
        </div>
        <div className="text-xs text-slate-500 mt-1 tabular-nums">
          {stats.completedTotal} completed all time
        </div>
      </button>

      <div className="p-4 sm:p-5 bg-emerald-50/50 border border-emerald-200/80 rounded-2xl">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-emerald-800">Verified paid</span>
          <DollarSign className="w-4 h-4 text-emerald-700 shrink-0" />
        </div>
        <div className="text-2xl sm:text-3xl font-bold font-mono text-emerald-950 mt-1.5 tabular-nums">
          ${stats.totalPaidRevenue.toFixed(2)}
        </div>
        <div className="text-xs text-emerald-700 font-medium mt-1 tabular-nums">
          +${stats.pendingPaymentAmount.toFixed(2)} awaiting payment
        </div>
      </div>
    </section>
  );
};

