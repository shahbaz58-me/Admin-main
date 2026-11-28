import { OrderStatus, PaymentStatus } from '../types';

export const ORDER_STATUS_STEPS: OrderStatus[] = [
  'Under Review',
  'Payment Pending',
  'In Progress',
  'Delivered',
  'In Revision',
  'Completed',
];

export interface StatusMeta {
  label: OrderStatus;
  displayLabel: string;
  description: string;
  step: number;
  textColor: string;
  bgColor: string;
  borderColor: string;
  dotColor: string;
}

export const STATUS_CONFIG: Record<OrderStatus, StatusMeta> = {
  'Under Review': {
    label: 'Under Review',
    displayLabel: 'Under Review',
    description: 'Initial client brief & reference files received and under admin inspection',
    step: 1,
    textColor: 'text-sky-800',
    bgColor: 'bg-sky-50',
    borderColor: 'border-sky-200',
    dotColor: 'bg-sky-500',
  },
  'Payment Pending': {
    label: 'Payment Pending',
    displayLabel: 'Payment Pending',
    description: 'Quote and payment details updated; awaiting manual payment verification',
    step: 2,
    textColor: 'text-orange-800',
    bgColor: 'bg-orange-50',
    borderColor: 'border-orange-200',
    dotColor: 'bg-orange-500',
  },
  'In Progress': {
    label: 'In Progress',
    displayLabel: 'In Progress',
    description: 'Payment manually verified by admin; active production in progress',
    step: 3,
    textColor: 'text-indigo-800',
    bgColor: 'bg-indigo-50',
    borderColor: 'border-indigo-200',
    dotColor: 'bg-indigo-500',
  },
  'Delivered': {
    label: 'Delivered',
    displayLabel: 'Delivered',
    description: 'Watermarked proofs uploaded for client preview & acceptance (finals locked until accepted)',
    step: 4,
    textColor: 'text-teal-800',
    bgColor: 'bg-teal-50',
    borderColor: 'border-teal-200',
    dotColor: 'bg-teal-500',
  },
  'In Revision': {
    label: 'In Revision',
    displayLabel: 'Revision Requested',
    description: 'Client requested adjustments or revisions on deliverables',
    step: 5,
    textColor: 'text-rose-800',
    bgColor: 'bg-rose-50',
    borderColor: 'border-rose-300',
    dotColor: 'bg-rose-600',
  },
  'Completed': {
    label: 'Completed',
    displayLabel: 'Completed',
    description: 'Client accepted final delivery; secure final download access unlocked & project archived',
    step: 6,
    textColor: 'text-emerald-800',
    bgColor: 'bg-emerald-50',
    borderColor: 'border-emerald-200',
    dotColor: 'bg-emerald-500',
  },
};

export const PAYMENT_STATUS_CONFIG: Record<
  PaymentStatus,
  { label: string; textColor: string; bgColor: string; borderColor: string }
> = {
  'Unquoted': {
    label: 'Unquoted',
    textColor: 'text-slate-600',
    bgColor: 'bg-slate-100',
    borderColor: 'border-slate-200',
  },
  'Quote Sent': {
    label: 'Quote Sent',
    textColor: 'text-amber-800',
    bgColor: 'bg-amber-50',
    borderColor: 'border-amber-200',
  },
  'Pending Payment': {
    label: 'Pending Payment',
    textColor: 'text-orange-800',
    bgColor: 'bg-orange-50',
    borderColor: 'border-orange-200',
  },
  'Paid': {
    label: 'Paid (Verified)',
    textColor: 'text-emerald-800',
    bgColor: 'bg-emerald-50',
    borderColor: 'border-emerald-200',
  },
  'Waived': {
    label: 'Waived',
    textColor: 'text-purple-800',
    bgColor: 'bg-purple-50',
    borderColor: 'border-purple-200',
  },
  'Refunded': {
    label: 'Refunded',
    textColor: 'text-rose-800',
    bgColor: 'bg-rose-50',
    borderColor: 'border-rose-200',
  },
};
