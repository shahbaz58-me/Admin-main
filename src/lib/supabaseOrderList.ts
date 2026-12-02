import { Order } from '../types';
import { mapSupabaseBriefToOrder } from './orderMapper';
import { supabase } from './supabase';
import { AdminBriefRow, adminListBriefs, adminSubscribeBriefs } from './supabaseWorkflow';

export function isSupabaseOrdersEnabled(): boolean {
  return Boolean(supabase);
}

export function sortOrdersByCreatedAtDesc(orders: Order[]): Order[] {
  return [...orders].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export function mapSupabaseBriefRowsToOrders(rows: AdminBriefRow[]): {
  orders: Order[];
  collectionMap: Map<string, 'orders' | 'briefs'>;
} {
  const collectionMap = new Map<string, 'orders' | 'briefs'>();
  const mapped = rows.map((row) => {
    collectionMap.set(row.id, 'briefs');
    return mapSupabaseBriefToOrder(row);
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
    callback: (rows: AdminBriefRow[]) => void,
    onError?: (message: string) => void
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

  const applyRows = (rows: AdminBriefRow[]) => {
    if (!active) return;
    const { orders, collectionMap } = mapSupabaseBriefRowsToOrders(rows);
    onOrders(orders, collectionMap);
  };

  const start = async () => {
    try {
      const initialRows = await listBriefs();
      if (!active) return;
      applyRows(initialRows);

      const cleanup = await subscribeBriefs(
        (rows) => {
          applyRows(rows);
        },
        (message) => {
          if (!active) return;
          onError(message);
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
          : 'Failed to load orders from Supabase briefs table.'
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
