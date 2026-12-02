import { onAuthStateChanged, type User } from 'firebase/auth';
import { ArrowLeft, Lock, LogIn, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BottomNav } from './components/BottomNav.tsx';
import { GuestReviewSheet } from './components/GuestReviewSheet.tsx';
import { PropertyDetailsSheet } from './components/PropertyDetailsSheet.tsx';
import { useProperties } from './hooks/useProperties.ts';
import { usePropertyRules } from './hooks/usePropertyRules.ts';
import { usePushNotifications } from './hooks/usePushNotifications.ts';
import { useThreads } from './hooks/useThreads.ts';
import {
  getFirebaseServices,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutHost,
} from './services/firebase.ts';
import { getCohostStore, type CohostStore } from './services/cohostStore.ts';
import type { CohostAppView, Property, ReviewOutcome } from './types/cohost.ts';
import { formatRelativeTime } from './utils/dateFormat.ts';
import { AccountView } from './views/AccountView.tsx';
import { AgentDialogueView } from './views/AgentDialogueView.tsx';
import { GuestThreadView } from './views/GuestThreadView.tsx';
import { HouseDetailsView } from './views/HouseDetailsView.tsx';
import { ImportKnowledgeView } from './views/ImportKnowledgeView.tsx';
import { MessagesView } from './views/MessagesView.tsx';

export interface AuthSessionIdentity {
  uid: string;
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
}

export interface AuthGateState {
  enabled: boolean;
  ready: boolean;
  user: AuthSessionIdentity | null;
  onSignIn?: () => Promise<void>;
  onSignOut?: () => Promise<void>;
}

export interface AppProps {
  store?: CohostStore;
  initialPropertyId?: string;
  initialView?: CohostAppView;
  initialThreadId?: string | null;
  authGate?: AuthGateState;
}

const LAST_SELECTED_PROPERTY_STORAGE_KEY = 'cohost.lastSelectedPropertyId';

function readPersistedPropertyId(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const stored = window.localStorage.getItem(LAST_SELECTED_PROPERTY_STORAGE_KEY);
    return stored && stored.trim().length > 0 ? stored.trim() : null;
  } catch {
    return null;
  }
}

function writePersistedPropertyId(propertyId: string): void {
  if (typeof window === 'undefined' || !propertyId.trim()) {
    return;
  }
  try {
    window.localStorage.setItem(LAST_SELECTED_PROPERTY_STORAGE_KEY, propertyId.trim());
  } catch {
    // Ignore restricted storage environments (e.g. private browsing modes).
  }
}

function parseCohostAppView(rawView: unknown): CohostAppView | null {
  if (
    rawView === 'messages' ||
    rawView === 'dialogue' ||
    rawView === 'thread' ||
    rawView === 'house-details' ||
    rawView === 'import' ||
    rawView === 'account'
  ) {
    return rawView;
  }
  return null;
}

