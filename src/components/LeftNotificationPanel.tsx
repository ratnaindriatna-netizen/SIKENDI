import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCheck2,
  Inbox,
  RotateCcw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAppStore } from '../context/AppStore';
import {
  buildLoginNotificationSummary,
  buildRoleLeftNotifications,
  type RoleLeftNotificationItem,
  type RoleNotifEventType,
  type RoleNotifTone,
} from '../utils/documentLogic';
import { useServerWibClock } from '../hooks/useServerWibClock';
import { formatWibCompactClock, formatWibDateTime, getWibDateKey } from '../utils/wibTime';
import {
  getBrowserNotifPermission,
  getNotificationPreferences,
  loadSeenNotificationIds,
  playNotifSound,
  saveSeenNotificationIds,
  sendBrowserNotificationIfEnabled,
  setLoginSummaryPopupEnabled,
  setNotifSoundEnabled,
  subscribeNotificationPrefs,
  toggleBrowserNotifPreference,
  unlockNotifAudio,
  type NotificationPreferences,
} from '../utils/notificationSound';

export type LeftNotificationFilterKey = 'all' | RoleNotifEventType | 'review';

interface LeftNotificationPanelProps {
  panelOpen?: boolean;
  onPanelOpenChange?: (open: boolean) => void;
  onUnreadCountChange?: (count: number) => void;
  onBellPulse?: () => void;
}

interface IncomingToastPayload {
  id: string;
  items: RoleLeftNotificationItem[];
  receivedAtLabel: string;
  hasUrgentExpiry: boolean;
}

const AUTO_DISMISS_MS = 10_000;
const HIGHLIGHT_DURATION_MS = 3_600;

function getToneVisuals(tone: RoleNotifTone, eventType: RoleNotifEventType) {
  switch (tone) {
    case 'green':
      return {
        iconWrap: 'bg-[#00A63E]/15 text-[#008532]',
        badge: 'bg-[#00A63E]/12 text-[#008532] border-[#00A63E]/25',
        unseenRow: 'border-l-[#00A63E] bg-emerald-50/40',
        dot: 'bg-[#00A63E]',
        accentText: 'text-[#008532]',
      };
    case 'red':
      return {
        iconWrap: 'bg-rose-500/15 text-rose-600',
        badge: 'bg-rose-500/12 text-rose-700 border-rose-500/25',
        unseenRow: 'border-l-rose-500 bg-rose-50/35',
        dot: 'bg-rose-500',
        accentText: 'text-rose-600',
      };
    case 'orange':
      return {
        iconWrap: 'bg-amber-500/15 text-amber-700',
        badge: 'bg-amber-500/12 text-amber-800 border-amber-500/25',
        unseenRow: 'border-l-amber-500 bg-amber-50/40',
        dot: 'bg-amber-500',
        accentText: 'text-amber-700',
      };
    case 'blue':
    default:
      return {
        iconWrap:
          eventType === 'masuk'
            ? 'bg-[#0065A4]/12 text-[#0065A4]'
            : 'bg-sky-600/12 text-[#005B94]',
        badge: 'bg-[#0065A4]/12 text-[#004E82] border-[#0065A4]/25',
        unseenRow: 'border-l-[#0065A4] bg-sky-50/40',
        dot: 'bg-[#0065A4]',
        accentText: 'text-[#0065A4]',
      };
  }
}

function renderEventIcon(eventType: RoleNotifEventType, className = 'w-3.5 h-3.5') {
  switch (eventType) {
    case 'masuk':
      return <Inbox className={className} />;
    case 'perlu_acc':
      return <FileCheck2 className={className} />;
    case 'dikembalikan':
      return <RotateCcw className={className} />;
    case 'disetujui':
      return <CheckCircle2 className={className} />;
    case 'expiry':
    default:
      return <AlertTriangle className={className} />;
  }
}

function getMergedToastHeadline(items: RoleLeftNotificationItem[]): string {
  const count = items.length;
  const types = new Set(items.map((item) => item.eventType));
  if (types.size === 1) {
    const only = items[0].eventType;
    if (only === 'masuk') return `${count} dokumen baru masuk`;
    if (only === 'perlu_acc') return `${count} dokumen perlu persetujuan Anda`;
    if (only === 'dikembalikan') return `${count} dokumen dikembalikan`;
    if (only === 'disetujui') return `${count} dokumen disetujui QR`;
    if (only === 'expiry') return `${count} peringatan masa berlaku dokumen`;
  }
  return `${count} notifikasi dokumen baru`;
}

