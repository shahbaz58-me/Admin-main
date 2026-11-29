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
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
    >
      <button
        type="button"
        onClick={() => onSelectStatus('all')}
        className={`text-left p-5 bg-white border rounded-2xl transition-all cursor-pointer ${
          selectedStatusTab === 'all'
            ? 'border-slate-900 ring-2 ring-slate-900/10 shadow-sm'
            : 'border-black/[0.06] hover:border-black/[0.12] shadow-[0_2px_8px_rgba(0,0,0,0.02)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.04)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active orders</span>
          <Layers className="w-4 h-4 text-slate-400 shrink-0" />
        </div>
        <div className="text-3xl font-bold tracking-tight text-slate-900 mt-2 tabular-nums">
          {stats.activeOrders}
        </div>
        <div className="text-xs text-slate-500 mt-1.5 tabular-nums">
          {stats.inProgress} in progress · {stats.inRevision} revision{stats.inRevision === 1 ? '' : 's'}
        </div>
      </button>

      <button
        type="button"
        onClick={() => toggleFilter('Under Review')}
        className={`text-left p-5 bg-white border rounded-2xl transition-all cursor-pointer ${
          selectedStatusTab === 'Under Review'
            ? 'border-amber-500 ring-2 ring-amber-500/10 shadow-sm'
            : 'border-black/[0.06] hover:border-amber-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.04)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Pending reviews</span>
          <Clock className="w-4 h-4 text-amber-500 shrink-0" />
        </div>
        <div className="text-3xl font-bold tracking-tight text-slate-900 mt-2 tabular-nums">
          {stats.underReview}
        </div>
        <div className="text-xs text-slate-500 mt-1.5 tabular-nums">
          {stats.paymentPending} payment pending · {stats.delivered} delivered
        </div>
      </button>

      <button
        type="button"
        onClick={() => toggleFilter('Completed')}
        className={`text-left p-5 bg-white border rounded-2xl transition-all cursor-pointer ${
          selectedStatusTab === 'Completed'
            ? 'border-emerald-600 ring-2 ring-emerald-600/10 shadow-sm'
            : 'border-black/[0.06] hover:border-emerald-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)] hover:shadow-[0_4px_12px_rgba(0,0,0,0.04)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Completed ({stats.currentMonthLabel})
          </span>
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        </div>
        <div className="text-3xl font-bold tracking-tight text-slate-900 mt-2 tabular-nums">
          {stats.completedThisMonth}
        </div>
        <div className="text-xs text-slate-500 mt-1.5 tabular-nums">
          {stats.completedTotal} completed all time
        </div>
      </button>

      <div className="p-5 bg-white border border-black/[0.06] rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Verified paid</span>
          <DollarSign className="w-4 h-4 text-emerald-600 shrink-0" />
        </div>
        <div className="text-3xl font-bold tracking-tight text-emerald-700 mt-2 tabular-nums">
          ${stats.totalPaidRevenue.toFixed(2)}
        </div>
        <div className="text-xs text-slate-500 mt-1.5 tabular-nums">
          +${stats.pendingPaymentAmount.toFixed(2)} awaiting payment
        </div>
      </div>
    </section>
  );
};

