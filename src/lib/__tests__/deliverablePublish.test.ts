import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();

vi.mock('../supabase', () => ({
  requireSupabase: () => ({
    rpc: rpcMock,
  }),
}));

import { adminPublishDelivery } from '../supabaseWorkflow';

describe('adminPublishDelivery', () => {
  beforeEach(() => {
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({
      data: { id: 'deliv-1', notes: '' },
      error: null,
    });
  });

  it('sends an empty string instead of null for p_notes when notes are omitted, null, or whitespace', async () => {
    await adminPublishDelivery({
      briefId: 'brief-1',
      name: 'Color Separation.jpg',
      storagePath: 'briefs/brief-1/deliverables/file.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 12345,
      notes: null,
    });

    expect(rpcMock).toHaveBeenCalledWith('admin_publish_delivery', {
      p_brief_id: 'brief-1',
      p_name: 'Color Separation.jpg',
      p_storage_path: 'briefs/brief-1/deliverables/file.jpg',
      p_content_type: 'image/jpeg',
      p_size_bytes: 12345,
      p_is_preview: false,
      p_notes: '',
      p_idempotency_key: null,
    });

    rpcMock.mockClear();

    await adminPublishDelivery({
      briefId: 'brief-1',
      name: 'Color Separation.jpg',
      storagePath: 'briefs/brief-1/deliverables/file.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 12345,
      notes: '   Final separation ready   ',
      publishForReview: true,
    });

    expect(rpcMock).toHaveBeenCalledWith('admin_publish_delivery', {
      p_brief_id: 'brief-1',
      p_name: 'Color Separation.jpg',
      p_storage_path: 'briefs/brief-1/deliverables/file.jpg',
      p_content_type: 'image/jpeg',
      p_size_bytes: 12345,
      p_is_preview: false,
      p_notes: 'Final separation ready',
      p_idempotency_key: null,
      p_publish_for_review: true,
    });
  });
});
