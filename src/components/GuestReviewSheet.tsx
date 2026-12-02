import {
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  MessageSquareText,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  DraftReviewResponse,
  GuestThread,
  Property,
  ReviewOutcome,
} from '../types/cohost.ts';
import { BottomSheet } from './ui/BottomSheet.tsx';

const REVIEW_TAGS = [
  'Clean & tidy',
  'Great communication',
  'Followed house rules',
  'Extra cleaning needed',
  'Late checkout',
] as const;

export interface GuestReviewSheetProps {
  isOpen: boolean;
  property: Property;
  thread: GuestThread | null;
  onClose: () => void;
  onGenerateReview: (params: {
    outcome: ReviewOutcome;
    tags: string[];
    hostNote?: string;
    instruction?: string;
    priorReviewDraft?: string;
    priorPrivateFeedback?: string | null;
  }) => Promise<DraftReviewResponse>;
  onMarkReviewed: (status: 'reviewed' | 'dismissed') => Promise<void>;
}

export function GuestReviewSheet({
  isOpen,
  property,
  thread,
  onClose,
  onGenerateReview,
  onMarkReviewed,
}: GuestReviewSheetProps) {
  const [outcome, setOutcome] = useState<ReviewOutcome>('great');
  const [selectedTags, setSelectedTags] = useState<string[]>([
    'Clean & tidy',
    'Great communication',
  ]);
  const [hostNote, setHostNote] = useState('');
  const [publicReview, setPublicReview] = useState('');
  const [privateFeedback, setPrivateFeedback] = useState('');
  const [coachNote, setCoachNote] = useState<string | null>(null);
  const [iterateInput, setIterateInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const onGenerateReviewRef = useRef(onGenerateReview);
  onGenerateReviewRef.current = onGenerateReview;
  const activeThreadIdRef = useRef(thread?.id ?? null);
  activeThreadIdRef.current = thread?.id ?? null;

  const runGeneration = useCallback(
    async (params: {
      nextOutcome: ReviewOutcome;
      nextTags: string[];
      nextNote: string;
      instruction?: string;
      priorDraft?: string;
      priorPrivate?: string;
    }): Promise<void> => {
      if (!activeThreadIdRef.current) {
        return;
      }
      setIsGenerating(true);
      setGenerateError(null);
      try {
        const result = await onGenerateReviewRef.current({
          outcome: params.nextOutcome,
          tags: params.nextTags,
          hostNote: params.nextNote.trim() || undefined,
          instruction: params.instruction?.trim() || undefined,
          priorReviewDraft: params.priorDraft?.trim() || undefined,
          priorPrivateFeedback: params.priorPrivate?.trim() || null,
        });
        setPublicReview(result.publicReview);
        setPrivateFeedback(result.privateFeedback ?? '');
        setCoachNote(result.coachNote);
      } catch (error: unknown) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : 'Could not draft review. Try again in a moment.';
        setGenerateError(message);
      } finally {
        setIsGenerating(false);
      }
    },
    [],
  );

  const threadId = thread?.id ?? null;

  useEffect(() => {
    if (!isOpen || !threadId) {
      return;
    }
    const initialOutcome: ReviewOutcome = 'great';
    const initialTags = ['Clean & tidy', 'Great communication'];
    setOutcome(initialOutcome);
    setSelectedTags(initialTags);
    setHostNote('');
    setIterateInput('');
    setCoachNote(null);
    setCopied(false);
    setGenerateError(null);
    void runGeneration({
      nextOutcome: initialOutcome,
      nextTags: initialTags,
      nextNote: '',
    });
  }, [isOpen, threadId, runGeneration]);

  if (!thread) {
    return null;
  }

  const subtitleParts = [
    thread.guestName,
    thread.stayDates ?? null,
    thread.guestCount ?? (thread.nights ? `${thread.nights} nights` : null),
  ].filter((part): part is string => Boolean(part));

  const reviewTargetUrl =
    thread.reviewUrl ??
    thread.airbnbThreadUrl ??
    'https://www.airbnb.com/hosting/reviews';

  const handleOutcomeChange = (nextOutcome: ReviewOutcome) => {
    setOutcome(nextOutcome);
    void runGeneration({
      nextOutcome,
      nextTags: selectedTags,
      nextNote: hostNote,
    });
  };

  const handleToggleTag = (tag: string) => {
    const nextTags = selectedTags.includes(tag)
      ? selectedTags.filter((item) => item !== tag)
      : [...selectedTags, tag];
    setSelectedTags(nextTags);
    void runGeneration({
      nextOutcome: outcome,
      nextTags,
      nextNote: hostNote,
    });
  };

  const handleIterateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = iterateInput.trim();
    if (!trimmed || isGenerating) {
      return;
    }
    setIterateInput('');
    await runGeneration({
      nextOutcome: outcome,
      nextTags: selectedTags,
      nextNote: hostNote,
      instruction: trimmed,
      priorDraft: publicReview,
      priorPrivate: privateFeedback,
    });
  };

  const handleQuickIterate = (instruction: string) => {
    if (isGenerating) {
      return;
    }
    void runGeneration({
      nextOutcome: outcome,
      nextTags: selectedTags,
      nextNote: hostNote,
      instruction,
      priorDraft: publicReview,
      priorPrivate: privateFeedback,
    });
  };

  const handleCopyAndOpen = async () => {
    const textToCopy = publicReview.trim();
    if (!textToCopy) {
      return;
    }
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts; still open Airbnb
    }
    window.open(reviewTargetUrl, '_blank', 'noopener,noreferrer');
  };

  const handleMarkReviewed = async () => {
    if (isSaving) {
      return;
    }
    setIsSaving(true);
    try {
      await onMarkReviewed('reviewed');
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      title="Draft Guest Review"
      subtitle={`${property.name} · ${subtitleParts.join(' · ')}`}
      onClose={() => {
        if (!isSaving) {
          onClose();
        }
      }}
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-1.5">
          <span className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold">
            How was the stay?
          </span>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { value: 'great', label: 'Great stay' },
                { value: 'minor', label: 'Minor issues' },
                { value: 'avoid', label: 'Would not host' },
              ] as const
            ).map((option) => {
              const active = outcome === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handleOutcomeChange(option.value)}
                  className={`min-h-[38px] px-2 py-1.5 rounded-md border font-label text-[12px] font-semibold transition ${
                    active
                      ? 'bg-light-primary text-white border-light-primary'
                      : 'bg-white text-light-secondary border-light-outline-variant hover:bg-stone-50'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold">
            Quick observations
          </span>
          <div className="flex flex-wrap gap-1.5">
            {REVIEW_TAGS.map((tag) => {
              const active = selectedTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleToggleTag(tag)}
                  aria-pressed={active}
                  className={`px-2.5 py-1 rounded-full border text-[12px] font-label font-medium transition ${
                    active
                      ? 'bg-success-surface text-success border-green-300'
                      : 'bg-white text-light-secondary border-light-outline-variant hover:bg-stone-50'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="review-host-note"
            className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold"
          >
            Checkout or cleaner note (optional)
          </label>
          <div className="flex items-center gap-2">
            <input
              id="review-host-note"
              type="text"
              value={hostNote}
              onChange={(event) => setHostNote(event.target.value)}
              placeholder="e.g. Stripped beds, or left wet towels on wood floor..."
              className="flex-1 px-3 py-2 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
            />
            <button
              type="button"
              disabled={isGenerating}
              onClick={() =>
                void runGeneration({
                  nextOutcome: outcome,
                  nextTags: selectedTags,
                  nextNote: hostNote,
                })
              }
              aria-label="Refresh review draft"
              title="Refresh review draft"
              className="w-9 h-9 rounded-md bg-light-primary-container border border-light-outline-variant text-light-on-surface flex items-center justify-center shrink-0 hover:bg-slate-200/70 disabled:opacity-50 transition"
            >
              <RefreshCw
                className={`w-4 h-4 ${isGenerating ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {coachNote && (
          <div className="px-3 py-2 rounded-md bg-light-primary-container border border-light-outline-variant text-[12px] text-light-secondary flex items-start gap-2">
            <MessageSquareText
              className="w-4 h-4 text-light-primary shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <span>{coachNote}</span>
          </div>
        )}

        {generateError && (
          <p className="text-body-sm text-warning bg-warning-surface border border-amber-300 rounded-md px-3 py-2">
            {generateError}
          </p>
        )}

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="review-public-textarea"
              className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold"
            >
              Public review draft
            </label>
            <span className="text-[11px] text-light-secondary">Editable</span>
          </div>
          <textarea
            id="review-public-textarea"
            rows={4}
            value={publicReview}
            onChange={(event) => setPublicReview(event.target.value)}
            placeholder="Your public guest review draft..."
            className="w-full p-3 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 leading-relaxed focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
          />
        </div>

        {(outcome !== 'great' || privateFeedback.trim().length > 0) && (
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="review-private-textarea"
              className="font-label text-label-sm uppercase tracking-wider text-warning font-semibold"
            >
              Private note to guest (optional)
            </label>
            <textarea
              id="review-private-textarea"
              rows={2}
              value={privateFeedback}
              onChange={(event) => setPrivateFeedback(event.target.value)}
              placeholder="Optional private feedback for Airbnb..."
              className="w-full p-2.5 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
            />
          </div>
        )}

        <form onSubmit={(event) => void handleIterateSubmit(event)} className="flex flex-col gap-1.5">
          <label
            htmlFor="review-iterate-input"
            className="font-label text-label-sm uppercase tracking-wider text-light-secondary font-semibold"
          >
            Iterate with Co-Host
          </label>
          <div className="flex items-center gap-2">
            <input
              id="review-iterate-input"
              type="text"
              value={iterateInput}
              onChange={(event) => setIterateInput(event.target.value)}
              placeholder="e.g. Mention they stayed with family, or make it shorter..."
              className="flex-1 px-3 py-2 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
            />
            <button
              type="submit"
              disabled={iterateInput.trim().length === 0 || isGenerating}
              aria-label="Refine review draft"
              className="w-9 h-9 rounded-md bg-light-primary text-white flex items-center justify-center shrink-0 hover:opacity-95 disabled:opacity-40 transition"
            >
              <ArrowUp className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {['Make it shorter', 'Mention family stay'].map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={isGenerating}
                onClick={() => handleQuickIterate(chip)}
                className="px-2 py-0.5 rounded-md bg-white border border-light-outline-variant text-[11px] font-label text-light-secondary hover:bg-stone-50 disabled:opacity-40 transition"
              >
                {chip}
              </button>
            ))}
          </div>
        </form>

        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            disabled={publicReview.trim().length === 0 || isGenerating}
            onClick={() => void handleCopyAndOpen()}
            className="w-full min-h-[42px] px-4 py-2 rounded-md bg-light-primary text-white font-label text-label-md font-semibold flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-40 transition"
          >
            {copied ? (
              <Check className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied! Opening Airbnb...' : 'Copy & Open Airbnb Review'}</span>
            <ExternalLink className="w-3.5 h-3.5 opacity-80" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleMarkReviewed()}
            className="w-full min-h-[38px] px-4 py-1.5 rounded-md bg-white border border-light-outline-variant text-light-on-surface hover:bg-stone-50 font-label text-label-md font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 transition"
          >
            <Check className="w-4 h-4 text-success" aria-hidden="true" />
            <span>Mark as Reviewed</span>
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
