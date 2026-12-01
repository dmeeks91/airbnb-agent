import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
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
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const runGeneration = useCallback(
    async (
      nextOutcome: ReviewOutcome,
      nextTags: string[],
      nextNote: string,
    ): Promise<void> => {
      if (!thread) {
        return;
      }
      setIsGenerating(true);
      setGenerateError(null);
      try {
        const result = await onGenerateReview({
          outcome: nextOutcome,
          tags: nextTags,
          hostNote: nextNote.trim() || undefined,
        });
        setPublicReview(result.publicReview);
        setPrivateFeedback(result.privateFeedback ?? '');
      } catch (error: unknown) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : 'Could not draft review. Tap Refresh Review Draft to try again.';
        setGenerateError(message);
      } finally {
        setIsGenerating(false);
      }
    },
    [onGenerateReview, thread],
  );

  useEffect(() => {
    if (!isOpen || !thread) {
      return;
    }
    const initialOutcome: ReviewOutcome = 'great';
    const initialTags = ['Clean & tidy', 'Great communication'];
    setOutcome(initialOutcome);
    setSelectedTags(initialTags);
    setHostNote('');
    setCopied(false);
    setGenerateError(null);
    void runGeneration(initialOutcome, initialTags, '');
  }, [isOpen, thread?.id, runGeneration, thread]);

  if (!thread) {
    return null;
  }

  const subtitleParts = [
    thread.guestName,
    thread.stayDates ?? null,
    thread.nights ? `${thread.nights} nights` : null,
  ].filter((part): part is string => Boolean(part));

  const reviewTargetUrl =
    thread.reviewUrl ??
    thread.airbnbThreadUrl ??
    'https://www.airbnb.com/hosting/reviews';

  const handleOutcomeChange = (nextOutcome: ReviewOutcome) => {
    setOutcome(nextOutcome);
    void runGeneration(nextOutcome, selectedTags, hostNote);
  };

  const handleToggleTag = (tag: string) => {
    const nextTags = selectedTags.includes(tag)
      ? selectedTags.filter((item) => item !== tag)
      : [...selectedTags, tag];
    setSelectedTags(nextTags);
    void runGeneration(outcome, nextTags, hostNote);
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
          <input
            id="review-host-note"
            type="text"
            value={hostNote}
            onChange={(event) => setHostNote(event.target.value)}
            placeholder="e.g. Stripped beds, or left wet towels on wood floor..."
            className="w-full px-3 py-2 bg-white border border-light-outline-variant rounded-md text-body-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-light-primary focus:ring-2 focus:ring-light-primary/20"
          />
        </div>

        <button
          type="button"
          disabled={isGenerating}
          onClick={() => void runGeneration(outcome, selectedTags, hostNote)}
          className="w-full min-h-[38px] px-3 py-1.5 rounded-md bg-light-primary-container border border-light-outline-variant text-light-on-surface font-label text-label-md font-semibold flex items-center justify-center gap-1.5 hover:bg-slate-200/70 disabled:opacity-50 transition"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${isGenerating ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{isGenerating ? 'Drafting review...' : 'Refresh Review Draft'}</span>
        </button>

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
