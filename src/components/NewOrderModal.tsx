import React, { useEffect, useState } from 'react';
import { X, Plus, AlertCircle, Send, RotateCcw } from 'lucide-react';
import { useOrders } from '../context/OrderContext';
import { supabase } from '../lib/supabase';
import {
  ARTWORK_COMPLEXITY_OPTIONS,
  TURNAROUND_OPTIONS,
  isValidEmail,
  isValidHttpsUrl,
  validateNumberOfRevisions,
  validateQuoteAmount,
} from '../lib/validation';
import { sendBriefInvitationEmail } from '../lib/emailjs';

interface NewOrderModalProps {
  onClose: () => void;
  onSuccess: (orderId: string) => void;
}

export const NewOrderModal: React.FC<NewOrderModalProps> = ({ onClose, onSuccess }) => {
  const { createOrder, recordEmailDispatchStatus } = useOrders();

  // 1. Client Information (All strictly empty by default)
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');

  // 2. Custom Artwork Brief Fields (All strictly empty / unselected by default)
  const [designName, setDesignName] = useState(''); // Brief Title
  const [briefInstructions, setBriefInstructions] = useState(''); // Brief Description
  const [numberOfItems, setNumberOfItems] = useState('');
  const [artworkComplexity, setArtworkComplexity] = useState(''); // Basic, Medium, Premium
  const [turnaroundUrgency, setTurnaroundUrgency] = useState(''); // Delivery Time
  const [numberOfRevisions, setNumberOfRevisions] = useState('');
  const [quoteAmount, setQuoteAmount] = useState(''); // USD
  const [paymentLink, setPaymentLink] = useState(''); // Custom Payment Link

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [createdOrderId, setCreatedOrderId] = useState<string | null>(null);
  const [emailRetrying, setEmailRetrying] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !emailRetrying) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, submitting, emailRetrying]);

  const handleSendEmailInvite = async (
    orderId: string,
    email: string,
    name: string,
    title: string,
    amount: string,
    link: string,
    statusLabel?: string
  ) => {
    setEmailError(null);
    setEmailRetrying(true);
    try {
      const { data: sessionData } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const idToken = sessionData.session?.access_token;
      if (!idToken) {
        throw new Error('Authentication session expired. Please sign in again to send emails.');
      }

      const parsedAmount = Number(amount) || 0;
      const cleanLink = link.trim();
      const resolvedStatus =
        statusLabel || (parsedAmount > 0 || Boolean(cleanLink) ? 'Payment Pending' : 'Under Review');

      const dispatchResult = await sendBriefInvitationEmail({
        orderId,
        clientEmail: email.trim().toLowerCase(),
        clientName: name.trim(),
        designName: title.trim(),
        quoteAmount: parsedAmount,
        paymentLink: cleanLink,
        status: resolvedStatus,
        idToken,
      });

      if (dispatchResult.sent) {
        await recordEmailDispatchStatus(orderId, {
          emailSent: true,
          emailSentAt: dispatchResult.sentAt,
        });
        onSuccess(orderId);
        return;
      }

      const notice =
        dispatchResult.error ||
        dispatchResult.reason ||
        'Automated email dispatch is not configured on this host.';
      await recordEmailDispatchStatus(orderId, {
        emailSent: false,
        emailDeliveryError: notice,
      });
      setEmailError(notice);
      setCreatedOrderId(orderId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to deliver invitation email.';
      await recordEmailDispatchStatus(orderId, {
        emailSent: false,
        emailDeliveryError: msg,
      });
      setEmailError(msg);
      setCreatedOrderId(orderId);
    } finally {
      setEmailRetrying(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || emailRetrying) return;

    setErrorMsg(null);
    setEmailError(null);

    const cleanEmail = clientEmail.trim().toLowerCase();
    if (cleanEmail !== clientEmail) {
      setClientEmail(cleanEmail);
    }
    const cleanName = clientName.trim();
    const cleanTitle = designName.trim();
    const cleanDesc = briefInstructions.trim();
    const cleanLink = paymentLink.trim();

    // Prevent duplicate order creation if the order was already saved and only email failed
    if (createdOrderId) {
      await handleSendEmailInvite(createdOrderId, cleanEmail, cleanName, cleanTitle, quoteAmount, cleanLink);
      return;
    }

    // Validation
    if (!cleanName || !cleanEmail || !cleanTitle || !cleanDesc) {
      setErrorMsg('Please fill in all required fields (Client Name, Email, Brief Title, and Description).');
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      setErrorMsg('Please enter a valid Client Email address.');
      return;
    }
    if (!numberOfItems || !Number.isInteger(Number(numberOfItems)) || Number(numberOfItems) < 1) {
      setErrorMsg('Number of Items must be a whole number of at least 1.');
      return;
    }
    if (!artworkComplexity) {
      setErrorMsg('Please select an Artwork Complexity level.');
      return;
    }
    if (!turnaroundUrgency) {
      setErrorMsg('Please select a Delivery Time.');
      return;
    }
    const revCheck = validateNumberOfRevisions(numberOfRevisions);
    if (revCheck.valid === false) {
      setErrorMsg(revCheck.error);
      return;
    }
    const quoteCheck = validateQuoteAmount(quoteAmount);
    if (quoteCheck.valid === false) {
      setErrorMsg(quoteCheck.error);
      return;
    }
    if (cleanLink && !isValidHttpsUrl(cleanLink)) {
      setErrorMsg('Custom Payment Link must be a valid verified HTTPS URL.');
      return;
    }

    const hasQuoteOrLink = quoteCheck.value > 0 || Boolean(cleanLink);
    const initialPaymentStatus = hasQuoteOrLink ? 'Pending Payment' : 'Unquoted';
    const initialStatus = hasQuoteOrLink ? 'Payment Pending' : 'Under Review';

    setSubmitting(true);
    try {
      const orderId = await createOrder({
        clientName: cleanName,
        clientEmail: cleanEmail,
        designName: cleanTitle,
        turnaroundUrgency,
        numberOfItems: Number(numberOfItems),
        artworkComplexity,
        numberOfRevisions: revCheck.value ?? undefined,
        briefInstructions: cleanDesc,
        quoteAmount: quoteCheck.value,
        currency: 'USD',
        paymentLink: cleanLink,
        paymentStatus: initialPaymentStatus,
        status: initialStatus,
        referenceFiles: [],
        deliverables: [],
      });

      await handleSendEmailInvite(
        orderId,
        cleanEmail,
        cleanName,
        cleanTitle,
        String(quoteCheck.value),
        cleanLink,
        initialStatus
      );
    } catch (err) {
      console.error(err);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create brief.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/50 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-brief-modal-title"
    >
      <div className="relative w-full max-w-2xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="p-5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div>
            <h2 id="new-brief-modal-title" className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-5 h-5 text-emerald-600 stroke-[2.5]" />
              <span>Record New Artwork Brief / Intake</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Create a clean professional brief, assign payment in USD, and dispatch client invitation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting || emailRetrying}
            aria-label="Close modal"
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6 overflow-y-auto flex-1 text-sm">
          {errorMsg && (
            <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {emailError && (
            <div className="p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <div className="font-semibold text-xs uppercase tracking-wider text-amber-800">
                    Brief Saved — Email Delivery Warning
                  </div>
                  <p className="text-xs mt-1 leading-relaxed">{emailError}</p>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-1 border-t border-amber-200/60">
                <button
                  type="button"
                  onClick={() =>
                    createdOrderId &&
                    handleSendEmailInvite(
                      createdOrderId,
                      clientEmail.trim().toLowerCase(),
                      clientName.trim(),
                      designName.trim(),
                      quoteAmount,
                      paymentLink.trim()
                    )
                  }
                  disabled={emailRetrying}
                  className="px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${emailRetrying ? 'animate-spin' : ''}`} />
                  <span>{emailRetrying ? 'Retrying Email...' : 'Retry Email Dispatch'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => createdOrderId && onSuccess(createdOrderId)}
                  className="px-3 py-1.5 text-xs font-semibold bg-white border border-amber-300 text-amber-800 hover:bg-amber-100/50 rounded-lg transition-colors cursor-pointer"
                >
                  Continue to Briefs Board
                </button>
              </div>
            </div>
          )}

          {/* Section 1: Client Information */}
          <div className="space-y-3.5">
            <h3 className="font-bold text-xs uppercase tracking-wider text-emerald-800 pb-1 border-b border-slate-100">
              1. Client Information
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Client Full Name *
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(createdOrderId)}
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder=""
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Client Email Address *
                </label>
                <input
                  type="email"
                  required
                  disabled={Boolean(createdOrderId)}
                  value={clientEmail}
                  onChange={(e) => setClientEmail(e.target.value)}
                  onBlur={(e) => setClientEmail(e.target.value.trim().toLowerCase())}
                  placeholder=""
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 font-mono shadow-2xs disabled:bg-slate-50"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Custom Artwork Brief Fields */}
          <div className="space-y-3.5">
            <h3 className="font-bold text-xs uppercase tracking-wider text-emerald-800 pb-1 border-b border-slate-100">
              2. Artwork &amp; Specification Details
            </h3>

            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Brief Title *
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(createdOrderId)}
                  value={designName}
                  onChange={(e) => setDesignName(e.target.value)}
                  placeholder=""
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Brief Description *
                </label>
                <textarea
                  required
                  rows={3}
                  disabled={Boolean(createdOrderId)}
                  value={briefInstructions}
                  onChange={(e) => setBriefInstructions(e.target.value)}
                  placeholder=""
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs disabled:bg-slate-50"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Number of Items *
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    required
                    disabled={Boolean(createdOrderId)}
                    value={numberOfItems}
                    onChange={(e) => setNumberOfItems(e.target.value)}
                    placeholder=""
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs font-mono disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Artwork Complexity *
                  </label>
                  <select
                    required
                    disabled={Boolean(createdOrderId)}
                    value={artworkComplexity}
                    onChange={(e) => setArtworkComplexity(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs cursor-pointer disabled:bg-slate-50"
                  >
                    <option value="">Select...</option>
                    {ARTWORK_COMPLEXITY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Delivery Time *
                  </label>
                  <select
                    required
                    disabled={Boolean(createdOrderId)}
                    value={turnaroundUrgency}
                    onChange={(e) => setTurnaroundUrgency(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs cursor-pointer disabled:bg-slate-50"
                  >
                    <option value="">Select...</option>
                    {TURNAROUND_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Number of Revisions
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    disabled={Boolean(createdOrderId)}
                    value={numberOfRevisions}
                    onChange={(e) => setNumberOfRevisions(e.target.value)}
                    placeholder=""
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs font-mono disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Payment Amount (USD) *
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-2 text-slate-400 font-mono font-semibold">$</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      disabled={Boolean(createdOrderId)}
                      value={quoteAmount}
                      onChange={(e) => setQuoteAmount(e.target.value)}
                      placeholder=""
                      className="w-full pl-8 pr-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs font-mono disabled:bg-slate-50"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Custom Payment Link (HTTPS URL)
                </label>
                <input
                  type="url"
                  disabled={Boolean(createdOrderId)}
                  value={paymentLink}
                  onChange={(e) => setPaymentLink(e.target.value)}
                  placeholder=""
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 font-mono shadow-2xs disabled:bg-slate-50"
                />
              </div>
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 leading-relaxed">
            <strong>Workflow Notice:</strong> Creating this brief records it in Supabase under status{' '}
            <strong>
              {(Number(quoteAmount) || 0) > 0 || paymentLink.trim()
                ? 'Payment Pending'
                : 'Under Review'}
            </strong>
            , links it directly to the client&apos;s lowercase email for their <strong>Your Orders</strong> dashboard, saves payment in USD, and dispatches client notification.
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting || emailRetrying}
              className="px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            {!createdOrderId && (
              <button
                type="submit"
                disabled={submitting || emailRetrying}
                className="px-5 py-2.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Send className={`w-4 h-4 ${submitting ? 'animate-bounce' : ''}`} />
                <span>{submitting ? 'Creating Brief...' : 'Create & Send Brief'}</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
