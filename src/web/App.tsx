// src/web/App.tsx
// Controller: composes useUiStore + data hooks + useKeyboardNav, owns view/selection
// state, wires AppShell, HelpOverlay, ToastViewport, SearchBox focus, and the
// aria-live region for action results (DESIGN Section 7).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { AppShell, useIsMobile, type ActivePane } from './components/AppShell';
import { HelpOverlay } from './components/HelpOverlay';
import { LinkJumpBar } from './components/LinkJumpBar';
import { useLinkJump } from './hooks/useLinkJump';
import { Toast, ToastViewport } from './components/Toast';
import { SearchBox } from './components/SearchBox';
import { RefreshAllButton } from './components/RefreshAllButton';
import type { PaneState } from './components/paneState';

import {
  uiStore,
  useUiStore,
  useToasts,
  dismissToast,
  toast,
  selectionToViewKey,
  type Selection,
} from './hooks/useUiStore';
import { useTheme } from './hooks/useTheme';
import { useFeeds, useAddFeed, useDeleteFeed, useRefreshFeed, useRefreshAll } from './hooks/useFeeds';
import {
  useItemsList,
  useItem,
  useDebouncedSearch,
  useToggleRead,
  useToggleStar,
  useMarkAllRead,
  useAutoMarkRead,
  useSyncedSelection,
  setDebouncedQ,
} from './hooks/useItems';
import { useOpml } from './hooks/useOpml';
import { useKeyboardNav, type SidebarTarget } from './hooks/useKeyboardNav';
import type { ItemSummary } from '../shared/types';

// The PaneState contract lives in ./components/paneState (shared with the panes).
// The controller builds these objects; the panes render against them.

const SMART_VIEW_TARGETS: SidebarTarget[] = [
  { kind: 'unread' },
  { kind: 'all' },
  { kind: 'starred' },
];

/** Left-to-right pane order for h/l horizontal focus movement. */
const PANE_ORDER: ActivePane[] = ['sidebar', 'list', 'reader'];

