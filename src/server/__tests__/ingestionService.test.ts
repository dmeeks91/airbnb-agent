import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSeedSnapshot } from '../../data/seedData.ts';
import {
  IngestionService,
  type IngestionPushPayload,
} from '../services/ingestionService.ts';
import { InMemoryServerRepository } from '../services/serverRepository.ts';

const FIXTURES_DIR = path.resolve(process.cwd(), 'src/server/__tests__/fixtures');

async function loadFixture(filename: string): Promise<Buffer> {
  return fs.readFile(path.join(FIXTURES_DIR, filename));
}

function createHarness() {
  const seed = createSeedSnapshot();
  // Start with empty threads/messages so ingestion tests assert exact ingested state
  const repo = new InMemoryServerRepository({
    ...seed,
    properties: seed.properties.map((p) => ({
      ...p,
      needsReplyCount: 0,
      flaggedCount: 0,
    })),
    threads: {
      'prop-coastal-loft': [],
      'prop-mountain-chalet': [],
    },
    messages: {},
    unmatchedEmails: [],
  });
  const alerts: IngestionPushPayload[] = [];
  const service = new IngestionService(repo, {
    sendAlert: async (payload) => {
      alerts.push(payload);
    },
  });
  return { repo, alerts, service };
}

describe('IngestionService (dual-inbox dedupe, co-host sync, pending merge, mid-session burst)', () => {
  it('enforces two-layer deduplication: Layer 1 (gmailMessageId) and Layer 2 (dual-inbox content fingerprint)', async () => {
    const { repo, alerts, service } = createHarness();
    const raw = await loadFixture('airbnb_digest_single_guest.eml');

    // First copy forwarded from primary host inbox
    const first = await service.processRawEmail(raw, 'gm-host-inbox-1');
    expect(first.outcome).toBe('guest_message_ingested');
    expect(first.pushSent).toBe(true);
    expect(alerts).toHaveLength(1);

    // Layer 1 duplicate: exact same gmailMessageId replayed by Pub/Sub
    const replaySameId = await service.processRawEmail(raw, 'gm-host-inbox-1');
    expect(replaySameId.outcome).toBe('deduped_by_gmail_id');
    expect(replaySameId.pushSent).toBe(false);
    expect(alerts).toHaveLength(1);

    // Layer 2 duplicate: identical Airbnb email forwarded from co-host inbox with DIFFERENT gmailMessageId
    const cohostCopy = await service.processRawEmail(raw, 'gm-cohost-inbox-99');
    expect(cohostCopy.outcome).toBe('deduped_by_fingerprint');
    expect(cohostCopy.pushSent).toBe(false);
    expect(alerts).toHaveLength(1);

    // Verify only 1 thread and 1 message bubble exist (zero duplicate bubbles)
    const threads = await repo.listAllThreads();
    expect(threads).toHaveLength(1);
    const messages = await repo.listThreadMessages(threads[0].propertyId, threads[0].id);
    expect(messages).toHaveLength(1);
  });

  it('auto-syncs co-host reply digests without triggering a push notification and clears unanswered state', async () => {
    const { repo, alerts, service } = createHarness();
    const raw = await loadFixture('airbnb_digest_guest_and_host.eml');

    const result = await service.processRawEmail(raw, 'gm-cohost-sync-1');
    expect(result.outcome).toBe('host_reply_synced');
    expect(result.pushSent).toBe(false);
    expect(alerts).toHaveLength(0);

    const threads = await repo.listAllThreads();
    expect(threads).toHaveLength(1);
    expect(threads[0].status).toBe('sent');
    expect(threads[0].unansweredCount).toBe(0);
    expect(threads[0].lastSentBy).toBe('Pat');

    const messages = await repo.listThreadMessages(threads[0].propertyId, threads[0].id);
    expect(messages).toHaveLength(2);
    expect(messages[0].sender).toBe('guest');
    expect(messages[1].sender).toBe('host');
    expect(messages.every((m) => m.unanswered === false)).toBe(true);
  });

  it('merges a follow-up digest into an existing pending reservation request thread and backfills airbnbThreadId', async () => {
    const { repo, service } = createHarness();
    const pendingRaw = await loadFixture('airbnb_pending_request.eml');

    const pendingResult = await service.processRawEmail(pendingRaw, 'gm-pending-1');
    expect(pendingResult.outcome).toBe('guest_message_ingested');
    const threadsAfterPending = await repo.listAllThreads();
    expect(threadsAfterPending).toHaveLength(1);
    expect(threadsAfterPending[0].airbnbThreadId).toBeNull();
    expect(threadsAfterPending[0].reservationCode).toBe('HMFAKE1234');
    expect(threadsAfterPending[0].stage).toBe('inquiry');

    // Follow-up digest arrives later with airbnbThreadId for the same guest/property/stay dates
    // (Using "October 22 - 26, 2026" vs "Oct 22 – 26, 2026" to verify date normalization too)
    const followupRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: cohost@example.com',
      'Subject: RE: Reservation for Maple Loft | Getaway + Monthly Discount, October 22 - 26, 2026',
      'Date: Sat, 10 Oct 2026 16:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'For your protection and safety, always communicate through Airbnb [https://www.airbnb.com/help].',
      '',
      'RILEY',
      'Booker',
      'We confirmed our flight times and will arrive right at 4 PM!',
      '',
      'Reply',
      '[https://www.airbnb.com/hosting/thread/77665544]',
      'Listing: https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const followupResult = await service.processRawEmail(followupRaw, 'gm-followup-1');
    expect(followupResult.outcome).toBe('guest_message_ingested');

    // Must merge into ONE thread and backfill airbnbThreadId + upgrade stage to confirmed
    const threadsAfterMerge = await repo.listAllThreads();
    expect(threadsAfterMerge).toHaveLength(1);
    expect(threadsAfterMerge[0].id).toBe(threadsAfterPending[0].id);
    expect(threadsAfterMerge[0].airbnbThreadId).toBe('77665544');
    expect(threadsAfterMerge[0].reservationCode).toBe('HMFAKE1234');
    expect(threadsAfterMerge[0].stage).toBe('confirmed');

    const messages = await repo.listThreadMessages(
      threadsAfterMerge[0].propertyId,
      threadsAfterMerge[0].id,
    );
    expect(messages).toHaveLength(2);
  });

  it('sets hasNewGuestMessageSinceEdit when a new message arrives mid-session without overwriting active draft edits', async () => {
    const { repo, service } = createHarness();
    const raw1 = await loadFixture('airbnb_digest_single_guest.eml');
    await service.processRawEmail(raw1, 'gm-burst-1');

    const [thread] = await repo.listAllThreads();
    await repo.setCoachSession(thread.propertyId, thread.id, {
      hasNewGuestMessageSinceEdit: false,
      turns: [
        {
          id: 'turn-1',
          sender: 'agent',
          text: 'Draft ready.',
          note: null,
          draft: 'Custom edited host draft in progress.',
          editedByUser: true,
          createdAt: '2026-11-20T05:10:00.000Z',
        },
      ],
    });

    const raw2 = [
      'From: Airbnb <automated@airbnb.com>',
      'To: cohost@example.com',
      'Subject: RE: Reservation for Maple Loft | Getaway + Monthly Discount, June 14 - 20, 2026',
      'Date: Sun, 20 Jun 2026 14:12:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'For your protection and safety, always communicate through Airbnb [https://www.airbnb.com/help].',
      '',
      'JORDAN',
      'Booker',
      'One more thing: we left a phone charger on the kitchen counter, could the cleaner set it aside?',
      '',
      'Reply',
      '[https://www.airbnb.com/hosting/thread/1000000001]',
    ].join('\r\n');

    const res2 = await service.processRawEmail(raw2, 'gm-burst-2');
    expect(res2.outcome).toBe('guest_message_ingested');

    const updated = await repo.getThread(thread.propertyId, thread.id);
    expect(updated?.activeCoachSession?.hasNewGuestMessageSinceEdit).toBe(true);
    expect(updated?.activeCoachSession?.turns[0]?.draft).toBe(
      'Custom edited host draft in progress.',
    );
    expect(updated?.unansweredCount).toBe(2);
  });

  it('flags below-floor discount offers, routes unmatched listings without auto-drafting, and ignores Airbnb noise', async () => {
    const { repo, alerts, service } = createHarness();

    // Noise emails produce zero threads and zero push alerts
    const noisePayout = await loadFixture('payout_noise.eml');
    const noiseReminder = await loadFixture('airbnb_reservation_reminder.eml');
    expect((await service.processRawEmail(noisePayout, 'gm-noise-1')).outcome).toBe(
      'ignored_noise',
    );
    expect((await service.processRawEmail(noiseReminder, 'gm-noise-2')).outcome).toBe(
      'ignored_noise',
    );
    expect(alerts).toHaveLength(0);

    // Unknown listing routes to unmatched queue (refuses to guess property)
    const unmatchedRaw = await loadFixture('inquiry_discount.eml');
    const unmatchedRes = await service.processRawEmail(unmatchedRaw, 'gm-unmatched-1');
    expect(unmatchedRes.outcome).toBe('unmatched');
    expect(repo.getSnapshot().unmatchedEmails).toHaveLength(1);
    expect(alerts).toHaveLength(1);

    // Discount offer matching Mountain Chalet flags the thread
    const chaletDiscountRaw = [
      'From: Alex Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Mountain Chalet, Dec 10 - 15, 2026',
      'Date: Tue, 20 Oct 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Hi! Would you accept $750 total for the 5 nights? Ready to book.',
      'https://www.airbnb.com/hosting/thread/444555666',
      'https://www.airbnb.com/rooms/900000000000000002',
    ].join('\r\n');

    const flaggedRes = await service.processRawEmail(chaletDiscountRaw, 'gm-discount-1');
    expect(flaggedRes.outcome).toBe('guest_message_ingested');
    if (flaggedRes.outcome === 'guest_message_ingested') {
      expect(flaggedRes.flaggedDiscount).toBe(true);
      const thread = await repo.getThread(flaggedRes.propertyId, flaggedRes.threadId);
      expect(thread?.status).toBe('flagged');
      expect(thread?.discountAlert?.triggersWarning).toBe(true);
    }
  });

  it('does NOT merge two trips by the same guest more than 14 days apart or with different Airbnb thread IDs', async () => {
    const { repo, service } = createHarness();

    const trip1Raw = [
      'From: Taylor Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Coastal Loft, Oct 10 - 12, 2026',
      'Date: Thu, 01 Oct 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Hi! Is parking available for a weekend trip?',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const trip2Over14DaysLater = [
      'From: Taylor Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Coastal Loft, Oct 10 - 12, 2026',
      'Date: Thu, 29 Oct 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Hi again! Checking on availability for another booking.',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const res1 = await service.processRawEmail(trip1Raw, 'gm-neg-1');
    const res2 = await service.processRawEmail(trip2Over14DaysLater, 'gm-neg-2');
    expect(res1.outcome).toBe('guest_message_ingested');
    expect(res2.outcome).toBe('guest_message_ingested');
    expect(await repo.listAllThreads()).toHaveLength(2);

    // Same guest, same dates, within 14 days, but DIFFERENT explicit airbnbThreadIds -> must NOT merge
    const threadA = [
      'From: Casey Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Coastal Loft, Nov 5 - 8, 2026',
      'Date: Sun, 01 Nov 2026 10:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'First inquiry thread.',
      'https://www.airbnb.com/hosting/thread/111111111',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const threadB = [
      'From: Casey Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Coastal Loft, Nov 5 - 8, 2026',
      'Date: Sun, 01 Nov 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Second separate inquiry thread.',
      'https://www.airbnb.com/hosting/thread/222222222',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    await service.processRawEmail(threadA, 'gm-neg-3');
    await service.processRawEmail(threadB, 'gm-neg-4');
    expect(await repo.listAllThreads()).toHaveLength(4);
  });

  it('does not resurrect a stale inquiry discount warning once the stay is answered and confirmed', async () => {
    const { repo, service } = createHarness();

    const inquiryDiscount = [
      'From: Dana Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Mountain Chalet, Dec 10 - 15, 2026',
      'Date: Tue, 20 Oct 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Would you consider $750 total for 5 nights?',
      'https://www.airbnb.com/hosting/thread/555666777',
      'https://www.airbnb.com/rooms/900000000000000002',
    ].join('\r\n');

    const first = await service.processRawEmail(inquiryDiscount, 'gm-stale-1');
    expect(first.outcome).toBe('guest_message_ingested');
    if (first.outcome !== 'guest_message_ingested') {
      throw new Error('Expected guest_message_ingested');
    }
    expect(first.flaggedDiscount).toBe(true);

    // Host marks thread sent
    await repo.markThreadSent(first.propertyId, first.threadId, {
      finalText: 'Thanks Dana, we have to keep our standard rate.',
      originalDraft: null,
      senderName: 'Alex',
      loggedManually: false,
    });

    // Later guest confirms and asks a normal arrival question
    const confirmedFollowUp = [
      'From: Airbnb <automated@airbnb.com>',
      'To: cohost@example.com',
      'Subject: RE: Reservation for Mountain Chalet, Dec 10 - 15, 2026',
      'Date: Wed, 09 Dec 2026 14:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'For your protection and safety, always communicate through Airbnb [https://www.airbnb.com/help].',
      '',
      'DANA',
      'Booker',
      'Excited for tomorrow! Where do we park?',
      '',
      'Reply',
      '[https://www.airbnb.com/hosting/thread/555666777]',
      'https://www.airbnb.com/rooms/900000000000000002',
    ].join('\r\n');

    const second = await service.processRawEmail(confirmedFollowUp, 'gm-stale-2');
    expect(second.outcome).toBe('guest_message_ingested');
    if (second.outcome === 'guest_message_ingested') {
      expect(second.flaggedDiscount).toBe(false);
      const updated = await repo.getThread(second.propertyId, second.threadId);
      expect(updated?.status).toBe('needs_reply');
      expect(updated?.discountAlert).toBeNull();
    }
  });

  it('auto-learns full listing titles from matched emails and learns both ID and title on unmatched assignment', async () => {
    const seed = createSeedSnapshot();
    const repo = new InMemoryServerRepository({
      ...seed,
      properties: [
        {
          ...seed.properties[0],
          titleAliases: [],
          airbnbListingIds: ['900000000000000001'],
          needsReplyCount: 0,
          flaggedCount: 0,
        },
        {
          ...seed.properties[1],
          needsReplyCount: 0,
          flaggedCount: 0,
        },
      ],
      threads: {
        'prop-coastal-loft': [],
        'prop-mountain-chalet': [],
      },
      messages: {},
      unmatchedEmails: [],
    });
    const service = new IngestionService(repo, {
      sendAlert: async () => {},
    });

    // Matched via Listing ID with a full listing title (containing a comma) -> auto-learned
    const matchedWithTitleRaw = [
      'From: Jamie Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Maple Loft, Chef Kitchen + Patio, Nov 12 - 15, 2026',
      'Date: Tue, 03 Nov 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Hi! Is early check-in possible?',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const res = await service.processRawEmail(matchedWithTitleRaw, 'gm-learn-1');
    expect(res.outcome).toBe('guest_message_ingested');
    expect((await repo.getProperty('prop-coastal-loft'))?.titleAliases).toEqual([
      'Maple Loft, Chef Kitchen + Patio',
    ]);

    // Truncated title with "..." must NOT be learned
    const truncatedTitleRaw = [
      'From: Morgan Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Maple Loft, Chef..., Nov 18 - 20, 2026',
      'Date: Wed, 04 Nov 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Checking availability!',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    await service.processRawEmail(truncatedTitleRaw, 'gm-learn-2');
    expect((await repo.getProperty('prop-coastal-loft'))?.titleAliases).toEqual([
      'Maple Loft, Chef Kitchen + Patio',
    ]);

    // Unmatched email with unknown Listing ID + title -> manual assign learns both
    const unknownListingRaw = [
      'From: Avery Guest via Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: Inquiry for Brand New Cabin Title, Dec 1 - 4, 2026',
      'Date: Thu, 05 Nov 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Can we bring our dog?',
      'https://www.airbnb.com/rooms/777888999',
    ].join('\r\n');

    const unmatchedRes = await service.processRawEmail(unknownListingRaw, 'gm-learn-3');
    expect(unmatchedRes.outcome).toBe('unmatched');
    if (unmatchedRes.outcome !== 'unmatched') {
      throw new Error('Expected unmatched outcome');
    }

    await repo.assignUnmatchedEmail(unmatchedRes.unmatchedId, 'prop-mountain-chalet');
    const chalet = await repo.getProperty('prop-mountain-chalet');
    expect(chalet?.airbnbListingIds).toContain('777888999');
    expect(chalet?.titleAliases).toContain('Brand New Cabin Title');
  });

  it('merges a UK airbnb.co.uk co-host reply directly into an existing US airbnb.com guest thread and marks it sent', async () => {
    const { repo, service, alerts } = createHarness();

    const usGuestEmail = [
      'From: Airbnb <express@airbnb.com>',
      'To: host@example.com',
      'Subject: RE: Reservation for Coastal Loft, Nov 19 - 22',
      'Date: Wed, 18 Nov 2026 20:50:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'For your protection and safety, always communicate through Airbnb [https://www.airbnb.com/help].',
      '',
      'JAMIE',
      'Booker',
      'Thanks so much! Looking forward to it!',
      '',
      'Reply',
      '[https://www.airbnb.com/hosting/thread/555111222]',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const ukCoHostReply = [
      'From: Airbnb <express@airbnb.com>',
      'To: cohost@example.com',
      'Subject: RE: Reservation for Coastal Loft, 19–22 Nov',
      'Date: Fri, 20 Nov 2026 13:05:06 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'For your protection and safety, always communicate through Airbnb [https://www.airbnb.co.uk/help].',
      '',
      'ALEX',
      'Host',
      'Just checking in after your first night to make sure everything is going well!',
      '',
      'Reply',
      '[https://www.airbnb.co.uk/hosting/thread/555111222]',
      'https://www.airbnb.co.uk/rooms/900000000000000001',
    ].join('\r\n');

    const first = await service.processRawEmail(usGuestEmail, 'gm-intl-1');
    const second = await service.processRawEmail(ukCoHostReply, 'gm-intl-2');

    expect(first.outcome).toBe('guest_message_ingested');
    expect(second.outcome).toBe('host_reply_synced');
    expect(alerts).toHaveLength(1);

    const allThreads = await repo.listAllThreads();
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0].guestName).toBe('Jamie');
    expect(allThreads[0].status).toBe('sent');
    expect(allThreads[0].unansweredCount).toBe(0);

    const messages = await repo.listThreadMessages(allThreads[0].propertyId, allThreads[0].id);
    expect(messages.map((m) => m.sender)).toEqual(['guest', 'host']);
  });

  it('handles Instant Book confirmations, merges follow-up guest messages, auto-clears cancellations, and records/restores ignored emails', async () => {
    const { repo, alerts, service } = createHarness();

    const confirmationRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: host@example.com',
      'Subject: Reservation confirmed - Elena Rostova arrives Dec 12 - 15',
      'Date: Fri, 20 Nov 2026 14:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Reservation HM94K2 is confirmed for Coastal Loft.',
      'https://www.airbnb.com/hosting/reservations/details/HM94K2',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const confResult = await service.processRawEmail(confirmationRaw, 'gm-conf-1');
    expect(confResult.outcome).toBe('reservation_update_ingested');
    expect(alerts).toHaveLength(0);

    let allThreads = await repo.listAllThreads();
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0].status).toBe('sent');
    expect(allThreads[0].stage).toBe('confirmed');
    expect(allThreads[0].reservationStatus).toBe('confirmed');
    expect(allThreads[0].reservationCode).toBe('HM94K2');

    // Follow-up guest message merges into the Instant Book confirmation thread
    const guestMsgRaw = [
      'From: Elena Rostova via Airbnb <express@airbnb.com>',
      'To: host@example.com',
      'Subject: Re: Reservation HM94K2',
      'Date: Sat, 21 Nov 2026 10:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Hi! What is the gate code for parking?',
      'https://www.airbnb.com/hosting/reservations/details/HM94K2',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const msgResult = await service.processRawEmail(guestMsgRaw, 'gm-conf-2');
    expect(msgResult.outcome).toBe('guest_message_ingested');
    expect(alerts).toHaveLength(1);

    allThreads = await repo.listAllThreads();
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0].status).toBe('needs_reply');
    expect(allThreads[0].reservationStatus).toBe('confirmed');

    // Cancellation auto-clears the active thread to the bottom handled list
    const cancelRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: host@example.com',
      'Subject: Canceled: Reservation HM94K2 for Dec 12 - 15',
      'Date: Sat, 21 Nov 2026 12:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'This reservation has been canceled.',
      'https://www.airbnb.com/hosting/reservations/details/HM94K2',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const cancelResult = await service.processRawEmail(cancelRaw, 'gm-cancel-1');
    expect(cancelResult.outcome).toBe('reservation_update_ingested');
    expect(alerts).toHaveLength(1);

    allThreads = await repo.listAllThreads();
    expect(allThreads[0].status).toBe('dismissed');
    expect(allThreads[0].reservationStatus).toBe('canceled');
    expect(allThreads[0].unansweredCount).toBe(0);

    const threadMessages = await repo.listThreadMessages(allThreads[0].propertyId, allThreads[0].id);
    expect(threadMessages.map((m) => m.sender)).toEqual(['system', 'guest', 'system']);

    // Ignored email audit log records noise and supports restoring
    const ignoredRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: host@example.com',
      'Subject: Reminder: Respond to inquiry at Coastal Loft',
      'Date: Sat, 21 Nov 2026 13:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Please respond to your guest inquiry soon.',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const ignoredResult = await service.processRawEmail(ignoredRaw, 'gm-ignored-1');
    expect(ignoredResult.outcome).toBe('ignored_noise');

    const auditEntries = await repo.listIgnoredEmails();
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0].restored).toBe(false);

    const restored = await repo.restoreIgnoredEmail(auditEntries[0].id);
    expect(restored.restored).toBe(true);
    expect(restored.destination).toBe('thread');
    const updatedAudit = await repo.listIgnoredEmails();
    expect(updatedAudit[0].restored).toBe(true);
  });

  it('ingests post-checkout review_reminder emails onto the matching thread without triggering urgent push', async () => {
    const { service, repo, alerts } = createHarness();

    const reviewRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: host@example.com',
      'Subject: Leave a review for Jordan',
      'Date: Mon, 23 Nov 2026 15:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'How was Jordan’s stay at Coastal Loft (Nov 20 - 23)?',
      'https://www.airbnb.com/users/reviews?thread_id=thread-jordan-1',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const result = await service.processRawEmail(reviewRaw, 'gm-review-1');
    expect(result.outcome).toBe('review_reminder_ingested');
    expect(alerts).toHaveLength(0);

    const allThreads = await repo.listAllThreads();
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0].reviewStatus).toBe('due');
    expect(allThreads[0].reviewUrl).toContain('https://www.airbnb.com/users/reviews');
    expect(allThreads[0].status).toBe('sent');
    expect(allThreads[0].unansweredCount).toBe(0);
  });

  it('matches a first-name review_reminder email without thread_id back to the existing guest thread', async () => {
    const { service, repo } = createHarness();

    const guestMsgRaw = [
      'From: Airbnb <express@airbnb.com>',
      'To: host@example.com',
      'Subject: New message from Jordan Mercer',
      'Date: Fri, 20 Nov 2026 10:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Jordan Mercer sent you a message:',
      'Traveling with my family for Thanksgiving, excited to stay!',
      'https://www.airbnb.com/hosting/thread/thread-jordan-existing',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    await service.processRawEmail(guestMsgRaw, 'gm-jordan-msg');

    const reviewNoThreadIdRaw = [
      'From: Airbnb <automated@airbnb.com>',
      'To: host@example.com',
      'Subject: Leave a review for Jordan',
      'Date: Mon, 23 Nov 2026 15:00:00 +0000',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      'Share how Jordan did at Coastal Loft.',
      'https://www.airbnb.com/users/reviews/12345',
      'https://www.airbnb.com/rooms/900000000000000001',
    ].join('\r\n');

    const reviewRes = await service.processRawEmail(reviewNoThreadIdRaw, 'gm-jordan-review');
    expect(reviewRes.outcome).toBe('review_reminder_ingested');

    const allThreads = await repo.listAllThreads();
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0].guestName).toBe('Jordan Mercer');
    expect(allThreads[0].reviewStatus).toBe('due');
    expect(allThreads[0].reviewUrl).toBe('https://www.airbnb.com/users/reviews/12345');
  });
});
