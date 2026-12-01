import {
  ArrowLeft,
  CalendarCheck,
  CalendarX,
  ChevronDown,
  ChevronUp,
  Plus,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BottomSheet } from '../components/ui/BottomSheet.tsx';
import type { GuestThread, Property, ThreadMessage } from '../types/cohost.ts';
import { formatRelativeTime, formatShortClock } from '../utils/dateFormat.ts';
import { getPropertyTheme } from '../utils/propertyHelpers.ts';

export interface GuestThreadViewProps {
  property: Property;
  thread: GuestThread;
  messages: readonly ThreadMessage[];
  returnTarget: 'messages' | 'dialogue';
  onBack: () => void;
  onOpenDialogue: () => void;
  onOpenReview: () => void;
  onLogManualReply: (replyText: string) => Promise<void>;
  onDeleteThread: () => Promise<void>;
}

export function GuestThreadView({
  property,
  thread,
  messages,
  returnTarget,
  onBack,
  onOpenDialogue,
  onOpenReview,
  onLogManualReply,
  onDeleteThread,
}: GuestThreadViewProps) {
  const [expandedNotesMessageId, setExpandedNotesMessageId] = useState<string | null>(null);
  const [isManualReplyOpen, setIsManualReplyOpen] = useState(false);
  const [manualReplyText, setManualReplyText] = useState('');
  const [isSavingManual, setIsSavingManual] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [isDeletingThread, setIsDeletingThread] = useState(false);

  const theme = getPropertyTheme(property.code);
  const hasActiveDraft = Boolean(thread.activeCoachSession?.turns.length);

  const handleManualSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = manualReplyText.trim();
    if (!trimmed || isSavingManual) {
      return;
    }
    setIsSavingManual(true);
    try {
      await onLogManualReply(trimmed);
      setManualReplyText('');
      setIsManualReplyOpen(false);
    } finally {
      setIsSavingManual(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (isDeletingThread) {
      return;
    }
    setIsDeletingThread(true);
    try {
      await onDeleteThread();
      setIsDeleteConfirmOpen(false);
    } finally {
      setIsDeletingThread(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 pb-32">
      <header className="px-4 py-3 border-b border-light-outline-variant bg-light-surface sticky top-0 z-20 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label={returnTarget === 'dialogue' ? 'Back to Agent Dialogue' : 'Back to Messages'}
            className="w-9 h-9 rounded-full bg-light-surface-container-low border border-light-outline-variant flex items-center justify-center text-light-on-surface hover:bg-light-surface-container transition shrink-0"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="font-headline text-headline-sm text-light-on-surface leading-tight truncate">
              {thread.guestName}
              {thread.stayDates ? ` (${thread.stayDates})` : ''}
            </h1>
            <p className={`text-body-sm font-label font-semibold truncate ${theme.text}`}>
              {property.name} · Full Guest Thread
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIsDeleteConfirmOpen(true)}
          aria-label="Delete thread"
          className="w-9 h-9 rounded-full bg-white border border-light-outline-variant flex items-center justify-center text-light-secondary hover:text-red-700 hover:border-red-300 hover:bg-red-50 transition shrink-0"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" />
        </button>
      </header>

      <main className="px-4 py-3.5 flex flex-col gap-3.5 flex-1 min-w-0">
        <div className="text-center">
          <span className="inline-block px-3 py-1 rounded-full bg-light-surface-container text-light-secondary text-[11px] font-code">
            {thread.stage.toUpperCase()}
            {thread.stayDates ? ` · ${thread.stayDates}` : ''}
            {thread.nights ? ` (${thread.nights} nights)` : ''}
          </span>
        </div>

        {messages.map((msg) => {
          if (msg.sender === 'system') {
            const isCanceled = msg.systemEvent?.type === 'canceled';
            return (
              <div
                key={msg.id}
                className={`rounded-xl border px-3.5 py-2.5 flex items-start gap-2.5 ${
                  isCanceled
                    ? 'bg-light-surface-container-low border-light-outline-variant'
                    : 'bg-success-surface/60 border-green-200'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                    isCanceled
                      ? 'bg-light-surface-container text-light-outline'
                      : 'bg-success-surface text-success'
                  }`}
                >
                  {isCanceled ? (
                    <CalendarX className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <CalendarCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-label text-label-sm font-semibold ${
                        isCanceled ? 'text-light-on-surface' : 'text-success'
                      }`}
                    >
                      {isCanceled ? 'Reservation canceled' : 'Reservation confirmed'}
                    </span>
                    <span className="text-[11px] font-code text-light-secondary shrink-0">
                      {formatRelativeTime(msg.sentAt)} · {formatShortClock(msg.sentAt)}
                    </span>
                  </div>
                  <p className="text-body-sm text-light-secondary mt-0.5 break-words [overflow-wrap:anywhere]">
                    {msg.body}
                  </p>
                </div>
              </div>
            );
          }

          const isHost = msg.sender === 'host';
          const hasNotes = msg.archivedCoachNotes.length > 0;
          const isNotesExpanded = expandedNotesMessageId === msg.id;

          return (
            <div
              key={msg.id}
              className={`flex flex-col gap-1 max-w-[88%] min-w-0 ${isHost ? 'self-end' : 'self-start'}`}
            >
              <div
                className={`flex items-center gap-1.5 text-[11px] font-code text-light-secondary ${
                  isHost ? 'justify-end pr-1' : 'pl-1'
                }`}
              >
                <span className="font-medium text-light-on-surface">{msg.senderName}</span>
                <span>
                  {formatRelativeTime(msg.sentAt)} · {formatShortClock(msg.sentAt)}
                </span>
              </div>

              <div
                className={`p-3 rounded-2xl text-body-md whitespace-pre-line break-words [overflow-wrap:anywhere] ${
                  isHost
                    ? `${theme.bubbleBg} border ${theme.bubbleBorder} ${theme.bubbleText} rounded-tr-sm`
                    : msg.unanswered
                      ? `bg-white border-2 ${theme.cardBorder} text-light-on-surface rounded-tl-sm`
                      : 'bg-white border border-light-outline-variant text-light-on-surface rounded-tl-sm'
                }`}
              >
                {msg.body}
              </div>

              {hasNotes && (
                <div className={`min-w-0 ${isHost ? 'self-end' : 'self-start'}`}>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedNotesMessageId(isNotesExpanded ? null : msg.id)
                    }
                    aria-expanded={isNotesExpanded}
                    className="text-[11px] font-label font-semibold text-light-secondary hover:text-light-on-surface flex items-center gap-1 px-1 py-0.5"
                  >
                    <span>Coaching notes ({msg.archivedCoachNotes.length})</span>
                    {isNotesExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                  {isNotesExpanded && (
                    <ul className="mt-1 p-2.5 rounded-md bg-stone-100 border border-light-outline-variant text-[12px] text-slate-700 flex flex-col gap-1 break-words [overflow-wrap:anywhere]">
                      {msg.archivedCoachNotes.map((note, idx) => (
                        <li key={idx}>• {note}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </main>

      <div className="fixed bottom-0 left-0 right-0 max-w-[420px] mx-auto bg-white/95 backdrop-blur-sm border-t border-light-outline-variant p-3 flex flex-col gap-2 z-30">
        <button
          type="button"
          onClick={onOpenDialogue}
          className="w-full min-h-[42px] px-4 py-2 rounded-md bg-light-primary text-white font-label text-label-md font-semibold flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.99] transition"
        >
          <Sparkles className="w-4 h-4" aria-hidden="true" />
          <span>{hasActiveDraft ? 'Return to In-Progress Draft' : 'Open Agent Dialogue'}</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsManualReplyOpen(true)}
            className="flex-1 min-h-[38px] px-3 py-1.5 rounded-md bg-white border border-light-outline-variant text-light-on-surface hover:bg-stone-50 font-label text-label-md font-semibold flex items-center justify-center gap-1.5 transition"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Log manual reply</span>
          </button>

          {thread.stage !== 'inquiry' && thread.reservationStatus !== 'canceled' && (
            <button
              type="button"
              onClick={onOpenReview}
              className="min-h-[38px] px-3 py-1.5 rounded-md bg-white border border-light-outline-variant text-light-on-surface hover:bg-stone-50 font-label text-label-md font-semibold flex items-center justify-center gap-1.5 transition shrink-0"
            >
              <Star className="w-4 h-4 text-warning" aria-hidden="true" />
              <span>Draft Review</span>
            </button>
          )}
        </div>
      </div>

      <BottomSheet
        isOpen={isManualReplyOpen}
        title="Log Manual Reply"
        subtitle={`Record a reply sent natively in Airbnb for ${thread.guestName}`}
        onClose={() => setIsManualReplyOpen(false)}
      >
        <form onSubmit={(event) => void handleManualSubmit(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="manual-reply-textarea"
              className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold"
            >
              Message Sent to Guest
            </label>
            <textarea
              id="manual-reply-textarea"
              rows={4}
              value={manualReplyText}
              onChange={(event) => setManualReplyText(event.target.value)}
              placeholder="Paste or type what you replied on Airbnb..."
              className="w-full p-3 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
            />
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => setIsManualReplyOpen(false)}
              className="flex-1 min-h-[42px] rounded-md border border-light-outline-variant bg-white font-label text-label-md font-semibold text-light-secondary hover:bg-stone-50 transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={manualReplyText.trim().length === 0 || isSavingManual}
              className="flex-1 min-h-[42px] rounded-md bg-light-primary text-white font-label text-label-md font-semibold disabled:opacity-40 transition"
            >
              Save to Thread
            </button>
          </div>
        </form>
      </BottomSheet>

      <BottomSheet
        isOpen={isDeleteConfirmOpen}
        title="Delete this thread?"
        subtitle={`Removes ${thread.guestName} (${messages.length} ${messages.length === 1 ? 'message' : 'messages'}) from Guest Co-Host permanently.`}
        onClose={() => {
          if (!isDeletingThread) {
            setIsDeleteConfirmOpen(false);
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <p className="text-body-md text-light-secondary">
            Nothing is deleted or changed on Airbnb, and previously processed emails in this thread will not be re-added on future syncs.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={isDeletingThread}
              onClick={() => setIsDeleteConfirmOpen(false)}
              className="flex-1 min-h-[42px] rounded-md border border-light-outline-variant bg-white font-label text-label-md font-semibold text-light-secondary hover:bg-stone-50 disabled:opacity-40 transition"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isDeletingThread}
              onClick={() => void handleConfirmDelete()}
              className="flex-1 min-h-[42px] rounded-md bg-red-700 hover:bg-red-800 text-white font-label text-label-md font-semibold disabled:opacity-40 transition"
            >
              {isDeletingThread ? 'Deleting...' : 'Delete Thread'}
            </button>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
