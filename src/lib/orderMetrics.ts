import { ORDER_STATUS_STEPS } from './statusConfig';
import { Order, OrderStatus } from '../types';

export interface StageCount {
  status: OrderStatus;
  count: number;
  percentage: number;
}

export interface OrderDashboardStats {
  total: number;
  activeOrders: number;
  underReview: number;
  paymentPending: number;
  inProgress: number;
  delivered: number;
  inRevision: number;
  completedTotal: number;
  completedThisMonth: number;
  currentMonthLabel: string;
  totalPaidRevenue: number;
  pendingPaymentAmount: number;
  stageCounts: StageCount[];
  maxStageCount: number;
}

function isSameMonth(isoTimestamp: string | undefined, referenceDate: Date): boolean {
  if (!isoTimestamp) return false;
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return false;
  return (
    parsed.getFullYear() === referenceDate.getFullYear() &&
    parsed.getMonth() === referenceDate.getMonth()
  );
}

export function computeOrderDashboardStats(
  orders: Order[],
  referenceDate: Date = new Date()
): OrderDashboardStats {
  const total = orders.length;
  const countsMap: Record<OrderStatus, number> = {
    'Under Review': 0,
    'Payment Pending': 0,
    'In Progress': 0,
    'Delivered': 0,
    'In Revision': 0,
    'Completed': 0,
  };

  let completedThisMonth = 0;
  let totalPaidRevenue = 0;
  let pendingPaymentAmount = 0;

  for (const order of orders) {
    countsMap[order.status] = (countsMap[order.status] || 0) + 1;

    if (order.status === 'Completed') {
      const completionDate = order.acceptedAt || order.updatedAt || order.createdAt;
      if (isSameMonth(completionDate, referenceDate)) {
        completedThisMonth += 1;
      }
    }

    if (order.paymentStatus === 'Paid') {
      totalPaidRevenue += order.quoteAmount || 0;
    } else if (
      order.paymentStatus === 'Pending Payment' ||
      order.paymentStatus === 'Quote Sent'
    ) {
      pendingPaymentAmount += order.quoteAmount || 0;
    }
  }

  const completedTotal = countsMap['Completed'];
  const activeOrders = total - completedTotal;
  const underReview = countsMap['Under Review'];
  const paymentPending = countsMap['Payment Pending'];
  const inProgress = countsMap['In Progress'];
  const delivered = countsMap['Delivered'];
  const inRevision = countsMap['In Revision'];

  const stageCounts: StageCount[] = ORDER_STATUS_STEPS.map((status) => {
    const count = countsMap[status] || 0;
    const percentage = total > 0 ? Math.round((count / total) * 100) : 0;
    return { status, count, percentage };
  });

  const maxStageCount = stageCounts.reduce((max, item) => Math.max(max, item.count), 0);

  const currentMonthLabel = referenceDate.toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
  });

  return {
    total,
    activeOrders,
    underReview,
    paymentPending,
    inProgress,
    delivered,
    inRevision,
    completedTotal,
    completedThisMonth,
    currentMonthLabel,
    totalPaidRevenue,
    pendingPaymentAmount,
    stageCounts,
    maxStageCount,
  };
}
