import React, { useState, useEffect, useRef } from 'react';
import {
  MessageSquare,
  Search,
  Send,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Paperclip,
  Download,
} from 'lucide-react';
import { Order } from '../types';
import { useOrders } from '../context/OrderContext';
import { useOrderMessages } from '../hooks/useOrderMessages';
import { STATUS_CONFIG } from '../lib/statusConfig';
import {
  extractSupabaseStorageLocation,
  isSafeDataPreviewUrl,
  isSafeExternalUrl,
  isValidReferenceStoragePath,
} from '../lib/validation';
import {
  STORAGE_BUCKET_BRIEF_REFERENCES,
  resolveAuthorizedReferenceFileUrl,
  triggerAuthorizedFileDownload,
} from '../lib/supabaseStorage';

interface ClientChatViewProps {
  onSelectOrder: (order: Order) => void;
  initialOrderId?: string;
}

export const ClientChatView: React.FC<ClientChatViewProps> = ({
  onSelectOrder,
  initialOrderId,
}) => {
  const { orders, resolveOrderCollection } = useOrders();
  const [selectedOrderId, setSelectedOrderId] = useState<string>(
    initialOrderId || (orders.length > 0 ? orders[0].id : '')
  );
  const [searchQuery, setSearchQuery] = useState('');
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialOrderId) {
      setSelectedOrderId(initialOrderId);
    } else if ((!selectedOrderId || !orders.some((o) => o.id === selectedOrderId)) && orders.length > 0) {
      setSelectedOrderId(orders[0].id);
    }
  }, [orders, selectedOrderId, initialOrderId]);

  const activeOrder = orders.find((o) => o.id === selectedOrderId);
  const parentCol = activeOrder ? resolveOrderCollection(activeOrder.id) : 'briefs';
  const { messages, loading: messagesLoading, sendMessage, markAllAsRead } =
    useOrderMessages(activeOrder?.id || null, parentCol, activeOrder?.sourceBriefId, activeOrder?.clientEmail);

  const [inputMessage, setInputMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (activeOrder && messages.some((m) => !m.readByAdmin)) {
      markAllAsRead();
    }
  }, [activeOrder, messages, markAllAsRead]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeOrder?.id]);

  const filteredOrders = orders.filter((o) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      o.orderNumber.toLowerCase().includes(q) ||
      o.clientName.toLowerCase().includes(q) ||
      o.designName.toLowerCase().includes(q)
    );
  });

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputMessage.trim() || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await sendMessage(inputMessage);
      setInputMessage('');
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-[560px] lg:h-[calc(100vh-140px)] bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col md:flex-row shadow-2xs">
      {/* Left Pane: Conversations List */}
      <div className="w-full md:w-80 lg:w-96 max-h-60 md:max-h-none md:h-full border-b md:border-b-0 md:border-r border-slate-200 flex flex-col bg-slate-50/70 shrink-0">
        <div className="p-4 border-b border-slate-200">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search conversations..."
              className="w-full pl-10 pr-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {filteredOrders.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No active order conversations.
            </div>
          ) : (
            filteredOrders.map((order) => {
              const isSelected = order.id === selectedOrderId;
              const statusConf = STATUS_CONFIG[order.status] || STATUS_CONFIG['Under Review'];
              return (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrderId(order.id)}
                  className={`p-4 cursor-pointer transition-all ${
                    isSelected
                      ? 'bg-emerald-50/70 border-l-4 border-emerald-600'
                      : 'hover:bg-slate-100/70'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                    <span className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                      {order.orderNumber}
                    </span>
                    <span className="text-xs text-slate-500">
                      {new Date(order.updatedAt).toLocaleDateString([], {
                        month: 'short',
                        day: 'numeric',
                      })}
                    </span>
                  </div>

                  <div className="text-sm font-bold text-slate-900 truncate">
                    {order.designName}
                  </div>
                  <div className="text-xs text-slate-600 truncate mt-0.5">
                    {order.clientName} · {order.clientEmail}
                  </div>

                  <div className="mt-2.5 flex items-center justify-between text-xs">
                    <span
                      className={`px-2 py-0.5 rounded-md border font-semibold ${statusConf.textColor} ${statusConf.bgColor} ${statusConf.borderColor}`}
                    >
                      {order.status}
                    </span>
                    <span className="text-slate-500 font-medium">
                      {order.artworkComplexity || order.turnaroundUrgency || 'Brief'}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Active Chat Room */}
      {activeOrder ? (
        <div className="flex-1 flex flex-col bg-white min-h-0">
          <div className="p-4 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold text-sm font-mono shrink-0 shadow-2xs">
                {activeOrder.orderNumber.replace('PRA-', '')}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900 truncate">
                    {activeOrder.designName}
                  </h3>
                  <span className="text-slate-300">·</span>
                  <span className="text-sm text-emerald-800 font-mono font-bold">
                    {activeOrder.orderNumber}
                  </span>
                </div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  Client: {activeOrder.clientName} ({activeOrder.clientEmail})
                  {activeOrder.artworkComplexity ? ` · ${activeOrder.artworkComplexity}` : ''}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => onSelectOrder(activeOrder)}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors shadow-2xs cursor-pointer"
              >
                <FileText className="w-4 h-4 text-emerald-600" />
                <span>Open Full Brief</span>
              </button>
            </div>
          </div>

          <div className="flex-1 p-5 sm:p-6 overflow-y-auto space-y-4 bg-slate-50/50">
            <div className="p-4 bg-white border border-slate-200 rounded-2xl text-xs space-y-2 max-w-lg mx-auto text-slate-700 shadow-2xs">
              <div className="flex items-center justify-between text-xs text-slate-500 border-b border-slate-100 pb-2">
                <span className="font-bold text-slate-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Brief Recorded</span>
                </span>
                <span>{new Date(activeOrder.createdAt).toLocaleDateString()}</span>
              </div>
              <p className="text-sm text-slate-800 leading-relaxed pt-1">
                <span className="font-bold text-emerald-800">{activeOrder.clientName}</span> —{' '}
                <span className="text-slate-900 font-bold">{activeOrder.designName}</span>
                {activeOrder.numberOfItems !== undefined ? ` (${activeOrder.numberOfItems} items)` : ''}
              </p>
              <div className="text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
                {activeOrder.artworkComplexity && (
                  <span>
                    Complexity:{' '}
                    <span className="font-medium text-slate-700">{activeOrder.artworkComplexity}</span>
                  </span>
                )}
                {activeOrder.turnaroundUrgency && (
                  <span>
                    Delivery:{' '}
                    <span className="font-medium text-slate-700">{activeOrder.turnaroundUrgency}</span>
                  </span>
                )}
              </div>
            </div>

            {messagesLoading ? (
              <div className="py-12 text-center text-sm text-slate-500">Loading conversation...</div>
            ) : messages.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500 space-y-2">
                <MessageSquare className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="font-medium text-slate-700">No messages exchanged on this artwork brief yet.</p>
                <p className="text-xs text-slate-500">
                  Send an artwork update, spec question, or proof notification below.
                </p>
              </div>
            ) : (
              messages.map((m) => {
                const isAdmin = m.senderRole === 'admin';
                const parsedDate = new Date(m.createdAt);
                const formattedTime = Number.isNaN(parsedDate.getTime())
                  ? ''
                  : parsedDate.toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                const hasAttachments = Array.isArray(m.attachments) && m.attachments.length > 0;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col max-w-[85%] sm:max-w-[70%] ${
                      isAdmin ? 'ml-auto items-end' : 'mr-auto items-start'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 mb-1">
                      <span className={`font-bold ${isAdmin ? 'text-emerald-800' : 'text-slate-700'}`}>
                        {isAdmin ? 'Studio Pre-Press Admin' : m.senderName}
                      </span>
                      {formattedTime && (
                        <>
                          <span>·</span>
                          <span>{formattedTime}</span>
                        </>
                      )}
                    </div>
                    <div
                      className={`p-4 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap shadow-2xs space-y-2 ${
                        isAdmin
                          ? 'bg-emerald-600 text-white rounded-tr-xs'
                          : 'bg-white text-slate-900 border border-slate-200 rounded-tl-xs'
                      }`}
                    >
                      {m.content ? (
                        <div>{m.content}</div>
                      ) : !hasAttachments ? (
                        <div className={isAdmin ? 'text-emerald-100 italic text-xs' : 'text-slate-400 italic text-xs'}>
                          (Empty message)
                        </div>
                      ) : null}
                      {hasAttachments && (
                        <div className="space-y-1 pt-1">
                          {m.attachments!.map((att, idx) => {
                            const canDownloadAtt =
                              (att.url &&
                                (isSafeExternalUrl(att.url) ||
                                  isSafeDataPreviewUrl(att.url) ||
                                  Boolean(extractSupabaseStorageLocation(att.url)))) ||
                              isValidReferenceStoragePath(att.storagePath);
                            return canDownloadAtt ? (
                              <button
                                key={`${m.id}_att_${idx}`}
                                type="button"
                                onClick={async () => {
                                  try {
                                    const resolved = await resolveAuthorizedReferenceFileUrl(
                                      {
                                        name: att.name,
                                        url: att.url,
                                        storagePath: att.storagePath,
                                      },
                                      {
                                        defaultBucket: STORAGE_BUCKET_BRIEF_REFERENCES,
                                        download: true,
                                      }
                                    );
                                    await triggerAuthorizedFileDownload(resolved, att.name);
                                  } catch {
                                    // ignore silent failure; user sees unchanged state
                                  }
                                }}
                                className={`flex items-center gap-1.5 text-xs underline cursor-pointer text-left ${
                                  isAdmin ? 'text-emerald-50 hover:text-white' : 'text-emerald-700 hover:text-emerald-800'
                                }`}
                              >
                                <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{att.name}</span>
                                <Download className="w-3 h-3 shrink-0" />
                              </button>
                            ) : (
                              <div
                                key={`${m.id}_att_${idx}`}
                                className="flex items-center gap-1.5 text-xs opacity-90"
                              >
                                <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{att.name}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>

          {sendError && (
            <div className="px-5 py-2 bg-rose-50 border-t border-rose-200 text-xs text-rose-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{sendError}</span>
            </div>
          )}

          <div className="px-5 py-2.5 bg-white border-t border-slate-200 flex items-center gap-2 overflow-x-auto text-xs">
            <span className="text-slate-500 shrink-0 font-semibold">Quick Replies:</span>
            <button
              type="button"
              onClick={() =>
                setInputMessage(
                  'Brief received! We have begun examining the artwork separations and underbase choking.'
                )
              }
              className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 whitespace-nowrap font-medium cursor-pointer"
            >
              Brief Confirmed
            </button>
            <button
              type="button"
              onClick={() =>
                setInputMessage(
                  'Please provide the original Adobe Illustrator (.AI) or vector (.EPS) file to ensure clean film output.'
                )
              }
              className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 whitespace-nowrap font-medium cursor-pointer"
            >
              Request Vector Art
            </button>
            <button
              type="button"
              onClick={() =>
                setInputMessage(
                  'Deliverable proof has been uploaded! Please review the files in your order portal.'
                )
              }
              className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 whitespace-nowrap font-medium cursor-pointer"
            >
              Proof Ready
            </button>
          </div>

          <form onSubmit={handleSend} className="p-3.5 bg-white border-t border-slate-200 flex items-center gap-3">
            <input
              type="text"
              value={inputMessage}
              onChange={(e) => setInputMessage(e.target.value)}
              placeholder={`Send message to ${activeOrder.clientName}...`}
              className="flex-1 px-4 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white focus:ring-2 focus:ring-emerald-500/20"
            />
            <button
              type="submit"
              disabled={sending || !inputMessage.trim()}
              className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors disabled:opacity-50 shadow-xs cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>Send</span>
            </button>
          </form>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center p-12 text-center text-sm text-slate-500">
          Select an artwork order to open client messaging.
        </div>
      )}
    </div>
  );
};
