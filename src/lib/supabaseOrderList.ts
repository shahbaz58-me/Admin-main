import { Order } from '../types';
import { mapSupabaseBriefToOrder } from './orderMapper';
import { supabase } from './supabase';
import {
  AdminBriefRow,
  AdminDeliverableRow,
  AdminPrivateBriefRow,
  adminListBriefs,
  adminSubscribeBriefs,
} from './supabaseWorkflow';

export function isSupabaseOrdersEnabled(): boolean {
  return Boolean(supabase);
}

export function sortOrdersByCreatedAtDesc(orders: Order[]): Order[] {
  return [...orders].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export function mapSupabaseBriefRowsToOrders(
  rows: AdminBriefRow[],
  deliverables: AdminDeliverableRow[] = [],
  privateBriefs: AdminPrivateBriefRow[] = []
): {
  orders: Order[];
  collectionMap: Map<string, 'orders' | 'briefs'>;
} {
  const collectionMap = new Map<string, 'orders' | 'briefs'>();
  const privateByBriefId = new Map(privateBriefs.map((item) => [item.brief_id, item]));
  const deliverablesByBriefId = new Map<string, AdminDeliverableRow[]>();
  for (const item of deliverables) {
    const list = deliverablesByBriefId.get(item.brief_id) || [];
    list.push(item);
    deliverablesByBriefId.set(item.brief_id, list);
  }
  const mapped = rows.map((row) => {
    collectionMap.set(row.id, 'briefs');
    return mapSupabaseBriefToOrder(
      row,
      deliverablesByBriefId.get(row.id) || [],
      privateByBriefId.get(row.id) || null
    );
  });
  return {
    orders: sortOrdersByCreatedAtDesc(mapped),
    collectionMap,
  };
}

export interface SubscribeSupabaseOrderListOptions {
  onOrders: (orders: Order[], collectionMap: Map<string, 'orders' | 'briefs'>) => void;
  onError: (message: string) => void;
  listBriefs?: () => Promise<AdminBriefRow[]>;
  subscribeBriefs?: (
    callback: (
      rows: AdminBriefRow[],
      deliverables?: AdminDeliverableRow[],
      privateBriefs?: AdminPrivateBriefRow[]
    ) => void,
    onError?: (error: Error) => void
  ) => Promise<() => void>;
}

export function subscribeSupabaseOrderList({
  onOrders,
  onError,
  listBriefs = adminListBriefs,
  subscribeBriefs = adminSubscribeBriefs,
}: SubscribeSupabaseOrderListOptions): () => void {
  let active = true;
  let unsubscribeRealtime: (() => void) | undefined;

  const applyRows = (
    rows: AdminBriefRow[],
    deliverables: AdminDeliverableRow[] = [],
    privateBriefs: AdminPrivateBriefRow[] = []
  ) => {
    if (!active) return;
    const { orders, collectionMap } = mapSupabaseBriefRowsToOrders(rows, deliverables, privateBriefs);
    onOrders(orders, collectionMap);
  };

  const start = async () => {
    try {
      const initialRows = await listBriefs();
      if (!active) return;
      applyRows(initialRows);

      const cleanup = await subscribeBriefs(
        (rows, deliverables = [], privateBriefs = []) => applyRows(rows, deliverables, privateBriefs),
        (error) => {
          if (active) onError(error.message || 'Supabase realtime synchronization failed.');
        }
      );
      if (!active) {
        cleanup();
      } else {
        unsubscribeRealtime = cleanup;
      }
    } catch (err) {
      if (!active) return;
      onError(
        err instanceof Error && err.message.trim()
          ? err.message
          : 'Failed to load orders from the Supabase briefs table.'
      );
    }
  };

  void start();

  return () => {
    active = false;
    if (unsubscribeRealtime) {
      unsubscribeRealtime();
      unsubscribeRealtime = undefined;
    }
  };
}