function readDeepLinkParams(): {
  propertyId: string | null;
  threadId: string | null;
  view: CohostAppView | null;
} {
  if (typeof window === 'undefined') {
    return { propertyId: null, threadId: null, view: null };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    propertyId: params.get('propertyId'),
    threadId: params.get('threadId'),
    view: parseCohostAppView(params.get('view')),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function mapFirebaseUser(user: User | null): AuthSessionIdentity | null {
  if (!user) {
    return null;
  }
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    emailVerified: user.emailVerified,
  };
}

export function App({
  store,
  initialPropertyId,
  initialView,
  initialThreadId,
  authGate,
}: AppProps) {
  const activeStore = store ?? getCohostStore();
  const isLiveFirebase = authGate ? authGate.enabled : !store && isFirebaseConfigured();
  const deepLink = useMemo(() => readDeepLinkParams(), []);

  const [liveAuthReady, setLiveAuthReady] = useState(!isLiveFirebase);
  const [liveFirebaseUser, setLiveFirebaseUser] = useState<AuthSessionIdentity | null>(null);

  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(() => {
    if (initialPropertyId) {
      return initialPropertyId;
    }
    if (deepLink.propertyId) {
      writePersistedPropertyId(deepLink.propertyId);
      return deepLink.propertyId;
    }
    return readPersistedPropertyId() ?? activeStore.getSnapshot().properties[0]?.id ?? '';
  });

  const selectProperty = useCallback((nextPropId: string) => {
    setSelectedPropertyId(nextPropId);
    writePersistedPropertyId(nextPropId);
  }, []);
  const [activeView, setActiveView] = useState<CohostAppView>(
    initialView ?? deepLink.view ?? (deepLink.threadId ? 'dialogue' : 'messages'),
  );
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    initialThreadId ?? deepLink.threadId ?? null,
  );
  const [threadReturnTarget, setThreadReturnTarget] = useState<'messages' | 'dialogue'>(
    'messages',
  );
  const [isPropertySheetOpen, setIsPropertySheetOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [reviewThreadId, setReviewThreadId] = useState<string | null>(null);

  useEffect(() => {
    if (authGate || !isLiveFirebase) {
      return;
    }
    const services = getFirebaseServices();
    if (!services) {
      setLiveAuthReady(true);
      return;
    }
    return onAuthStateChanged(services.auth, (user) => {
      setLiveFirebaseUser(mapFirebaseUser(user));
      setLiveAuthReady(true);
    });
  }, [authGate, isLiveFirebase]);

  // Support warm PWA push deep-links posted from public/firebase-messaging-sw.js
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    const handleSwMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (!isRecord(data) || data.type !== 'COHOST_DEEP_LINK') {
        return;
      }
      const targetProp = typeof data.propertyId === 'string' && data.propertyId ? data.propertyId : null;
      const targetThread = typeof data.threadId === 'string' && data.threadId ? data.threadId : null;
      const targetView = parseCohostAppView(data.view);

      if (targetProp) {
        selectProperty(targetProp);
      }
      if (targetThread) {
        setActiveThreadId(targetThread);
      }
      if (targetView) {
        setActiveView(targetView);
      } else if (targetThread) {
        setActiveView('dialogue');
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [selectProperty]);

  const authReady = authGate ? authGate.ready : liveAuthReady;
  const authUser = authGate ? authGate.user : liveFirebaseUser;
  const handleSignIn = authGate?.onSignIn ?? signInWithGoogle;
  const handleSignOut = authGate?.onSignOut ?? signOutHost;

  const {
    properties,
    activeProperty,
    otherPropertiesUnreadCount,
    unresolvedUnmatched,
    ingestionHealth,
    voiceProfile,
    userProfile,
    allowedEmails,
    assignUnmatched,
    deleteUnmatched,
    saveProperty,
    reorderProperties,
  } = useProperties(activeStore, selectedPropertyId);

  const effectivePropertyId = activeProperty?.id ?? selectedPropertyId;

  const {
    threads,
    getThreadById,
    getMessagesForThread,
    runCoachTurn,
    updateDraftInSession,
    markAsSent,
    dismissAsHandled,
    deleteThread,
    generateReviewDraft,
    markAsReviewed,
  } = useThreads(activeStore, effectivePropertyId);

  const {
    allRules,
    saveRule,
    removeRule,
    mergeImported,
    savePricing,
    saveSignOffOverride,
    saveVendor,
    removeVendor,
  } = usePropertyRules(activeStore, effectivePropertyId);

  const {
    isUpdating: isUpdatingPush,
    statusMessage: pushStatusMessage,
    togglePushEnabled,
  } = usePushNotifications(activeStore);

  const totalWaitingCount = useMemo(
    () =>
      properties.reduce(
        (sum, prop) => sum + prop.needsReplyCount + prop.flaggedCount,
        0,
      ),
    [properties],
  );

  const activeThread = getThreadById(activeThreadId);
  const reviewThread = getThreadById(reviewThreadId);

  const handleDialogueCoachTurn = useCallback(
    async (options?: { instruction?: string; refreshBurst?: boolean }) => {
      if (!activeThreadId) {
        return;
      }
      await runCoachTurn(effectivePropertyId, activeThreadId, options);
    },
    [activeThreadId, effectivePropertyId, runCoachTurn],
  );

  const handleGenerateReview = useCallback(
    (params: {
      outcome: ReviewOutcome;
      tags: string[];
      hostNote?: string;
      instruction?: string;
      priorReviewDraft?: string;
      priorPrivateFeedback?: string | null;
    }) => generateReviewDraft(effectivePropertyId, reviewThreadId ?? '', params),
    [effectivePropertyId, generateReviewDraft, reviewThreadId],
  );

  const lastSyncedLabel = ingestionHealth.lastPushAt
    ? `Synced ${formatRelativeTime(ingestionHealth.lastPushAt)}`
    : 'Synced';

  if (isLiveFirebase && (!authReady || (authUser && userProfile.accessStatus === 'checking'))) {
    return (
      <div className="min-h-screen max-w-[420px] mx-auto bg-light-surface border-x border-light-outline-variant flex items-center justify-center p-6 text-body-md text-light-secondary">
        Checking host credentials...
      </div>
    );
  }

  if (isLiveFirebase && !authUser) {
    return (
      <div className="min-h-screen max-w-[420px] mx-auto bg-light-surface border-x border-light-outline-variant flex flex-col items-center justify-center p-6 text-center gap-4">
        <img
          src="/icon-192.png"
          alt="Guest Co-Host"
          className="w-14 h-14 shrink-0 object-contain"
        />
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-md text-light-on-surface">
            Guest Co-Host
          </h1>
          <p className="text-body-md text-light-secondary">
            Sign in with your allowlisted Google account to manage guest replies.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSignIn()}
          className="w-full min-h-[44px] px-4 py-2.5 rounded-md bg-light-primary text-white font-label text-label-md font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition"
        >
          <LogIn className="w-4 h-4" aria-hidden="true" />
          <span>Sign in with Google</span>
        </button>
      </div>
    );
  }

  const normalizedUserEmail = (authUser?.email ?? '').trim().toLowerCase();
  const normalizedAllowlist = allowedEmails
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const isAccessDenied =
    isLiveFirebase &&
    authUser !== null &&
    (!authUser.emailVerified ||
      userProfile.accessStatus === 'denied' ||
      normalizedAllowlist.length === 0 ||
      !normalizedAllowlist.includes(normalizedUserEmail));

  if (isAccessDenied && authUser) {
    return (
      <div className="min-h-screen max-w-[420px] mx-auto bg-light-surface border-x border-light-outline-variant flex flex-col items-center justify-center p-6 text-center gap-4">
        <Lock className="w-8 h-8 text-warning" aria-hidden="true" />
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-md text-light-on-surface">
            Access Restricted
          </h1>
          <p className="text-body-md text-light-secondary">
            {!authUser.emailVerified
              ? `${authUser.email ?? 'This account'} requires a verified Google email address to access Guest Co-Host.`
              : `${authUser.email ?? 'This account'} is not on the verified host allowlist for Guest Co-Host.`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          className="min-h-[40px] px-4 py-2 rounded-md border border-light-outline-variant bg-white text-light-on-surface font-label text-label-md font-semibold"
        >
          Sign out
        </button>
      </div>
    );
  }

  const openAddProperty = () => {
    setEditingProperty(null);
    setIsPropertySheetOpen(true);
  };

  const openEditProperty = (property: Property) => {
    setEditingProperty(property);
    setIsPropertySheetOpen(true);
  };

  const effectiveUserProfile =
    isLiveFirebase && authUser
      ? {
          ...userProfile,
          uid: authUser.uid,
          email: authUser.email ?? userProfile.email,
          displayName: authUser.displayName ?? userProfile.displayName,
        }
      : userProfile;

  const showBottomNav =
    activeProperty !== null &&
    (activeView === 'messages' ||
      activeView === 'house-details' ||
      activeView === 'account');

  return (
    <div className="min-h-screen flex flex-col max-w-[420px] mx-auto bg-light-surface border-x border-light-outline-variant relative">
      {!activeProperty ? (
        <main className="flex-1 p-6 flex flex-col items-center justify-center text-center gap-4">
          <img
            src="/icon-192.png"
            alt="Guest Co-Host"
            className="w-14 h-14 shrink-0 object-contain"
          />
          <div className="flex flex-col gap-1.5 max-w-[300px]">
            <h1 className="font-headline text-headline-md text-light-on-surface">
              Add your first property
            </h1>
            <p className="text-body-md text-light-secondary">
              Link an Airbnb listing to match incoming guest emails and check minimum nightly payouts.
            </p>
          </div>
          <button
            type="button"
            onClick={openAddProperty}
            className="w-full max-w-[260px] min-h-[44px] px-4 py-2.5 rounded-md bg-light-primary text-white font-label text-label-md font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Add Property</span>
          </button>
          {isLiveFirebase && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="min-h-[38px] px-3 py-1 text-label-md font-medium text-light-secondary hover:text-light-on-surface transition"
            >
              Sign out
            </button>
          )}
        </main>
      ) : (
        <>
          {activeView === 'messages' && (
            <MessagesView
              properties={properties}
              activeProperty={activeProperty}
              otherPropertiesUnreadCount={otherPropertiesUnreadCount}
              threads={threads}
              getMessagesForThread={getMessagesForThread}
              unresolvedUnmatched={unresolvedUnmatched}
              lastSyncedLabel={lastSyncedLabel}
              onSelectProperty={(nextPropId) => {
                selectProperty(nextPropId);
                setActiveThreadId(null);
              }}
              onAddProperty={openAddProperty}
              onReorderProperties={reorderProperties}
              onOpenDialogue={(threadId) => {
                setActiveThreadId(threadId);
                setActiveView('dialogue');
              }}
              onOpenThread={(threadId) => {
                setActiveThreadId(threadId);
                setThreadReturnTarget('messages');
                setActiveView('thread');
              }}
              onDismissThread={(threadId) => dismissAsHandled(effectivePropertyId, threadId)}
              onOpenReview={(threadId) => setReviewThreadId(threadId)}
              onDismissReview={(threadId) =>
                markAsReviewed(effectivePropertyId, threadId, 'dismissed')
              }
              onAssignUnmatched={async (unmatchedId, targetPropertyId) => {
                await assignUnmatched(unmatchedId, targetPropertyId);
                selectProperty(targetPropertyId);
              }}
              onDeleteUnmatched={deleteUnmatched}
            />
          )}

          {activeView === 'dialogue' && activeThread && (
            <AgentDialogueView
              property={activeProperty}
              thread={activeThread}
              messages={getMessagesForThread(activeThread.id)}
              onBack={() => setActiveView('messages')}
              onOpenThread={() => {
                setThreadReturnTarget('dialogue');
                setActiveView('thread');
              }}
              onCoachTurn={handleDialogueCoachTurn}
              onUpdateDraftEdit={(turnId, nextDraft) =>
                updateDraftInSession(effectivePropertyId, activeThread.id, turnId, nextDraft)
              }
              onMarkSent={async ({ finalText, originalDraft }) => {
                await markAsSent(effectivePropertyId, activeThread.id, {
                  finalText,
                  originalDraft,
                  loggedManually: false,
                });
                setActiveView('messages');
              }}
              onDismiss={async () => {
                await dismissAsHandled(effectivePropertyId, activeThread.id);
                setActiveView('messages');
              }}
            />
          )}

          {activeView === 'thread' && activeThread && (
            <GuestThreadView
              property={activeProperty}
              thread={activeThread}
              messages={getMessagesForThread(activeThread.id)}
              returnTarget={threadReturnTarget}
              onBack={() => setActiveView(threadReturnTarget)}
              onOpenDialogue={() => setActiveView('dialogue')}
              onOpenReview={() => setReviewThreadId(activeThread.id)}
              onLogManualReply={async (replyText) => {
                await markAsSent(effectivePropertyId, activeThread.id, {
                  finalText: replyText,
                  loggedManually: true,
                });
              }}
              onDeleteThread={async () => {
                await deleteThread(effectivePropertyId, activeThread.id);
                setActiveThreadId(null);
                setActiveView('messages');
              }}
            />
          )}

          {(activeView === 'dialogue' || activeView === 'thread') && !activeThread && (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
              <p className="font-headline text-headline-sm text-light-on-surface">
                Conversation unavailable
              </p>
              <p className="text-body-sm text-light-secondary">
                This thread may still be syncing or belongs to another property.
              </p>
              <button
                type="button"
                onClick={() => {
                  setActiveThreadId(null);
                  setActiveView('messages');
                }}
                className="min-h-[40px] px-4 py-2 rounded-md bg-light-primary text-white font-label text-label-md font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Back to Messages</span>
              </button>
            </div>
          )}

          {activeView === 'house-details' && (
            <HouseDetailsView
              properties={properties}
              activeProperty={activeProperty}
              otherPropertiesUnreadCount={otherPropertiesUnreadCount}
              rules={allRules}
              onSelectProperty={(nextPropId) => {
                selectProperty(nextPropId);
                setActiveThreadId(null);
              }}
              onAddProperty={openAddProperty}
              onReorderProperties={reorderProperties}
              onEditProperty={openEditProperty}
              onOpenImport={() => setActiveView('import')}
              onSaveRule={async (input) => {
                await saveRule(input);
              }}
              onDeleteRule={removeRule}
              onSavePricing={savePricing}
              onSaveSignOffOverride={saveSignOffOverride}
              onSaveVendor={saveVendor}
              onDeleteVendor={removeVendor}
            />
          )}

          {activeView === 'import' && (
            <ImportKnowledgeView
              property={activeProperty}
              existingRules={allRules}
              useRemoteApi={activeStore.mode === 'firestore'}
              onCancel={() => setActiveView('house-details')}
              onMerge={async (sourceTitle, sourceType, candidates) => {
                await mergeImported(sourceTitle, sourceType, candidates);
                setActiveView('house-details');
              }}
            />
          )}

          {activeView === 'account' && (
            <AccountView
              userProfile={effectiveUserProfile}
              allowedEmails={allowedEmails}
              ingestionHealth={ingestionHealth}
              voiceProfile={voiceProfile}
              isLiveFirebase={isLiveFirebase}
              pushStatusMessage={pushStatusMessage}
              isUpdatingPush={isUpdatingPush}
              onTogglePush={togglePushEnabled}
              onUpdateVoiceProfile={(updates) => activeStore.updateVoiceProfile(updates)}
              onDeleteLearnedDiff={(diffId) => activeStore.deleteLearnedDiff(diffId)}
              onSignOut={handleSignOut}
            />
          )}

          {showBottomNav && (
            <BottomNav
              activeView={activeView}
              totalWaitingCount={totalWaitingCount}
              onNavigate={(nextTab) => setActiveView(nextTab)}
            />
          )}
        </>
      )}

      <PropertyDetailsSheet
        isOpen={isPropertySheetOpen}
        property={editingProperty}
        onClose={() => setIsPropertySheetOpen(false)}
        onSave={async (input) => {
          const saved = await saveProperty(input);
          selectProperty(saved.id);
          setActiveThreadId(null);
          return saved;
        }}
      />

      {activeProperty && (
        <GuestReviewSheet
          isOpen={Boolean(reviewThread)}
          property={activeProperty}
          thread={reviewThread ?? null}
          onClose={() => setReviewThreadId(null)}
          onGenerateReview={handleGenerateReview}
          onMarkReviewed={(status) =>
            markAsReviewed(effectivePropertyId, reviewThread?.id ?? '', status)
          }
        />
      )}
    </div>
  );
}
