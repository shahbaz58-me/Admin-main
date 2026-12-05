import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();

vi.mock('../supabase', () => ({
  requireSupabase: () => ({
    rpc: rpcMock,
  }),
}));

import {
  adminPublishDelivery,
  adminPublishDeliveryWithStageRecovery,
  isDeliveryWorkflowStageError,
} from '../supabaseWorkflow';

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

  it('detects Delivery unavailable at current workflow stage / P0001 errors', () => {
    expect(
      isDeliveryWorkflowStageError({
        message: 'Delivery unavailable at current workflow stage',
        code: 'P0001',
      })
    ).toBe(true);
    expect(isDeliveryWorkflowStageError(new Error('Delivery unavailable at current workflow stage · P0001'))).toBe(
      true
    );
    expect(isDeliveryWorkflowStageError({ message: 'Access denied', code: '42501' })).toBe(false);
  });

  it('advances Under Review or Payment Pending cleared orders to Order In Progress before publishing deliverables', async () => {
    rpcMock
      .mockResolvedValueOnce({ data: { id: 'brief-1', status: 'Order In Progress' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'deliv-1' }, error: null });

    const result = await adminPublishDeliveryWithStageRecovery(
      {
        briefId: 'brief-1',
        name: 'Capture.PNG',
        storagePath: 'briefs/brief-1/deliverables/capture.png',
        contentType: 'image/png',
        sizeBytes: 205824,
        notes: 'Final proof',
      },
      { status: 'Under Review', paymentStatus: 'Waived' }
    );

    expect(result.transitionedToInProgress).toBe(true);
    expect(rpcMock).toHaveBeenNthCalledWith(1, 'admin_start_order', { p_brief_id: 'brief-1' });
    expect(rpcMock).toHaveBeenNthCalledWith(2, 'admin_publish_delivery', expect.any(Object));
  });

  it('recovers automatically when admin_publish_delivery throws P0001 workflow stage error on a paid non-completed order', async () => {
    rpcMock
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'Delivery unavailable at current workflow stage', code: 'P0001' },
      })
      .mockResolvedValueOnce({ data: { id: 'brief-1', status: 'Order In Progress' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'deliv-2' }, error: null });

    const result = await adminPublishDeliveryWithStageRecovery(
      {
        briefId: 'brief-1',
        name: 'Capture.PNG',
        storagePath: 'briefs/brief-1/deliverables/capture.png',
        contentType: 'image/png',
        sizeBytes: 205824,
      },
      { status: 'Order Delivered', paymentStatus: 'Paid' }
    );

    expect(result.transitionedToInProgress).toBe(true);
    expect(result.data).toEqual({ id: 'deliv-2' });
    expect(rpcMock).toHaveBeenNthCalledWith(1, 'admin_publish_delivery', expect.any(Object));
    expect(rpcMock).toHaveBeenNthCalledWith(2, 'admin_start_order', { p_brief_id: 'brief-1' });
    expect(rpcMock).toHaveBeenNthCalledWith(3, 'admin_publish_delivery', expect.any(Object));
  });

  it('never bypasses payment verification or completed order lock', async () => {
    await expect(
      adminPublishDeliveryWithStageRecovery(
        {
          briefId: 'brief-1',
          name: 'Capture.PNG',
          storagePath: 'briefs/brief-1/deliverables/capture.png',
          contentType: 'image/png',
          sizeBytes: 205824,
        },
        { status: 'Under Review', paymentStatus: 'Pending Payment' }
      )
    ).rejects.toThrow(/Payment must be verified or waived/);

    await expect(
      adminPublishDeliveryWithStageRecovery(
        {
          briefId: 'brief-1',
          name: 'Capture.PNG',
          storagePath: 'briefs/brief-1/deliverables/capture.png',
          contentType: 'image/png',
          sizeBytes: 205824,
        },
        { status: 'Completed', paymentStatus: 'Paid' }
      )
    ).rejects.toThrow(/completed and locked/i);

    expect(rpcMock).not.toHaveBeenCalled();
  });
});
