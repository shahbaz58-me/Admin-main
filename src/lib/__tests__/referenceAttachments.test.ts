import { describe, expect, it } from 'vitest';
import { mapReferenceFiles } from '../orderMapper';
import {
  STORAGE_BUCKET_BRIEF_REFERENCES,
  STORAGE_BUCKET_ORDER_FILES,
  buildReferenceStorageCandidates,
} from '../supabaseStorage';
import {
  extractSupabaseStorageLocation,
  isImageFile,
  isSafeDataPreviewUrl,
  isValidReferenceStoragePath,
} from '../validation';

describe('Reference Artwork Attachment Mapping & Storage Resolution', () => {
  it('accepts client reference storage paths containing spaces, client-uid folders, and client-uploads', () => {
    expect(
      isValidReferenceStoragePath('8e8a4e26-3b7d-4e54-91a3-1e11a65392fb/For print-03.svg')
    ).toBe(true);
    expect(
      isValidReferenceStoragePath('briefs/brief_123/references/1764876_For print-03.svg')
    ).toBe(true);
    expect(
      isValidReferenceStoragePath('11111111-2222-4333-8444-555555555555/client-uploads/For print-03.svg')
    ).toBe(true);
    expect(isValidReferenceStoragePath('/brief-references/uid/For print-03.svg')).toBe(true);

    // Blocks traversal, URIs, and query injection
    expect(isValidReferenceStoragePath('briefs/../etc/passwd')).toBe(false);
    expect(isValidReferenceStoragePath('javascript:alert(1)')).toBe(false);
    expect(isValidReferenceStoragePath('https://example.com/a.svg')).toBe(false);
    expect(isValidReferenceStoragePath('uid/file.svg?token=abc')).toBe(false);
  });

  it('extracts bucket and decoded storagePath from Supabase storage URLs and URIs', () => {
    expect(
      extractSupabaseStorageLocation(
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/public/brief-references/uid_1/For%20print-03.svg'
      )
    ).toEqual({
      bucket: 'brief-references',
      storagePath: 'uid_1/For print-03.svg',
    });

    expect(
      extractSupabaseStorageLocation(
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/order-files/b1/client-uploads/For%20print-03.svg?token=expired'
      )
    ).toEqual({
      bucket: 'order-files',
      storagePath: 'b1/client-uploads/For print-03.svg',
    });

    expect(extractSupabaseStorageLocation('supabase://brief-references/uid_1/For print-03.svg')).toEqual({
      bucket: 'brief-references',
      storagePath: 'uid_1/For print-03.svg',
    });

    expect(extractSupabaseStorageLocation('https://example.com/files/logo.svg')).toBeNull();
  });

  it('maps client reference objects with storagePath/path/bare-url/numeric-size cleanly', () => {
    const mapped = mapReferenceFiles([
      {
        name: 'For print-03.svg',
        path: '8e8a4e26-3b7d-4e54-91a3-1e11a65392fb/For print-03.svg',
        type: 'image/svg+xml',
        size: 14336,
      },
      {
        name: 'sketch.png',
        url: 'briefs/brief_1/references/sketch.png',
        contentType: 'image/png',
      },
      {
        url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/authenticated/brief-references/uid_2/crest%20v2.pdf',
      },
    ]);

    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toEqual({
      id: 'ref_1',
      name: 'For print-03.svg',
      url: '',
      storagePath: '8e8a4e26-3b7d-4e54-91a3-1e11a65392fb/For print-03.svg',
      fileType: 'image/svg+xml',
      fileSize: '14 KB',
    });
    expect(mapped[1]).toEqual({
      id: 'ref_2',
      name: 'sketch.png',
      url: '',
      storagePath: 'briefs/brief_1/references/sketch.png',
      fileType: 'image/png',
      fileSize: '',
    });
    expect(mapped[2]).toEqual({
      id: 'ref_3',
      name: 'crest v2.pdf',
      url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/authenticated/brief-references/uid_2/crest%20v2.pdf',
      storagePath: 'uid_2/crest v2.pdf',
      bucket: 'brief-references',
      fileType: 'Reference File',
      fileSize: '',
    });
    expect(isImageFile(mapped[0].name, mapped[0].fileType)).toBe(true);
  });

  it('builds ordered multi-bucket storage candidates and strips redundant bucket prefixes', () => {
    const candidates = buildReferenceStorageCandidates(
      {
        storagePath: 'brief-references/uid_1/For%20print-03.svg',
      },
      STORAGE_BUCKET_BRIEF_REFERENCES
    );

    expect(candidates[0]).toEqual({
      bucket: STORAGE_BUCKET_BRIEF_REFERENCES,
      storagePath: 'uid_1/For%20print-03.svg',
    });
    expect(candidates).toContainEqual({
      bucket: STORAGE_BUCKET_ORDER_FILES,
      storagePath: 'brief-references/uid_1/For print-03.svg',
    });
  });

  it('validates safe base64 image/pdf data preview URLs while rejecting html/script URIs', () => {
    expect(isSafeDataPreviewUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(true);
    expect(isSafeDataPreviewUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
  });
});
