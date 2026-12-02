import type { ActivityLogEntry, DeliverableFile } from '../types';

export function buildDeliverableSummaries(deliverables: DeliverableFile[]) {
  return deliverables.map((file) => ({
    id: file.id,
    name: file.name,
    version: file.version,
    fileType: file.fileType,
    fileSize: file.fileSize,
    uploadedAt: file.uploadedAt,
    notes: file.notes,
  }));
}

/** Only client-safe activity fields are written into public brief metadata. */
export function sanitizeActivityHistoryForClient(history: ActivityLogEntry[] | undefined): ActivityLogEntry[] {
  if (!Array.isArray(history)) return [];
  return history
    .filter((entry) => entry && (entry.actorRole === 'admin' || entry.actorRole === 'client' || entry.actorRole === 'system'))
    .map((entry) => ({
      id: String(entry.id || ''),
      ...(entry.eventKey ? { eventKey: String(entry.eventKey) } : {}),
      action: String(entry.action || '').slice(0, 120),
      details: String(entry.details || '').slice(0, 1000),
      actorRole: entry.actorRole,
      ...(entry.actorEmail ? { actorEmail: String(entry.actorEmail).slice(0, 128) } : {}),
      timestamp: String(entry.timestamp || new Date().toISOString()),
    }));
}
