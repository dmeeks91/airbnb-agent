import type {
  CoachTurn,
  GuestThread,
  HouseRule,
  Property,
  ReviewOutcome,
  ThreadMessage,
  VoiceProfile,
} from '../types/cohost.ts';
import { sanitizeDraftOutput } from './draftSanitizer.ts';
import { recalculateDiscountAlert } from './payoutHelpers.ts';
import { filterActiveRules } from './ruleFilters.ts';

const TOPIC_STOPWORDS = new Set([
  'and',
  'the',
  'for',
  'out',
  'off',
  'are',
  'our',
  'all',
  'any',
  'can',
  'has',
  'was',
  'not',
  'but',
  'use',
  'per',
  'new',
  'add',
  'how',
  'who',
  'why',
  'get',
  'set',
  'let',
  'too',
  'one',
  'two',
  'day',
  'via',
  'with',
  'from',
  'this',
  'that',
  'into',
  'over',
  'when',
  'what',
  'your',
  'info',
  'note',
  'notes',
  'rule',
  'rules',
  'policy',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/wi-fi/g, 'wifi')
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);
}

function ruleMatchesQuestion(topic: string, questionTokens: readonly string[]): boolean {
  const topicKeywords = tokenize(topic).filter((word) => !TOPIC_STOPWORDS.has(word));
  return topicKeywords.some((kw) =>
    questionTokens.some(
      (qWord) =>
        qWord === kw ||
        qWord === `${kw}s` ||
        kw === `${qWord}s` ||
        (kw.length >= 4 && qWord.startsWith(kw)) ||
        (qWord.length >= 4 && kw.startsWith(qWord)),
    ),
  );
}

function resolveSignOff(property: Property, voiceProfile: VoiceProfile): string {
  if (property.signOffOverride && property.signOffOverride.trim()) {
    return property.signOffOverride.trim();
  }
  if (voiceProfile.signOffMode === 'none') {
    return '';
  }
  return voiceProfile.signOffText.trim();
}

/**
 * Deterministic grounded fallback used in local mode or when the Express backend is unreachable
 * (for example, offline dev or isolated component tests). Enforces the same inquiry
 * Access & Arrival redaction and private nightly floor guardrails as the server.
 */