export function App() {
  const ui = useUiStore();
  const { selection, selectedItemId, searchText, helpOpen } = ui;
  const { theme, resolved, setTheme, cycleTheme } = useTheme();
  const reduceMotion = useReducedMotion();
  const isMobile = useIsMobile();
  const [activePane, setActivePane] = useState<ActivePane>('list');
  const [openedArticle, setOpenedArticle] = useState<ItemSummary | null>(null);
  const mobileReading = isMobile && activePane === 'reader';
  const readerId = mobileReading ? openedArticle?.id ?? selectedItemId : selectedItemId;

  const debouncedQ = useDebouncedSearch();
  // Mirror the debounced query into the items module so optimistic onMutate can
  // look up the active list by key.
  useEffect(() => {
    setDebouncedQ(debouncedQ);
  }, [debouncedQ]);

  const activeView = selectionToViewKey(selection);

  /* ---- Data ---- */
  const feedsQuery = useFeeds();
  const itemsQuery = useItemsList(activeView, debouncedQ);
  const itemQuery = useItem(!isMobile || mobileReading ? readerId : null);

  const items = useMemo(() => itemsQuery.data?.items ?? [], [itemsQuery.data]);
  useEffect(() => {
    if (!mobileReading) setOpenedArticle(null);
    else if (!openedArticle) {
      // The reader can also become single-pane when a desktop window narrows.
      setOpenedArticle(items.find(it => it.id === selectedItemId) ?? null);
    }
  }, [mobileReading, openedArticle, items, selectedItemId]);
  const readerItems = useMemo(() => {
    if (!mobileReading || !openedArticle || items.some(it => it.id === openedArticle.id)) {
      return items;
    }
    // A refresh may remove the current row from Unread or Starred. Keep its
    // place among the remaining results using the list API's date/id ordering.
    const current = itemQuery.data?.item ?? openedArticle;
    const index = items.findIndex(it => it.publishedAt < current.publishedAt ||
      (it.publishedAt === current.publishedAt && it.id < current.id));
    return index < 0 ? [...items, current] : [...items.slice(0, index), current, ...items.slice(index)];
  }, [items, openedArticle, mobileReading, itemQuery.data]);
  const readerIndex = mobileReading ? readerItems.findIndex(it => it.id === readerId) : -1;

  const reader = useMemo<{ html: string; hrefs: string[] }>(() => {
    const item = itemQuery.data?.item;
    const html = item?.contentHtml;
    if (!html) return { html: '', hrefs: [] };
    const base = item.link ?? undefined;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const hrefs: string[] = [];
    for (const a of doc.querySelectorAll('a[href]')) {
      const raw = a.getAttribute('href')?.trim();
      if (!raw) continue;
      let url: URL;
      try {
        url = new URL(raw, base);
      } catch {
        continue;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') {
        continue;
      }
      hrefs.push(url.href);
      const num = hrefs.length;
      a.setAttribute('href', url.href);
      a.setAttribute('data-linknum', String(num));
      const sup = doc.createElement('sup');
      sup.className = 'linknum';
      sup.setAttribute('aria-hidden', 'true');
      sup.textContent = `[${num}]`;
      a.after(sup);
    }
    return { html: doc.body.innerHTML, hrefs };
  }, [itemQuery.data]);

  /* ---- Mutations ---- */
  const addFeed = useAddFeed();
  const deleteFeed = useDeleteFeed();
  const refreshFeed = useRefreshFeed();
  const refreshAll = useRefreshAll();
  const toggleRead = useToggleRead();
  const toggleStar = useToggleStar(activeView);
  const markAllRead = useMarkAllRead();
  const autoMarkRead = useAutoMarkRead();
  const opml = useOpml();

  const pendingReadRef = useRef<ItemSummary | null>(null);
  const flushPendingRead = useCallback(() => {
    const pending = pendingReadRef.current;
    pendingReadRef.current = null;
    if (pending) autoMarkRead(pending);
  }, [autoMarkRead]);
  const setPendingRead = useCallback((item: ItemSummary | undefined) => {
    pendingReadRef.current = item && !item.isRead ? item : null;
  }, []);

  /* Keep selection valid against the live filtered list. Any auto-selected row is
     displayed by the reader pane on >=768px, so it becomes the pending mark-on-leave
     item — including the row a refetch or search reshuffle lands on, or j/k could
     never mark it. Only a deliberate view entry also flushes the item left behind;
     reshuffles never mark or flush, they just rotate the pending item (see
     useSyncedSelection). */
  const onAutoSelect = useCallback(
    (item: ItemSummary | undefined, isViewEntry: boolean) => {
      if (isMobile) return;
      if (isViewEntry) flushPendingRead();
      setPendingRead(item);
    },
    [isMobile, flushPendingRead, setPendingRead],
  );
  useSyncedSelection(activeView, debouncedQ, onAutoSelect);

  /* ---- Toasts + aria-live ---- */
  const toasts = useToasts();
  const [liveMessage, setLiveMessage] = useState('');
  const announce = useCallback((message: string) => {
    // Clear then set so repeated identical messages are still announced.
    setLiveMessage('');
    requestAnimationFrame(() => setLiveMessage(message));
  }, []);

  /* ---- Mobile pane routing ---- */
  const goToPane = useCallback((pane: ActivePane) => setActivePane(pane), []);
  const onBack = useCallback(() => {
    setActivePane((p) => (p === 'reader' ? 'list' : 'sidebar'));
  }, []);

  /* ---- Refs for focus management ---- */
  const searchInputRef = useRef<HTMLInputElement>(null);
  const readerRef = useRef<HTMLElement>(null);

  /* ---- Selection / sidebar actions ---- */
  const enterListFromSidebar = useCallback(() => {
    if (isMobile) return;
    const active = document.activeElement as HTMLElement | null;
    const sidebarEl = document.querySelector('aside[aria-label="Feeds"]');
    if (!active || !sidebarEl?.contains(active)) return;
    document.getElementById('articles')?.focus({ preventScroll: true });
  }, [isMobile]);

  const selectView = useCallback(
    (kind: 'all' | 'unread' | 'starred') => {
      uiStore.setSelection({ kind });
      goToPane('list');
    },
    [goToPane],
  );

  const selectFeed = useCallback(
    (feedId: number) => {
      uiStore.setSelection({ kind: 'feed', feedId });
      goToPane('list');
    },
    [goToPane],
  );

  const onClickSelectView = useCallback(
    (kind: 'all' | 'unread' | 'starred') => {
      selectView(kind);
      enterListFromSidebar();
    },
    [selectView, enterListFromSidebar],
  );

  const onClickSelectFeed = useCallback(
    (feedId: number) => {
      selectFeed(feedId);
      enterListFromSidebar();
    },
    [selectFeed, enterListFromSidebar],
  );

  const selectItem = useCallback((id: number) => {
    uiStore.setSelectedItemId(id);
  }, []);

  /* On >=768px the reader pane renders the selection, so deliberate nav (j/k/n/g/G)
     displays the item — but only switching away marks it: the item left behind
     flushes, the arrived item becomes pending. Incidental selection (row focus, e.g.
     clicking a row's star button) goes through selectItem and never marks; on mobile
     the reader is a separate routed pane, so only opening marks. */
  const selectItemFromNav = useCallback(
    (id: number) => {
      uiStore.setSelectedItemId(id);
      if (isMobile) return;
      if (pendingReadRef.current?.id === id) return;
      flushPendingRead();
      setPendingRead(items.find((it) => it.id === id));
    },
    [isMobile, items, flushPendingRead, setPendingRead],
  );

  const openReader = useCallback(
    (id: number) => {
      uiStore.setSelectedItemId(id);
      if (pendingReadRef.current?.id === id) pendingReadRef.current = null;
      else flushPendingRead();
      const item = readerItems.find((it) => it.id === id);
      if (isMobile && item) setOpenedArticle(item);
      autoMarkRead(item); // idempotent; skips if already read
      goToPane('reader');
    },
    [readerItems, isMobile, autoMarkRead, flushPendingRead, goToPane],
  );

  /* ---- Ordered sidebar targets for J/K cycling ---- */
  const sidebarTargets: SidebarTarget[] = useMemo(() => {
    const feeds = feedsQuery.data?.feeds ?? [];
    return [...SMART_VIEW_TARGETS, ...feeds.map((f) => ({ kind: 'feed', feedId: f.id }) as const)];
  }, [feedsQuery.data]);

  const currentSidebarIndex = useMemo(() => {
    return sidebarTargets.findIndex((t) =>
      t.kind === 'feed'
        ? selection.kind === 'feed' && selection.feedId === t.feedId
        : selection.kind === t.kind,
    );
  }, [sidebarTargets, selection]);

  const selectSidebar = useCallback(
    (target: SidebarTarget) => {
      if (target.kind === 'feed') selectFeed(target.feedId);
      else selectView(target.kind);
    },
    [selectFeed, selectView],
  );

  /* ---- Item-state actions ---- */
  const onToggleRead = useCallback(
    (id: number) => {
      if (pendingReadRef.current?.id === id) pendingReadRef.current = null;
      const item = readerItems.find((it) => it.id === id);
      const next = !(item?.isRead ?? false);
      toggleRead.mutate({ id, isRead: next });
      announce(next ? 'Marked read' : 'Marked unread');
    },
    [readerItems, toggleRead, announce],
  );

  const onToggleStar = useCallback(
    (id: number) => {
      const item = readerItems.find((it) => it.id === id);
      const next = !(item?.isStarred ?? false);
      toggleStar.mutate({ id, isStarred: next });
      announce(next ? 'Starred' : 'Unstarred');
    },
    [readerItems, toggleStar, announce],
  );

  const onMarkAllRead = useCallback(() => {
    pendingReadRef.current = null;
    const snapshotIds = items.filter((it) => !it.isRead).map((it) => it.id);
    const vars =
      selection.kind === 'feed'
        ? { feedId: selection.feedId }
        : { view: selection.kind };
    markAllRead.mutate(vars);
    announce(`Marked read, ${snapshotIds.length} items`);
    // DESIGN Section 7/8: offer an Undo toast that re-marks the snapshot unread.
    if (snapshotIds.length > 0) {
      toast({
        kind: 'success',
        message: `Marked read, ${snapshotIds.length} items`,
        action: {
          label: 'Undo',
          onClick: () => {
            for (const id of snapshotIds) toggleRead.mutate({ id, isRead: false });
          },
        },
      });
    }
  }, [items, selection, markAllRead, toggleRead, announce]);

  const onRefreshCurrent = useCallback(() => {
    // A specific feed: refresh it. On a smart view: refresh the selected item's feed,
    // else refresh all.
    if (selection.kind === 'feed') {
      refreshFeed.mutate(selection.feedId);
      return;
    }
    const selected = items.find((it) => it.id === selectedItemId);
    if (selected) refreshFeed.mutate(selected.feedId);
    else refreshAll.mutate();
  }, [selection, items, selectedItemId, refreshFeed, refreshAll]);

  const onRefreshAll = useCallback(() => {
    refreshAll.mutate();
    announce('Refreshing all feeds');
  }, [refreshAll, announce]);

  const onOpenOriginal = useCallback((item: ItemSummary) => {
    if (item.link) window.open(item.link, '_blank', 'noopener,noreferrer');
  }, []);

  const openLink = useCallback((href: string) => {
    window.open(href, '_blank', 'noopener,noreferrer');
  }, []);
  const linkJump = useLinkJump(reader.hrefs, openLink, helpOpen);

  useEffect(() => {
    const root = readerRef.current?.querySelector('.reader-prose');
    if (!root) return;
    root.classList.toggle('link-jump-active', linkJump.active);
    root
      .querySelectorAll('a.iread-link-target')
      .forEach((el) => el.classList.remove('iread-link-target'));
    if (linkJump.active && linkJump.buffer) {
      const target = root.querySelector(`a[data-linknum="${linkJump.buffer}"]`);
      if (target) {
        target.classList.add('iread-link-target');
        const glide = readerScroll.current;
        if (glide.raf) {
          cancelAnimationFrame(glide.raf);
          glide.raf = 0;
        }
        target.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }
  }, [linkJump.active, linkJump.buffer, reader.html, reduceMotion]);

  useEffect(() => {
    if (linkJump.active) {
      announce('Link jump: type a link number, Enter to open, Escape to cancel');
    }
  }, [linkJump.active, announce]);

  const onDeleteFeed = useCallback(
    (id: number) => {
      if (pendingReadRef.current?.feedId === id) pendingReadRef.current = null;
      deleteFeed.mutate(id);
    },
    [deleteFeed],
  );

  /* ---- Search / theme / help / escape ---- */
  const onSearchChange = useCallback((value: string) => {
    uiStore.setSearchText(value);
    if (isMobile) goToPane('list');
  }, [isMobile, goToPane]);

  const onClearSearch = useCallback(() => {
    uiStore.clearSearch();
  }, []);

  const focusSearch = useCallback(() => {
    const el = searchInputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  const toggleHelp = useCallback(() => {
    uiStore.toggleHelp();
  }, []);

  const focusSelectedRow = useCallback(() => {
    const row = document.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"]',
    );
    row?.focus();
  }, []);

  /* ---- Horizontal pane focus (h/l, DESIGN Section 7) ---- */
  const focusPane = useCallback((pane: ActivePane) => {
    if (pane === 'sidebar') {
      // The selected feed row, else the active smart view, else any button.
      const root = document.querySelector('aside[aria-label="Feeds"]');
      const target =
        root?.querySelector<HTMLElement>('[aria-current="true"]') ??
        root?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
        root?.querySelector<HTMLElement>('button');
      target?.focus();
    } else if (pane === 'list') {
      // The roving-tabindex row (selected, else first).
      document.querySelector<HTMLElement>('#articles [tabindex="0"]')?.focus();
    } else {
      readerRef.current?.focus();
    }
  }, []);

  /* Momentum-style reader scrolling for j/k/Arrow (line) and f/b (full page). Each
     press nudges a target; one rAF loop eases the live scrollTop toward it, so holding
     the key glides continuously instead of stepping. Reduced motion -> instant jump. */
  const readerScroll = useRef({ target: 0, raf: 0 });
  const scrollReader = useCallback(
    (dir: -1 | 1, amount: 'line' | 'page' | 'edge' = 'line') => {
      const el = readerRef.current;
      if (!el) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      // Full page keeps a sliver of overlap (0.9) for reading continuity.
      const frac = amount === 'page' ? 0.9 : 0.16;
      const step = Math.max(48, Math.round(el.clientHeight * frac));
      const edge = dir < 0 ? 0 : max;

      if (reduceMotion) {
        el.scrollTop =
          amount === 'edge' ? edge : Math.max(0, Math.min(max, el.scrollTop + dir * step));
        return;
      }

      const s = readerScroll.current;
      // Re-seed the target from the live position whenever no glide is in flight, so
      // manual wheel/trackpad scrolling and article changes stay in sync.
      if (!s.raf) s.target = el.scrollTop;
      s.target = amount === 'edge' ? edge : Math.max(0, Math.min(max, s.target + dir * step));

      const tick = () => {
        const node = readerRef.current;
        // A glide belongs to the article where the key was pressed.
        if (node !== el) {
          s.raf = 0;
          return;
        }
        const diff = s.target - node.scrollTop;
        if (Math.abs(diff) <= 1) {
          node.scrollTop = s.target;
          s.raf = 0;
          return;
        }
        const ease = diff * 0.22;
        // Guarantee >= 1px of progress so an integer-snapped scrollTop can't stall.
        node.scrollTop = node.scrollTop + (Math.abs(ease) < 1 ? Math.sign(diff) : ease);
        s.raf = requestAnimationFrame(tick);
      };
      if (!s.raf) s.raf = requestAnimationFrame(tick);
    },
    [reduceMotion],
  );

  /** Move DOM focus onto the freshly selected feed/view after a sidebar j/k. */
  const onSidebarFocusFollow = useCallback(() => {
    // One frame so the sidebar re-renders the new aria-current/aria-pressed target first.
    requestAnimationFrame(() => focusPane('sidebar'));
  }, [focusPane]);

  const detectPane = useCallback((): ActivePane => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) {
      if (readerRef.current?.contains(active)) return 'reader';
      if (document.querySelector('aside[aria-label="Feeds"]')?.contains(active)) return 'sidebar';
      if (document.getElementById('articles')?.contains(active)) return 'list';
    }
    // Focus is in the topbar or nowhere: fall back to the routed pane (authoritative
    // on < 768px, the last-known pane on desktop).
    return activePane;
  }, [activePane]);

  const onMovePaneFocus = useCallback(
    (delta: -1 | 1) => {
      const current = detectPane();
      const idx = PANE_ORDER.indexOf(current);
      const next = PANE_ORDER[Math.max(0, Math.min(PANE_ORDER.length - 1, idx + delta))]!;
      if (next === current) return;
      if (isMobile && next === 'reader') {
        if (selectedItemId == null) return;
        openReader(selectedItemId);
      } else {
        goToPane(next);
      }
      // One frame so the mobile router can mount the target pane before focusing.
      requestAnimationFrame(() => focusPane(next));
    },
    [detectPane, goToPane, focusPane, isMobile, selectedItemId, openReader],
  );

  const onEscape = useCallback(() => {
    // Priority: (1) close help; (2) clear search + blur to list;
    // (3) if reader focused, return focus to the selected row; (4) no-op.
    if (uiStore.getState().helpOpen) {
      uiStore.setHelpOpen(false);
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const searchEl = searchInputRef.current;
    if (searchEl && active === searchEl) {
      uiStore.clearSearch();
      searchEl.blur();
      focusSelectedRow();
      return;
    }
    const readerEl = document.querySelector('[aria-label="Reader"]');
    if (active && readerEl && readerEl.contains(active)) {
      focusSelectedRow();
      return;
    }
    // no-op
  }, [focusSelectedRow]);

  /* ---- Keyboard nav ---- */
  useKeyboardNav({
    items: readerItems,
    selectedItemId: mobileReading ? readerId : selectedItemId,
    onSelectItem: mobileReading ? openReader : selectItemFromNav,
    onOpenReader: openReader,
    sidebarTargets,
    currentSidebarIndex,
    onSelectSidebar: selectSidebar,
    onMovePaneFocus,
    getFocusedPane: detectPane,
    onScrollReader: scrollReader,
    onSidebarFocusFollow,
    onToggleRead,
    onToggleStar,
    onMarkAllRead,
    onRefreshCurrent,
    onRefreshAll,
    onOpenOriginal,
    onFocusSearch: focusSearch,
    onEscape,
    onToggleHelp: toggleHelp,
    onCycleTheme: cycleTheme,
    announce,
    disabled: helpOpen,
  });

  /* ---- Derived pane states (DESIGN Section 6) ---- */
  const listState = useMemo<PaneState>(() => {
    if (itemsQuery.isLoading) return { status: 'loading' };
    if (itemsQuery.isError) {
      return {
        status: 'error',
        errorMessage: itemsQuery.error?.message ?? 'Could not load articles.',
        onRetry: () => itemsQuery.refetch(),
      };
    }
    if (items.length === 0) {
      let emptyKind: PaneState['emptyKind'];
      if (debouncedQ) emptyKind = 'search-no-match';
      else if (selection.kind === 'unread') emptyKind = 'unread-clear';
      else if (selection.kind === 'starred') emptyKind = 'starred-empty';
      else if (selection.kind === 'feed') emptyKind = 'feed-empty';
      else emptyKind = 'feed-empty';
      return { status: 'empty', emptyKind };
    }
    return { status: 'ready' };
  }, [itemsQuery, items, debouncedQ, selection]);

  const readerState = useMemo<PaneState>(() => {
    if (readerId == null) return { status: 'empty', emptyKind: 'no-feed' };
    if (itemQuery.isLoading) return { status: 'loading' };
    if (itemQuery.isError) {
      return {
        status: 'error',
        errorMessage: itemQuery.error?.message ?? 'Could not open this article.',
        onRetry: () => itemQuery.refetch(),
      };
    }
    return { status: 'ready' };
  }, [readerId, itemQuery]);

  const sidebarState = useMemo<PaneState>(() => {
    if (feedsQuery.isLoading) return { status: 'loading' };
    if (feedsQuery.isError) {
      return {
        status: 'error',
        errorMessage: feedsQuery.error?.message ?? 'Could not load your feeds.',
        onRetry: () => feedsQuery.refetch(),
      };
    }
    if ((feedsQuery.data?.feeds.length ?? 0) === 0) return { status: 'empty' };
    return { status: 'ready' };
  }, [feedsQuery]);

  /* ---- Mobile back breadcrumb label ---- */
  const backLabel = activePane === 'reader' ? 'List' : 'Feeds';

  /* ---- Topbar content (SearchBox + Help; Sidebar hosts refresh/OPML/theme) ---- */
  const topbar = (
    <>
      <SearchBox
        ref={searchInputRef}
        value={searchText}
        onChange={onSearchChange}
        onClear={onClearSearch}
      />
      <RefreshAllButton pending={refreshAll.isPending} onClick={onRefreshAll} />
      <button
        type="button"
        onClick={toggleHelp}
        aria-label="Keyboard shortcuts"
        className="rounded-md px-2 py-1 text-text-secondary hover:bg-surface"
      >
        <kbd className="text-xs">?</kbd>
      </button>
    </>
  );

  const feeds = feedsQuery.data?.feeds ?? [];
  const totals = feedsQuery.data?.totals ?? { all: 0, unread: 0, starred: 0 };
  const previousArticle = readerItems[readerIndex - 1];
  const nextArticle = readerIndex >= 0 ? readerItems[readerIndex + 1] : undefined;

  return (
    <>
      <AppShell
        theme={resolved}
        isMobile={isMobile}
        activePane={activePane}
        onBack={onBack}
        backLabel={backLabel}
        readerNavigation={mobileReading && (
          <nav aria-label="Article navigation" className="sr-only focus-within:not-sr-only focus-within:flex focus-within:shrink-0 focus-within:justify-between">
            {(['Previous', 'Next'] as const).map((label) => {
              const target = label === 'Next' ? nextArticle : previousArticle;
              return (
                <button key={label} type="button" disabled={!target}
                  className="min-h-11 rounded-md px-3 text-sm text-text-primary disabled:text-text-muted disabled:opacity-50"
                  onClick={() => target && openReader(target.id)}
                >
                  {label} article
                </button>
              );
            })}
          </nav>
        )}
        topbar={topbar}
        sidebarProps={{
          feeds,
          totals,
          selection,
          state: sidebarState,
          isRefreshingAll: refreshAll.isPending,
          onSelectView: onClickSelectView,
          onSelectFeed: onClickSelectFeed,
          onDeleteFeed,
          onAddFeed: (url: string) => addFeed.mutate(url),
          addPending: addFeed.isPending,
          addError: addFeed.error?.message ?? null,
          onImportOpml: (file: File) => opml.importOpml(file),
          onExportOpml: opml.exportOpml,
          opmlPending: opml.importPending,
          theme,
          onChangeTheme: setTheme,
        }}
        listProps={{
          items,
          total: itemsQuery.data?.total ?? 0,
          selectedId: selectedItemId,
          onSelect: selectItem,
          onOpen: openReader,
          onToggleStar,
          state: listState,
        }}
        readerProps={{
          item: itemQuery.data?.item,
          onSwipeArticle: mobileReading ? (direction) => {
            const target = direction === 'next' ? nextArticle : previousArticle;
            if (target) openReader(target.id);
          } : undefined,
          onToggleRead: () => {
            if (readerId != null) onToggleRead(readerId);
          },
          onToggleStar: () => {
            if (readerId != null) onToggleStar(readerId);
          },
          onOpenOriginal: () => {
            const item = itemQuery.data?.item;
            if (item?.link) window.open(item.link, '_blank', 'noopener,noreferrer');
          },
          state: readerState,
          scrollRef: readerRef,
          onBack,
          contentHtml: reader.html,
        }}
      />

      <HelpOverlay open={helpOpen} onClose={() => uiStore.setHelpOpen(false)} />

      <LinkJumpBar
        active={linkJump.active}
        buffer={linkJump.buffer}
        count={reader.hrefs.length}
      />

      <ToastViewport>
        {toasts.map((t) => (
          <Toast
            key={t.id}
            kind={t.kind === 'error' ? 'error' : 'success'}
            message={t.message}
            action={t.action}
            durationMs={t.durationMs}
            onDismiss={() => dismissToast(t.id)}
          />
        ))}
      </ToastViewport>

      {/* Polite aria-live region for transient action results. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveMessage}
      </div>
    </>
  );
}
