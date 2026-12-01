import { Router, type RequestHandler } from 'express';
import type {
  ActiveCoachSession,
  CoachTurn,
  CoachTurnResponse,
  DraftReviewResponse,
  ReviewOutcome,
} from '../../types/cohost.ts';
import {
  buildLocalFallbackCoachTurn,
  buildLocalFallbackReview,
} from '../../utils/localDraftFallback.ts';
import {
  generateDraftWithVertex,
  generateReviewWithVertex,
  isVertexConfigured,
} from '../config/vertex.ts';
import { requireHostAuth, type HostAuthRequest } from '../middleware/requireHostAuth.ts';
import {
  buildCoachPrompt,
  buildReviewPrompt,
  sanitizeDraftOutput,
} from '../services/promptBuilder.ts';
import {
  getServerRepository,
  type CohostServerRepository,
} from '../services/serverRepository.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export interface CoachRoutesDeps {
  repository?: CohostServerRepository;
  authMiddleware?: RequestHandler;
}

export function createCoachRouter(deps: CoachRoutesDeps = {}): Router {
  const router = Router();
  const resolveRepo = () => deps.repository ?? getServerRepository();
  const auth = deps.authMiddleware ?? requireHostAuth;

  router.post('/coach/turn', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const body: unknown = req.body;
      if (!isRecord(body)) {
        res.status(400).json({ error: 'Invalid request body' });
        return;
      }

      const propertyId = typeof body.propertyId === 'string' ? body.propertyId.trim() : '';
      const threadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
      const instruction =
        typeof body.instruction === 'string' ? body.instruction.trim() : undefined;

      if (!propertyId || !threadId) {
        res.status(400).json({ error: 'propertyId and threadId are required' });
        return;
      }

      const [property, thread, rules, messages, voiceProfile] = await Promise.all([
        repo.getProperty(propertyId),
        repo.getThread(propertyId, threadId),
        repo.getPropertyRules(propertyId),
        repo.listThreadMessages(propertyId, threadId),
        repo.getVoiceProfile(),
      ]);

      if (!property || !thread) {
        res.status(404).json({ error: 'Property or thread not found' });
        return;
      }

      const priorTurns = thread.activeCoachSession?.turns ?? [];
      const nextTurns: CoachTurn[] = [...priorTurns];
      if (instruction) {
        nextTurns.push({
          id: `turn-host-${Date.now()}`,
          sender: 'host',
          text: instruction,
          note: null,
          draft: null,
          editedByUser: false,
          createdAt: new Date().toISOString(),
        });
      }

      const prompt = buildCoachPrompt({
        property,
        thread,
        messages,
        rules,
        voiceProfile,
        priorTurns,
        hostInstruction: instruction,
      });

      let agentTurn: CoachTurn;
      let source: 'vertex' | 'local_fallback' = 'local_fallback';

      const vertexOutput = await generateDraftWithVertex({
        systemInstruction: prompt.systemInstruction,
        userPrompt: prompt.userPrompt,
      });

      const allowLocalStub =
        process.env.NODE_ENV !== 'production' && !isVertexConfigured();

      if (vertexOutput) {
        const sanitizedDraft = sanitizeDraftOutput(vertexOutput.draftReply);
        agentTurn = {
          id: `turn-agent-${Date.now()}`,
          sender: 'agent',
          text: vertexOutput.agentComment,
          note: vertexOutput.coachNote || null,
          draft: sanitizedDraft,
          originalDraft: sanitizedDraft,
          editedByUser: false,
          createdAt: new Date().toISOString(),
        };
        source = 'vertex';
      } else if (allowLocalStub) {
        agentTurn = buildLocalFallbackCoachTurn({
          property,
          thread,
          messages,
          rules,
          voiceProfile,
          instruction,
        });
      } else {
        console.error('[coach/turn] Vertex AI unavailable or returned an empty response');
        res.status(502).json({
          error: 'AI drafting is temporarily unavailable. Please tap Retry in a moment.',
        });
        return;
      }

      const nextSession: ActiveCoachSession = {
        turns: [...nextTurns, agentTurn],
        hasNewGuestMessageSinceEdit: false,
      };

      await repo.setCoachSession(propertyId, threadId, nextSession);

      const responsePayload: CoachTurnResponse = {
        turn: agentTurn,
        session: nextSession,
        source,
      };
      res.json(responsePayload);
    } catch (error) {
      console.error('[coach/turn] Failed to generate draft:', error);
      const message = error instanceof Error ? error.message : 'Failed to generate draft';
      res.status(500).json({ error: message });
    }
  });

  router.post('/coach/review', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const body: unknown = req.body;
      if (!isRecord(body)) {
        res.status(400).json({ error: 'Invalid request body' });
        return;
      }

      const propertyId = typeof body.propertyId === 'string' ? body.propertyId.trim() : '';
      const threadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
      const rawOutcome = body.outcome;
      const outcome: ReviewOutcome =
        rawOutcome === 'minor' || rawOutcome === 'avoid' ? rawOutcome : 'great';
      const tags = Array.isArray(body.tags)
        ? body.tags.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
      const hostNote = typeof body.hostNote === 'string' ? body.hostNote.trim() : undefined;
      const instruction =
        typeof body.instruction === 'string' ? body.instruction.trim() : undefined;
      const priorReviewDraft =
        typeof body.priorReviewDraft === 'string' ? body.priorReviewDraft.trim() : undefined;
      const priorPrivateFeedback =
        typeof body.priorPrivateFeedback === 'string' ? body.priorPrivateFeedback.trim() : null;

      if (!propertyId || !threadId) {
        res.status(400).json({ error: 'propertyId and threadId are required' });
        return;
      }

      const [property, thread, messages, voiceProfile] = await Promise.all([
        repo.getProperty(propertyId),
        repo.getThread(propertyId, threadId),
        repo.listThreadMessages(propertyId, threadId),
        repo.getVoiceProfile(),
      ]);

      if (!property || !thread) {
        res.status(404).json({ error: 'Property or thread not found' });
        return;
      }

      const prompt = buildReviewPrompt({
        property,
        thread,
        messages,
        voiceProfile,
        outcome,
        tags,
        hostNote,
        instruction,
        priorReviewDraft,
        priorPrivateFeedback,
      });

      const vertexOutput = await generateReviewWithVertex({
        systemInstruction: prompt.systemInstruction,
        userPrompt: prompt.userPrompt,
      });

      const allowLocalStub =
        process.env.NODE_ENV !== 'production' && !isVertexConfigured();

      if (vertexOutput) {
        const payload: DraftReviewResponse = {
          publicReview: sanitizeDraftOutput(vertexOutput.publicReview),
          privateFeedback: vertexOutput.privateFeedback
            ? sanitizeDraftOutput(vertexOutput.privateFeedback)
            : null,
          coachNote: vertexOutput.coachNote || null,
          source: 'vertex',
        };
        res.json(payload);
        return;
      }

      if (allowLocalStub) {
        const fallback = buildLocalFallbackReview({
          property,
          thread,
          messages,
          outcome,
          tags,
          hostNote,
          instruction,
          priorReviewDraft,
        });
        const payload: DraftReviewResponse = {
          publicReview: fallback.publicReview,
          privateFeedback: fallback.privateFeedback,
          coachNote: fallback.coachNote,
          source: 'local_fallback',
        };
        res.json(payload);
        return;
      }

      console.error('[coach/review] Vertex AI unavailable or returned an empty response');
      res.status(502).json({
        error: 'AI review drafting is temporarily unavailable. Please try again in a moment.',
      });
    } catch (error) {
      console.error('[coach/review] Failed to generate review:', error);
      const message = error instanceof Error ? error.message : 'Failed to generate review';
      res.status(500).json({ error: message });
    }
  });

  router.post('/threads/:id/reviewed', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const threadId = req.params.id;
      const body: unknown = req.body;
      const propertyId =
        isRecord(body) && typeof body.propertyId === 'string' ? body.propertyId.trim() : '';
      const status =
        isRecord(body) && body.status === 'dismissed' ? 'dismissed' : 'reviewed';

      if (!propertyId) {
        res.status(400).json({ error: 'propertyId is required' });
        return;
      }

      await repo.markThreadReviewed(propertyId, threadId, status);
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update review status';
      res.status(500).json({ error: message });
    }
  });

  router.post('/threads/:id/sent', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const threadId = req.params.id;
      const body: unknown = req.body;
      if (!isRecord(body)) {
        res.status(400).json({ error: 'Invalid request body' });
        return;
      }

      const propertyId = typeof body.propertyId === 'string' ? body.propertyId.trim() : '';
      const finalText = typeof body.finalText === 'string' ? body.finalText.trim() : '';
      const originalDraft =
        typeof body.originalDraft === 'string' ? body.originalDraft : null;
      const loggedManually = Boolean(body.loggedManually);
      const senderName =
        typeof body.senderName === 'string' && body.senderName.trim()
          ? body.senderName.trim()
          : (req.hostUser?.displayName ?? 'Host');

      if (!propertyId || !finalText) {
        res.status(400).json({ error: 'propertyId and finalText are required' });
        return;
      }

      await repo.markThreadSent(propertyId, threadId, {
        finalText,
        originalDraft,
        senderName,
        loggedManually,
      });

      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to mark sent';
      res.status(500).json({ error: message });
    }
  });

  router.post('/threads/:id/dismiss', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const threadId = req.params.id;
      const body: unknown = req.body;
      const propertyId =
        isRecord(body) && typeof body.propertyId === 'string' ? body.propertyId.trim() : '';

      if (!propertyId) {
        res.status(400).json({ error: 'propertyId is required' });
        return;
      }

      await repo.dismissThread(propertyId, threadId);
      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to dismiss thread';
      res.status(500).json({ error: message });
    }
  });

  router.delete('/threads/:id', auth, async (req: HostAuthRequest, res) => {
    try {
      const repo = resolveRepo();
      const threadId = req.params.id;
      const rawPropertyId = req.query.propertyId;
      const propertyId = typeof rawPropertyId === 'string' ? rawPropertyId.trim() : '';

      if (!propertyId) {
        res.status(400).json({ error: 'propertyId query parameter is required' });
        return;
      }

      const deleted = await repo.deleteThread(propertyId, threadId);
      if (!deleted) {
        res.status(404).json({ error: 'Thread not found' });
        return;
      }

      res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete thread';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