export function buildLocalFallbackCoachTurn(params: {
  property: Property;
  thread: GuestThread;
  messages: readonly ThreadMessage[];
  rules: readonly HouseRule[];
  voiceProfile: VoiceProfile;
  instruction?: string;
  referenceDate?: Date;
}): CoachTurn {
  const { property, thread, messages, rules, voiceProfile, instruction, referenceDate } = params;
  const activeRules = filterActiveRules(rules, referenceDate).filter((rule) =>
    thread.stage === 'inquiry' ? rule.category !== 'Access & Arrival' : true,
  );

  const unansweredGuestMessages = messages.filter((m) => m.sender === 'guest' && m.unanswered);
  const latestSource =
    unansweredGuestMessages.length > 0
      ? unansweredGuestMessages.map((m) => m.body).join(' ')
      : thread.lastPreview;

  const questionTokens = tokenize(`${latestSource} ${instruction ?? ''}`);
  const matchedSnippets: string[] = [];

  for (const rule of activeRules) {
    if (ruleMatchesQuestion(rule.topic, questionTokens)) {
      matchedSnippets.push(rule.value);
    }
  }

  const firstName = thread.guestName.split(/\s+/)[0] || 'there';
  const signOff = resolveSignOff(property, voiceProfile);
  const liveDiscountAlert = thread.discountAlert
    ? recalculateDiscountAlert(thread.discountAlert, property.pricing)
    : null;

  let bodyParagraph: string;
  let note: string;

  if (liveDiscountAlert && liveDiscountAlert.triggersWarning) {
    const cleanInstruction = instruction?.trim();
    if (cleanInstruction) {
      bodyParagraph = `Hi ${firstName}, thanks for reaching out about ${property.name}. We cannot accept the $${liveDiscountAlert.offeredAmount} offer, and based on your note (${cleanInstruction}), we can keep our standard rate while making arrival as smooth as possible for your group.`;
      note = 'Applied your coaching note while protecting your private nightly floor.';
    } else {
      bodyParagraph = `Hi ${firstName}, thanks for your interest in ${property.name}. We are not able to match $${liveDiscountAlert.offeredAmount} for those ${liveDiscountAlert.nights} nights, though we would be glad to host you at our listed rate and check on complimentary 1:00 PM early check-in if our turnover allows.`;
      note = 'Offer falls below your private net floor. Draft holds firm without revealing your floor.';
    }
  } else if (matchedSnippets.length > 0) {
    const combinedFacts = matchedSnippets.slice(0, 2).join(' ');
    bodyParagraph = instruction?.trim()
      ? `Hi ${firstName}, ${combinedFacts} Also, ${instruction.trim()}`
      : `Hi ${firstName}, ${combinedFacts} Let us know if anything else comes up before arrival.`;
    note =
      thread.stage === 'inquiry'
        ? `Grounded in ${matchedSnippets.length} active non-access rule(s). Access & Arrival details withheld until booking is confirmed.`
        : `Grounded in ${matchedSnippets.length} active House Details rule(s) for ${property.name}.`;
  } else {
    bodyParagraph = instruction?.trim()
      ? `Hi ${firstName}, thanks for the message. ${instruction.trim()} Let us know if you need anything else.`
      : `Hi ${firstName}, thanks for checking in about ${property.name}. We are happy to help with your stay and will follow up with any extra details you need.`;
    note = `Drafted using ${property.name} voice guardrails.`;
  }

  const fullDraft = sanitizeDraftOutput(
    signOff ? `${bodyParagraph}\n\n${signOff}` : bodyParagraph,
  );

  return {
    id: `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    sender: 'agent',
    text: instruction?.trim()
      ? 'Updated the draft based on your coaching note.'
      : `Here is a grounded reply for ${thread.guestName}.`,
    note,
    draft: fullDraft,
    originalDraft: fullDraft,
    editedByUser: false,
    createdAt: new Date().toISOString(),
  };
}

export function buildLocalFallbackReview(params: {
  property: Property;
  thread: GuestThread;
  messages?: readonly ThreadMessage[];
  outcome: ReviewOutcome;
  tags: readonly string[];
  hostNote?: string;
  instruction?: string;
  priorReviewDraft?: string;
}): { publicReview: string; privateFeedback: string | null; coachNote: string } {
  const {
    property,
    thread,
    messages = [],
    outcome,
    tags,
    hostNote,
    instruction,
    priorReviewDraft,
  } = params;
  const guestName = thread.guestName.trim() || 'Guest';
  const cleanNote = hostNote?.trim() ?? '';
  const cleanInstruction = instruction?.trim() ?? '';
  const hasTag = (tag: string) => tags.includes(tag);

  const guestText = messages
    .filter((m) => m.sender === 'guest')
    .map((m) => m.body)
    .join(' ')
    .toLowerCase();
  const mentionsFamily = /\b(family|kids|children|parents|mom|dad|wife|husband|relatives)\b/.test(
    guestText,
  );
  const groupMatch = thread.guestCount?.match(/(\d+)/);
  const groupCount = groupMatch ? Number.parseInt(groupMatch[1], 10) : 1;
  const isGroupStay = mentionsFamily || groupCount > 1;
  const guestSubject = mentionsFamily
    ? `${guestName} and their family`
    : isGroupStay
      ? `${guestName} and their group`
      : guestName;
  const guestPronoun = isGroupStay ? 'They' : 'They';

  const messageCount = messages.filter((m) => m.sender !== 'system').length;
  const contextParts: string[] = [];
  if (messageCount > 0) {
    contextParts.push(`${messageCount} thread message${messageCount === 1 ? '' : 's'}`);
  }
  if (mentionsFamily) {
    contextParts.push('family trip');
  } else if (thread.guestCount) {
    contextParts.push(thread.guestCount);
  }

  if (cleanInstruction && priorReviewDraft?.trim()) {
    const base = priorReviewDraft.trim();
    const lowerInst = cleanInstruction.toLowerCase();
    let adjusted = base;
    if (lowerInst.includes('shorter') || lowerInst.includes('concise')) {
      const firstTwo = base
        .split(/(?<=[.!?])\s+/)
        .slice(0, 2)
        .join(' ');
      adjusted = `${firstTwo} Happy to host ${isGroupStay ? 'them' : guestName} again.`;
    } else if (lowerInst.includes('family') && !base.toLowerCase().includes('family')) {
      adjusted = base.replace(guestName, `${guestName} and their family`);
    } else {
      const sentence = cleanInstruction.endsWith('.')
        ? cleanInstruction
        : `${cleanInstruction}.`;
      adjusted = `${base} ${sentence}`;
    }
    return {
      publicReview: sanitizeDraftOutput(adjusted),
      privateFeedback:
        outcome === 'great'
          ? null
          : sanitizeDraftOutput(
              cleanNote ||
                'Thanks for staying with us. Just a quick note for future stays to double-check the checkout instructions.',
            ),
      coachNote: `Updated draft with your instruction: "${cleanInstruction}"`,
    };
  }

  const baseCoachNote =
    contextParts.length > 0
      ? `Grounded in ${contextParts.join(' and ')}.`
      : `Drafted from stay details for ${property.name}.`;

  if (outcome === 'great') {
    const parts: string[] = [`${guestSubject} were great guests at ${property.name}.`];
    if (hasTag('Great communication') || messageCount > 0) {
      parts.push('Communication was easy from booking through checkout.');
    }
    if (cleanNote) {
      parts.push(cleanNote.endsWith('.') ? cleanNote : `${cleanNote}.`);
    } else if (hasTag('Clean & tidy')) {
      parts.push(`${guestPronoun} left the place clean and tidy.`);
    } else if (hasTag('Followed house rules')) {
      parts.push(`${guestPronoun} followed all house rules.`);
    }
    parts.push('Happy to host them again anytime.');
    return {
      publicReview: sanitizeDraftOutput(parts.join(' ')),
      privateFeedback: null,
      coachNote: baseCoachNote,
    };
  }

  if (outcome === 'minor') {
    const parts: string[] = [
      `${guestSubject} communicated well and seemed to enjoy their stay at ${property.name}.`,
    ];
    if (hasTag('Extra cleaning needed') || hasTag('Late checkout')) {
      parts.push('A few checkout items needed extra attention, though overall things went smoothly.');
    } else {
      parts.push('There were a couple of minor items at checkout, but overall they were polite guests.');
    }
    const privateNote =
      cleanNote ||
      'Thanks for staying with us. Just a quick note for future stays to double-check the checkout instructions before heading out.';
    return {
      publicReview: sanitizeDraftOutput(parts.join(' ')),
      privateFeedback: sanitizeDraftOutput(privateNote),
      coachNote: baseCoachNote,
    };
  }

  const publicParts: string[] = [
    `Unfortunately this stay at ${property.name} was not a good fit.`,
  ];
  if (hasTag('Extra cleaning needed')) {
    publicParts.push('Checkout required significant extra cleaning.');
  }
  if (hasTag('Late checkout')) {
    publicParts.push('Checkout timing was not respected.');
  }
  if (!hasTag('Extra cleaning needed') && !hasTag('Late checkout')) {
    publicParts.push('House rules were not followed during the stay.');
  }
  const privateAvoid =
    cleanNote ||
    'Leaving the home in that condition created extra turnaround work for our team.';
  return {
    publicReview: sanitizeDraftOutput(publicParts.join(' ')),
    privateFeedback: sanitizeDraftOutput(privateAvoid),
    coachNote: baseCoachNote,
  };
}
