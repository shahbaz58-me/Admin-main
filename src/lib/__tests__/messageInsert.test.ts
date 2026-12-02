import { beforeEach, describe, expect, it } from 'vitest';
import {
  insertMessageWithKindFallback,
  resetCachedMessageKindForTests,
  type InsertMessageOptions,
} from '../supabaseWorkflow';

function createMockSupabaseClient(
  handler: (payload: Record<string, unknown>) => {
    data: Record<string, unknown> | null;
    error: Record<string, unknown> | null;
  }
) {
  const insertedPayloads: Record<string, unknown>[] = [];
  const client = {
    from: (_table: string) => ({
      insert: (payload: Record<string, unknown>) => {
        insertedPayloads.push(payload);
        return {
          select: (_cols: string) => ({
            single: async () => handler(payload),
          }),
        };
      },
    }),
  };

  return {
    client: client as unknown as InsertMessageOptions['client'],
    insertedPayloads,
  };
}

describe('insertMessageWithKindFallback', () => {
  beforeEach(() => {
    resetCachedMessageKindForTests();
  });

  it('omits kind by default so PostgreSQL uses the column DEFAULT value', async () => {
    const { client, insertedPayloads } = createMockSupabaseClient((payload) => ({
      data: { id: 'msg-1', ...payload, kind: 'message', created_at: '2026-12-02T00:00:00Z' },
      error: null,
    }));

    const result = await insertMessageWithKindFallback(
      {
        brief_id: 'brief-1',
        sender_id: 'admin-1',
        sender_role: 'admin',
        content: 'Hello client',
      },
      { client }
    );

    expect(insertedPayloads).toHaveLength(1);
    expect('kind' in insertedPayloads[0]).toBe(false);
    expect(result.kind).toBe('message');
  });

  it('falls back to observed or standard kind values on 23514 messages_kind_check and caches the working kind', async () => {
    const { client, insertedPayloads } = createMockSupabaseClient((payload) => {
      if (payload.kind === 'message') {
        return {
          data: { id: 'msg-2', ...payload, created_at: '2026-12-02T00:00:00Z' },
          error: null,
        };
      }
      return {
        data: null,
        error: {
          code: '23514',
          message: 'new row for relation "messages" violates check constraint "messages_kind_check"',
        },
      };
    });

    const first = await insertMessageWithKindFallback(
      {
        brief_id: 'brief-1',
        sender_id: 'admin-1',
        sender_role: 'admin',
        content: 'First message',
      },
      { client }
    );

    expect(first.kind).toBe('message');
    expect(insertedPayloads.map((p) => p.kind)).toEqual([undefined, 'message']);

    await insertMessageWithKindFallback(
      {
        brief_id: 'brief-1',
        sender_id: 'admin-1',
        sender_role: 'admin',
        content: 'Second message',
      },
      { client }
    );

    expect(insertedPayloads[2].kind).toBe('message');
    expect(insertedPayloads).toHaveLength(3);
  });

  it('prioritizes observed non-system kinds from existing messages when default fails check constraint', async () => {
    const { client, insertedPayloads } = createMockSupabaseClient((payload) => {
      if (payload.kind === 'client_note') {
        return {
          data: { id: 'msg-3', ...payload, created_at: '2026-12-02T00:00:00Z' },
          error: null,
        };
      }
      return {
        data: null,
        error: {
          code: '23514',
          message: 'new row for relation "messages" violates check constraint "messages_kind_check"',
        },
      };
    });

    const result = await insertMessageWithKindFallback(
      {
        brief_id: 'brief-1',
        sender_id: 'admin-1',
        sender_role: 'admin',
        content: 'Follow-up',
      },
      { client, observedKinds: ['system', 'client_note'] }
    );

    expect(result.kind).toBe('client_note');
    expect(insertedPayloads.map((p) => p.kind)).toEqual([undefined, 'client_note']);
  });

  it('rethrows non-constraint errors immediately without retrying', async () => {
    const { client, insertedPayloads } = createMockSupabaseClient(() => ({
      data: null,
      error: {
        code: '42501',
        message: 'new row violates row-level security policy for table "messages"',
      },
    }));

    await expect(
      insertMessageWithKindFallback(
        {
          brief_id: 'brief-1',
          sender_id: 'admin-1',
          sender_role: 'admin',
          content: 'Blocked by RLS',
        },
        { client }
      )
    ).rejects.toMatchObject({ code: '42501' });

    expect(insertedPayloads).toHaveLength(1);
  });
});