function getMergedToastTone(items: RoleLeftNotificationItem[]): {
  tone: RoleNotifTone;
  eventType: RoleNotifEventType;
} {
  if (items.some((i) => i.isUrgentExpiry)) return { tone: 'red', eventType: 'expiry' };
  if (items.some((i) => i.eventType === 'dikembalikan')) {
    return { tone: 'orange', eventType: 'dikembalikan' };
  }
  if (items.every((i) => i.eventType === 'disetujui')) {
    return { tone: 'green', eventType: 'disetujui' };
  }
  if (items.every((i) => i.eventType === 'perlu_acc')) {
    return { tone: 'blue', eventType: 'perlu_acc' };
  }
  return { tone: 'blue', eventType: 'masuk' };
}

function getActorPrefix(eventType: RoleNotifEventType): string {
  if (eventType === 'dikembalikan') return 'Oleh';
  if (eventType === 'disetujui') return 'Disetujui';
  return 'Dari';
}

export const LeftNotificationPanel: React.FC<LeftNotificationPanelProps> = ({
  panelOpen: controlledPanelOpen,
  onPanelOpenChange,
  onUnreadCountChange,
  onBellPulse,
}) => {
  const { currentUser, visibleDocuments, openDocumentById, jumpToDocuments } = useAppStore();

  // B1: Bottom-left panel ALWAYS starts closed so top-right summary card is the sole first entry.
  const [internalPanelOpen, setInternalPanelOpen] = useState(false);
  const panelOpen = controlledPanelOpen ?? internalPanelOpen;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [seenIds, setSeenIds] = useState<string[]>([]);
  const [kindFilter, setKindFilter] = useState<LeftNotificationFilterKey>('all');
  const [prefs, setPrefs] = useState<NotificationPreferences>(() => getNotificationPreferences());
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getBrowserNotifPermission()
  );
  const [showLoginSummaryToast, setShowLoginSummaryToast] = useState(false);
  const [incomingToast, setIncomingToast] = useState<IncomingToastPayload | null>(null);
  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [localBellShaking, setLocalBellShaking] = useState(false);

  const serverNow = useServerWibClock();
  const wibDateKey = getWibDateKey(serverNow);

  const initializedUserIdRef = useRef<string | null>(null);
  const prevNotifIdsRef = useRef<Set<string>>(new Set());
  const incomingTimerRef = useRef<number | null>(null);
  const loginTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const bellShakeTimerRef = useRef<number | null>(null);
  const panelOpenRef = useRef<boolean>(panelOpen);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  panelOpenRef.current = panelOpen;

  const setPanelOpenState = useCallback(
    (next: boolean) => {
      if (controlledPanelOpen === undefined) {
        setInternalPanelOpen(next);
      }
      onPanelOpenChange?.(next);
    },
    [controlledPanelOpen, onPanelOpenChange]
  );

  // Sync sound & notification preference changes across components
  useEffect(() => {
    const sync = () => {
      setPrefs(getNotificationPreferences());
      setBrowserPerm(getBrowserNotifPermission());
    };
    return subscribeNotificationPrefs(sync);
  }, []);

  const triggerBellPulse = useCallback(() => {
    onBellPulse?.();
    setLocalBellShaking(true);
    if (bellShakeTimerRef.current) {
      window.clearTimeout(bellShakeTimerRef.current);
    }
    bellShakeTimerRef.current = window.setTimeout(() => {
      setLocalBellShaking(false);
    }, 850);
  }, [onBellPulse]);

  const clearToastTimers = useCallback(() => {
    if (incomingTimerRef.current) {
      window.clearTimeout(incomingTimerRef.current);
      incomingTimerRef.current = null;
    }
    if (loginTimerRef.current) {
      window.clearTimeout(loginTimerRef.current);
      loginTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearToastTimers();
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      if (bellShakeTimerRef.current) window.clearTimeout(bellShakeTimerRef.current);
    };
  }, [clearToastTimers]);

  // B1: Mutual exclusion — whenever bottom-left panel opens, immediately hide any top-right cards.
  useEffect(() => {
    if (panelOpen) {
      clearToastTimers();
      setShowLoginSummaryToast(false);
      setIncomingToast(null);
    }
  }, [panelOpen, clearToastTimers]);

  const allRoleNotifications = useMemo(() => {
    const refDate = new Date(`${wibDateKey}T05:00:00.000Z`);
    return buildRoleLeftNotifications(visibleDocuments, currentUser, refDate);
  }, [visibleDocuments, currentUser, wibDateKey]);

  const activeNotifications = useMemo(() => {
    const dismissedSet = new Set(dismissedIds);
    return allRoleNotifications.filter((n) => !dismissedSet.has(n.id));
  }, [allRoleNotifications, dismissedIds]);

  const seenSet = useMemo(() => new Set(seenIds), [seenIds]);

  const unseenCount = useMemo(
    () => activeNotifications.filter((n) => !seenSet.has(n.id)).length,
    [activeNotifications, seenSet]
  );

  // Sync unread count to LayoutShell (top-bar bell badge & browser tab title)
  useEffect(() => {
    onUnreadCountChange?.(unseenCount);
  }, [unseenCount, onUnreadCountChange]);

  const filterCounts = useMemo(() => {
    let masuk = 0;
    let perlu_acc = 0;
    let dikembalikan = 0;
    let disetujui = 0;
    let review = 0;
    let expiry = 0;
    for (const item of activeNotifications) {
      if (item.kind === 'review') review += 1;
      if (item.kind === 'expiry') expiry += 1;
      if (item.eventType === 'masuk') masuk += 1;
      if (item.eventType === 'perlu_acc') perlu_acc += 1;
      if (item.eventType === 'dikembalikan') dikembalikan += 1;
      if (item.eventType === 'disetujui') disetujui += 1;
    }
    return {
      all: activeNotifications.length,
      masuk,
      perlu_acc,
      dikembalikan,
      disetujui,
      review,
      expiry,
    };
  }, [activeNotifications]);

  const displayedItems = useMemo(() => {
    if (kindFilter === 'all') return activeNotifications;
    if (kindFilter === 'review') return activeNotifications.filter((n) => n.kind === 'review');
    return activeNotifications.filter((n) => n.eventType === kindFilter);
  }, [activeNotifications, kindFilter]);

  const loginSummary = useMemo(
    () => buildLoginNotificationSummary(activeNotifications, currentUser),
    [activeNotifications, currentUser]
  );

  const highlightAndScrollItems = useCallback((ids: string[]) => {
    const validIds = ids.filter(Boolean);
    if (validIds.length === 0) return;

    setHighlightedIds(validIds);
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedIds([]);
    }, HIGHLIGHT_DURATION_MS);

    const firstId = validIds[0];
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const el = itemRefs.current[firstId];
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 60);
    });
  }, []);

  // Reset session state & show ONLY top-right login summary card once when user signs in
  useEffect(() => {
    if (!currentUser?.id) {
      initializedUserIdRef.current = null;
      prevNotifIdsRef.current = new Set();
      clearToastTimers();
      setShowLoginSummaryToast(false);
      setIncomingToast(null);
      setHighlightedIds([]);
      return;
    }

    if (initializedUserIdRef.current === currentUser.id) return;

    initializedUserIdRef.current = currentUser.id;
    clearToastTimers();
    setPanelOpenState(false); // B1: Always start closed on login
    setSettingsOpen(false);
    setDismissedIds([]);
    setKindFilter('all');
    setIncomingToast(null);
    setHighlightedIds([]);
    setSeenIds(loadSeenNotificationIds(currentUser.id));

    const initialIds = new Set(allRoleNotifications.map((n) => n.id));
    prevNotifIdsRef.current = initialIds;

    if (allRoleNotifications.length > 0) {
      const summary = buildLoginNotificationSummary(allRoleNotifications, currentUser);
      if (getNotificationPreferences().loginPopupEnabled) {
        setShowLoginSummaryToast(true);
        // B5: Auto-hide after ~10s EXCEPT when Expired or H-1 Bulan is present
        if (!summary.hasUrgentExpiry) {
          loginTimerRef.current = window.setTimeout(() => {
            setShowLoginSummaryToast(false);
          }, AUTO_DISMISS_MS);
        }
      } else {
        setShowLoginSummaryToast(false);
      }
      playNotifSound(summary.soundType);
      triggerBellPulse();
    } else {
      setShowLoginSummaryToast(false);
    }
  }, [currentUser, allRoleNotifications, triggerBellPulse, clearToastTimers, setPanelOpenState]);

  // Detect newly incoming documents / stage transitions / newly expired items while logged in
  useEffect(() => {
    if (!currentUser?.id) return;
    if (initializedUserIdRef.current !== currentUser.id) return;

    const prevIds = prevNotifIdsRef.current;
    const newlyArrived = allRoleNotifications.filter((n) => !prevIds.has(n.id));
    prevNotifIdsRef.current = new Set(allRoleNotifications.map((n) => n.id));

    if (newlyArrived.length === 0) return;

    const hasUrgentExpiry = newlyArrived.some((item) => item.isUrgentExpiry);
    const soundType = newlyArrived.some((item) => item.soundType === 'penting')
      ? 'penting'
      : 'biasa';
    playNotifSound(soundType);
    triggerBellPulse();

    // Optional Browser Notification API (only when explicitly enabled by user)
    if (newlyArrived.length === 1) {
      const first = newlyArrived[0];
      sendBrowserNotificationIfEnabled(
        `${first.eventBadgeLabel} · Unit ${first.unit}`,
        first.notificationText
      );
    } else {
      sendBrowserNotificationIfEnabled(
        getMergedToastHeadline(newlyArrived),
        `Terdapat ${newlyArrived.length} notifikasi dokumen baru di QR Portal MHKN.`
      );
    }

    // B1: If bottom-left panel is already open, NEVER show top-right card; highlight in-panel instead.
    if (panelOpenRef.current) {
      setKindFilter('all');
      highlightAndScrollItems(newlyArrived.map((i) => i.id));
      return;
    }

    // Merge into single top-right summary card (closing login toast if still visible)
    setShowLoginSummaryToast(false);
    if (loginTimerRef.current) {
      window.clearTimeout(loginTimerRef.current);
      loginTimerRef.current = null;
    }

    const receivedAtLabel = formatWibCompactClock(new Date());
    setIncomingToast({
      id: `inc-${Date.now()}`,
      items: newlyArrived,
      receivedAtLabel,
      hasUrgentExpiry,
    });

    if (incomingTimerRef.current) {
      window.clearTimeout(incomingTimerRef.current);
      incomingTimerRef.current = null;
    }
    // B5: Auto-hide after ~10s EXCEPT when containing Expired or H-1 Bulan
    if (!hasUrgentExpiry) {
      incomingTimerRef.current = window.setTimeout(() => {
        setIncomingToast(null);
      }, AUTO_DISMISS_MS);
    }
  }, [allRoleNotifications, currentUser?.id, triggerBellPulse, highlightAndScrollItems]);

  if (!currentUser) {
    return null;
  }

  const markItemSeen = (id: string) => {
    if (!currentUser?.id) return;
    setSeenIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      saveSeenNotificationIds(currentUser.id, next);
      return next;
    });
  };

  const markAllVisibleSeen = () => {
    if (!currentUser?.id) return;
    setSeenIds((prev) => {
      const merged = Array.from(new Set([...prev, ...activeNotifications.map((n) => n.id)]));
      saveSeenNotificationIds(currentUser.id, merged);
      return merged;
    });
  };

  const handleDismissItem = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    markItemSeen(id);
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  // B1: Clicking "Lihat" on top-right card closes top-right card, opens bottom-left panel,
  // and scrolls to + highlights relevant notification(s) WITHOUT playing sound.
  const handleOpenPanelFromToast = (targetIds: string[]) => {
    clearToastTimers();
    setShowLoginSummaryToast(false);
    setIncomingToast(null);
    setKindFilter('all');
    setPanelOpenState(true);
    highlightAndScrollItems(targetIds);
  };

  const handleCloseIncomingToast = () => {
    if (incomingTimerRef.current) {
      window.clearTimeout(incomingTimerRef.current);
      incomingTimerRef.current = null;
    }
    setIncomingToast(null);
  };

  const handleCloseLoginToast = () => {
    if (loginTimerRef.current) {
      window.clearTimeout(loginTimerRef.current);
      loginTimerRef.current = null;
    }
    setShowLoginSummaryToast(false);
  };

  const handleNavigate = (item: RoleLeftNotificationItem) => {
    markItemSeen(item.id);
    if (item.targetSubTab === 'files') {
      openDocumentById(item.docId);
    } else if (item.targetSubTab === 'revisions') {
      jumpToDocuments('revisions', undefined, item.docId);
    } else {
      jumpToDocuments('approvals', undefined, item.docId);
    }
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setPanelOpenState(false);
    }
  };

  const handleToggleSound = () => {
    const next = !prefs.soundEnabled;
    setNotifSoundEnabled(next);
    if (next) {
      void unlockNotifAudio(false);
    }
  };

  const handleToggleLoginPopup = () => {
    setLoginSummaryPopupEnabled(!prefs.loginPopupEnabled);
  };

  const handleToggleBrowserNotif = async () => {
    await toggleBrowserNotifPreference(!prefs.browserNotifEnabled);
  };

  const handleEnableBlockedAudio = () => {
    void unlockNotifAudio(true);
  };

  const roleHeaderScopeLabel =
    currentUser.role === 'admin_qr'
      ? 'Seluruh Unit · Admin QR'
      : currentUser.role === 'direktur'
      ? 'Seluruh Unit · Direktur'
      : currentUser.role === 'kadiv'
      ? `Kadiv · ${currentUser.managedUnits?.length ?? 1} Unit`
      : currentUser.role === 'kadep'
      ? `Kadep · ${currentUser.managedUnits?.length ?? 1} Unit`
      : `Kanit · Unit ${currentUser.unit}`;

  const canShowTopRightIncoming = !panelOpen && incomingToast !== null;
  const canShowTopRightLoginSummary =
    !panelOpen && !incomingToast && showLoginSummaryToast && activeNotifications.length > 0;

  const loginToastTone: { tone: RoleNotifTone; eventType: RoleNotifEventType } =
    activeNotifications.length === 1
      ? { tone: activeNotifications[0].tone, eventType: activeNotifications[0].eventType }
      : getMergedToastTone(activeNotifications);

  const filterTabs: Array<{ key: LeftNotificationFilterKey; label: string; count: number }> = [
    { key: 'all', label: 'Semua', count: filterCounts.all },
    { key: 'masuk', label: 'Masuk', count: filterCounts.masuk },
    { key: 'perlu_acc', label: 'Perlu ACC', count: filterCounts.perlu_acc },
    { key: 'dikembalikan', label: 'Dikembalikan', count: filterCounts.dikembalikan },
    { key: 'disetujui', label: 'Disetujui', count: filterCounts.disetujui },
    { key: 'review', label: 'Review', count: filterCounts.review },
    { key: 'expiry', label: 'Expired', count: filterCounts.expiry },
  ];

  const loginHighlightTargets = useMemo(() => {
    const unread = activeNotifications.filter((n) => !seenSet.has(n.id));
    const source = unread.length > 0 ? unread : activeNotifications;
    return source.slice(0, 3).map((n) => n.id);
  }, [activeNotifications, seenSet]);

  return (
    <>
      {/* B1 & B5: Top-Right Summary Card — NEVER shown while bottom-left panel is open */}
      {canShowTopRightIncoming || canShowTopRightLoginSummary || prefs.audioBlocked ? (
        <div
          aria-live="polite"
          className="fixed top-[70px] lg:top-[84px] right-3 sm:right-5 z-40 w-[calc(100vw-24px)] sm:w-[380px] flex flex-col gap-2.5 pointer-events-none"
        >
          {/* Incoming New Document / Stage-Transition Summary Card */}
          {canShowTopRightIncoming && incomingToast && (
            <div
              role="status"
              className="pointer-events-auto rounded-[20px] ios-glass border border-white/95 bg-white/95 shadow-[0_14px_34px_rgba(0,101,164,0.2)] p-3.5 space-y-2"
            >
              {incomingToast.items.length === 1 ? (
                (() => {
                  const docItem = incomingToast.items[0];
                  const vis = getToneVisuals(docItem.tone, docItem.eventType);
                  return (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${vis.iconWrap}`}
                          >
                            {renderEventIcon(docItem.eventType)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold leading-none ${vis.badge}`}
                              >
                                {docItem.eventBadgeLabel}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                {formatWibDateTime(docItem.timestamp)}
                              </span>
                            </div>
                            <p className="mt-1 text-xs font-bold text-slate-900 leading-snug line-clamp-2">
                              {docItem.docTitle}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleCloseIncomingToast}
                          aria-label="Tutup pemberitahuan dokumen baru"
                          className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="pl-9 space-y-1">
                        <p className="text-[11px] text-slate-600">
                          {docItem.docCategoryLabel} · Unit {docItem.unit}
                          {docItem.actorName ? (
                            <>
                              {' '}
                              ·{' '}
                              <span className="font-semibold text-slate-700">
                                {getActorPrefix(docItem.eventType)}: {docItem.actorName}
                              </span>
                            </>
                          ) : null}
                        </p>
                        {docItem.noteSummary && (
                          <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200/70 rounded-xl px-2.5 py-1 leading-snug line-clamp-2">
                            Catatan: {docItem.noteSummary}
                          </p>
                        )}
                        <div className="pt-1 flex items-center justify-between gap-2">
                          <span className="text-[10.5px] text-slate-400 truncate">
                            {docItem.stageLabel}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleOpenPanelFromToast([docItem.id])}
                            className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#0065A4] to-[#0284C7] hover:opacity-95 px-3.5 py-1 text-[11px] font-bold text-white shadow-xs transition-all shrink-0"
                          >
                            <span>Lihat</span>
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </>
                  );
                })()
              ) : (
                (() => {
                  const merged = getMergedToastTone(incomingToast.items);
                  const vis = getToneVisuals(merged.tone, merged.eventType);
                  return (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${vis.iconWrap}`}
                          >
                            <BellRing className="w-3.5 h-3.5" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-xs font-bold text-slate-900">
                                {getMergedToastHeadline(incomingToast.items)}
                              </p>
                              <span className="font-mono text-[10px] text-slate-400">
                                {incomingToast.receivedAtLabel}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-600 line-clamp-2">
                              {incomingToast.items
                                .slice(0, 2)
                                .map((i) => `${i.docTitle} (${i.unit})`)
                                .join(' · ')}
                              {incomingToast.items.length > 2
                                ? ` +${incomingToast.items.length - 2} lainnya`
                                : ''}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleCloseIncomingToast}
                          aria-label="Tutup pemberitahuan dokumen baru"
                          className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="pl-9 flex items-center justify-between gap-2">
                        <span className="text-[10.5px] text-slate-400 truncate">
                          {roleHeaderScopeLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenPanelFromToast(incomingToast.items.map((i) => i.id))
                          }
                          className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#0065A4] to-[#0284C7] hover:opacity-95 px-3.5 py-1 text-[11px] font-bold text-white shadow-xs transition-all shrink-0"
                        >
                          <span>Lihat</span>
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    </>
                  );
                })()
              )}
            </div>
          )}

          {/* Login / Account Open Summary Card (single card when first opening account) */}
          {canShowTopRightLoginSummary &&
            (() => {
              const singleItem =
                activeNotifications.length === 1 ? activeNotifications[0] : null;
              const vis = getToneVisuals(loginToastTone.tone, loginToastTone.eventType);
              return (
                <div
                  role="status"
                  className="pointer-events-auto rounded-[20px] ios-glass border border-white/95 bg-white/95 shadow-[0_14px_34px_rgba(0,101,164,0.18)] p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${vis.iconWrap}`}
                      >
                        {singleItem
                          ? renderEventIcon(singleItem.eventType)
                          : loginSummary.hasUrgentExpiry
                          ? <AlertTriangle className="w-3.5 h-3.5" />
                          : <Bell className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0">
                        {singleItem ? (
                          <>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold leading-none ${vis.badge}`}
                              >
                                {singleItem.eventBadgeLabel}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                {formatWibDateTime(singleItem.timestamp)}
                              </span>
                            </div>
                            <p className="mt-1 text-xs font-bold text-slate-900 leading-snug line-clamp-2">
                              {singleItem.docTitle}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-600">
                              {singleItem.docCategoryLabel} · Unit {singleItem.unit}
                              {singleItem.actorName
                                ? ` · ${getActorPrefix(singleItem.eventType)}: ${singleItem.actorName}`
                                : ''}
                            </p>
                            {singleItem.noteSummary && (
                              <p className="mt-1 text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200/70 rounded-xl px-2.5 py-1 leading-snug line-clamp-2">
                                Catatan: {singleItem.noteSummary}
                              </p>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-xs font-bold text-slate-900">
                                {loginSummary.headline}
                              </p>
                              <span className="font-mono text-[10px] text-slate-400">
                                {formatWibCompactClock(serverNow)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                              {loginSummary.message}
                            </p>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleCloseLoginToast}
                      aria-label="Tutup ringkasan notifikasi"
                      className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="pl-9 flex flex-wrap items-center justify-between gap-2">
                    {prefs.audioBlocked ? (
                      <button
                        type="button"
                        onClick={handleEnableBlockedAudio}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 hover:text-amber-900 underline underline-offset-2"
                      >
                        <Volume2 className="w-3 h-3 shrink-0" />
                        <span>Klik di sini untuk mengaktifkan suara notifikasi</span>
                      </button>
                    ) : (
                      <span className="text-[10.5px] text-slate-400">{roleHeaderScopeLabel}</span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenPanelFromToast(loginHighlightTargets)}
                      className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#0065A4] to-[#0284C7] hover:opacity-95 px-3.5 py-1 text-[11px] font-bold text-white shadow-xs transition-all shrink-0"
                    >
                      <span>Lihat</span>
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })()}

          {/* Standalone Audio Unlock Nudge if blocked and Login Summary Card is not showing */}
          {prefs.audioBlocked && !canShowTopRightLoginSummary && (
            <button
              type="button"
              onClick={handleEnableBlockedAudio}
              className="pointer-events-auto self-end inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50/95 backdrop-blur-md px-3.5 py-1.5 text-[11px] font-semibold text-amber-800 shadow-md hover:bg-amber-100 transition-colors"
            >
              <Volume2 className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              <span>Klik di sini untuk mengaktifkan suara notifikasi</span>
            </button>
          )}
        </div>
      ) : null}

      {/* B1 & B6: Bottom-Left Notification Panel (starts closed; badge follows unread count) */}
      {(activeNotifications.length > 0 || panelOpen) &&
        (!panelOpen ? (
          <button
            type="button"
            onClick={() => setPanelOpenState(true)}
            aria-label={`Buka panel notifikasi dokumen (${unseenCount} belum dibaca)`}
            className="fixed left-3 lg:left-[292px] bottom-16 lg:bottom-4 z-30 inline-flex items-center gap-2 rounded-full ios-glass border border-white/95 px-3.5 py-2 text-xs font-bold text-[#004E82] shadow-lg hover:bg-white transition-all"
          >
            <Bell
              className={`w-3.5 h-3.5 text-[#0065A4] ${localBellShaking ? 'animate-bell-ring' : ''}`}
            />
            <span>Notifikasi</span>
            {unseenCount > 0 && (
              <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-rose-500 text-white font-mono text-[10px] font-bold tabular-nums inline-flex items-center justify-center">
                {unseenCount > 99 ? '99+' : unseenCount}
              </span>
            )}
          </button>
        ) : (
          <aside
            aria-label="Panel Notifikasi Dokumen"
            className="fixed left-3 lg:left-[292px] bottom-16 lg:bottom-4 z-30 w-[calc(100vw-24px)] sm:w-[370px] max-h-[460px] flex flex-col rounded-[22px] ios-glass border border-white/95 shadow-[0_14px_38px_rgba(0,101,164,0.18)] overflow-hidden"
          >
            {/* Header + Speaker Toggle + Quick Settings Toggle + Close X */}
            <div className="px-3.5 py-2.5 bg-gradient-to-r from-[#0065A4] to-[#0284C7] text-white flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-full bg-white/20 flex items-center justify-center shrink-0">
                  <Bell
                    className={`w-3.5 h-3.5 text-white ${localBellShaking ? 'animate-bell-ring' : ''}`}
                  />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-bold leading-tight truncate">Notifikasi Dokumen</p>
                  <p className="text-[10px] text-white/80 truncate">{roleHeaderScopeLabel}</p>
                </div>
                {unseenCount > 0 && (
                  <span
                    title={`${unseenCount} belum dibaca dari ${activeNotifications.length} aktif`}
                    className="ml-0.5 min-w-[20px] h-5 px-1.5 rounded-full bg-white text-[#0065A4] font-mono text-[10px] font-extrabold tabular-nums inline-flex items-center justify-center shrink-0"
                  >
                    {unseenCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {unseenCount > 0 && (
                  <button
                    type="button"
                    onClick={markAllVisibleSeen}
                    title="Tandai semua sudah dibaca"
                    className="rounded-full bg-white/15 hover:bg-white/30 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors whitespace-nowrap"
                  >
                    Tandai dibaca
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={
                    prefs.soundEnabled
                      ? 'Senyapkan suara notifikasi'
                      : 'Aktifkan suara notifikasi'
                  }
                  title={
                    prefs.soundEnabled ? 'Suara notifikasi aktif' : 'Suara notifikasi senyap'
                  }
                  className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                    prefs.soundEnabled
                      ? 'bg-white/15 hover:bg-white/30 text-white'
                      : 'bg-rose-500/80 hover:bg-rose-500 text-white'
                  }`}
                >
                  {prefs.soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                  aria-label="Pengaturan ringkas notifikasi"
                  aria-expanded={settingsOpen}
                  title="Pengaturan notifikasi"
                  className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                    settingsOpen
                      ? 'bg-white text-[#0065A4]'
                      : 'bg-white/15 hover:bg-white/30 text-white'
                  }`}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setPanelOpenState(false)}
                  aria-label="Tutup panel notifikasi"
                  title="Tutup panel notifikasi"
                  className="w-6 h-6 rounded-full bg-white/15 hover:bg-white/30 flex items-center justify-center text-white transition-colors shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Compact Settings Drawer inside Notification Panel */}
            {settingsOpen && (
              <div className="px-3.5 py-2.5 bg-sky-50/90 border-b border-slate-200/70 space-y-2 text-[11px] shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">Suara notifikasi</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.soundEnabled}
                    onClick={handleToggleSound}
                    className={`rounded-full px-2.5 py-0.5 font-bold transition-colors ${
                      prefs.soundEnabled
                        ? 'bg-[#00A63E] text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {prefs.soundEnabled ? 'Aktif' : 'Senyap'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">Pop-up ringkasan saat login</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.loginPopupEnabled}
                    onClick={handleToggleLoginPopup}
                    className={`rounded-full px-2.5 py-0.5 font-bold transition-colors ${
                      prefs.loginPopupEnabled
                        ? 'bg-[#0065A4] text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {prefs.loginPopupEnabled ? 'Aktif' : 'Nonaktif'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-700 block">Notifikasi browser</span>
                    {browserPerm === 'denied' && (
                      <span className="text-[10px] text-rose-600">
                        Izin diblokir di pengaturan browser
                      </span>
                    )}
                    {browserPerm === 'unsupported' && (
                      <span className="text-[10px] text-slate-400">
                        Tidak didukung browser ini
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.browserNotifEnabled}
                    disabled={browserPerm === 'unsupported' || browserPerm === 'denied'}
                    onClick={() => void handleToggleBrowserNotif()}
                    className={`rounded-full px-2.5 py-0.5 font-bold transition-colors disabled:opacity-45 shrink-0 ${
                      prefs.browserNotifEnabled
                        ? 'bg-[#0065A4] text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {prefs.browserNotifEnabled ? 'Aktif' : 'Nonaktif'}
                  </button>
                </div>
              </div>
            )}

            {/* B6: Category Filter Strip (Semua, Masuk, Perlu ACC, Dikembalikan, Disetujui, Review, Expired) */}
            <div className="px-3 py-2 bg-white/75 border-b border-slate-200/70 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
              {filterTabs.map((tab) => {
                const isActive = kindFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setKindFilter(tab.key)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      isActive
                        ? 'bg-[#0065A4] text-white shadow-xs'
                        : 'bg-white/80 text-slate-600 hover:bg-white hover:text-[#0065A4] border border-slate-200/70'
                    }`}
                  >
                    {tab.label} ({tab.count})
                  </button>
                );
              })}
            </div>

            {/* Scrollable Notification List */}
            <div className="flex-1 overflow-y-auto bg-white/70 divide-y divide-slate-200/60">
              {displayedItems.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  Tidak ada notifikasi pada kategori ini.
                </div>
              ) : (
                displayedItems.map((item) => {
                  const isUnseen = !seenSet.has(item.id);
                  const isHighlighted = highlightedIds.includes(item.id);
                  const vis = getToneVisuals(item.tone, item.eventType);

                  return (
                    <div
                      key={item.id}
                      ref={(el) => {
                        itemRefs.current[item.id] = el;
                      }}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleNavigate(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleNavigate(item);
                        }
                      }}
                      className={`group px-3.5 py-2.5 hover:bg-white/95 transition-all cursor-pointer flex items-start gap-2.5 border-l-[3px] ${
                        isHighlighted
                          ? 'border-l-[#0065A4] bg-sky-100/80 ring-2 ring-inset ring-[#0065A4]/45'
                          : isUnseen
                          ? vis.unseenRow
                          : 'border-l-transparent'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-6 h-6 rounded-full flex items-center justify-center shrink-0 relative ${vis.iconWrap}`}
                      >
                        {renderEventIcon(item.eventType)}
                        {isUnseen && (
                          <span
                            aria-label="Belum dibaca"
                            className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-white ${vis.dot}`}
                          />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5 flex-wrap">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold leading-none ${vis.badge}`}
                          >
                            {item.eventBadgeLabel}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {formatWibDateTime(item.timestamp)}
                          </span>
                        </div>

                        <p className="mt-1 text-xs font-bold text-slate-900 leading-snug group-hover:text-[#0065A4] transition-colors">
                          {item.notificationText}
                        </p>

                        {item.noteSummary && (
                          <p className="mt-1 text-[10.5px] text-amber-800 bg-amber-50/85 border border-amber-200/70 rounded-lg px-2 py-0.5 leading-snug line-clamp-2">
                            Catatan: {item.noteSummary}
                          </p>
                        )}

                        <p className="mt-0.5 font-mono text-[10px] text-slate-500 truncate">
                          {item.docNumber} · {item.docCategoryLabel} · Unit {item.unit}
                        </p>

                        <div className="mt-1 flex items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center gap-1 text-[10.5px] font-semibold ${vis.accentText}`}
                          >
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>{item.remainingLabel}</span>
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-[#0065A4] opacity-85 group-hover:opacity-100">
                            <span>Buka</span>
                            <ChevronRight className="w-3 h-3" />
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => handleDismissItem(e, item.id)}
                        aria-label={`Tutup notifikasi ${item.docTitle}`}
                        title="Tutup notifikasi ini"
                        className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        ))}
    </>
  );
};
