// ReaderPane: the right pane. Renders the server-sanitized `contentHtml` via
// dangerouslySetInnerHTML inside a div.reader-prose (already safe; never
// re-sanitized). Header shows title, source, author, and date; the Toolbar holds
// read/star/open-original. ARIA section labeled Reader wrapping an article.
// Renders loading (ReaderSkeleton), the empty/error states (DESIGN Section 6),
// and animates content on article change (key={item.id}): opacity 0 -> 1 + y
// 6 -> 0, 200ms ease-out, gated by useReducedMotion (DESIGN Section 10).
import { motion, useReducedMotion, useMotionValue, scroll } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';
import { Newspaper } from '@phosphor-icons/react';
import { ReaderSkeleton } from './ReaderSkeleton';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { Toolbar } from './Toolbar';
import type { PaneState } from './paneState';
import type { Item } from '../../shared/types';
import type { Ref, MutableRefObject } from 'react';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function formatFullDate(value: number): string {
  const date = new Date(value);
  const wd = WEEKDAYS[date.getDay()];
  const dd = String(date.getDate()).padStart(2, '0');
  const mon = MONTHS[date.getMonth()];
  const yyyy = date.getFullYear();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `${wd}, ${dd} ${mon} ${yyyy} ${hh}:${mm}:${ss} ${sign}${oh}${om}`;
}

interface ReaderPaneProps {
  item: Item | undefined;
  onToggleRead: () => void;
  onToggleStar: () => void;
  onOpenOriginal: () => void;
  state: PaneState;
  /** Scroll container ref so the shell can move DOM focus here on open. */
  scrollRef?: Ref<HTMLElement>;
  /** Mobile back nav (not rendered on desktop). Optional. */
  onBack?: () => void;
  contentHtml?: string;
  onSwipeArticle?: (direction: 'previous' | 'next') => void;
  onReaderScroll?: (scroller: HTMLElement) => void;
}

export function ReaderPane({
  item,
  onToggleRead,
  onToggleStar,
  onOpenOriginal,
  state,
  scrollRef,
  contentHtml,
  onSwipeArticle,
  onReaderScroll,
}: ReaderPaneProps) {
  const reduce = useReducedMotion();

  const scrollerRef = useRef<HTMLElement | null>(null);
  const setScroller = useCallback(
    (node: HTMLElement | null) => {
      scrollerRef.current = node;
      if (typeof scrollRef === 'function') scrollRef(node);
      else if (scrollRef) (scrollRef as MutableRefObject<HTMLElement | null>).current = node;
    },
    [scrollRef],
  );

  const railScaleX = useMotionValue(0);
  const railOpacity = useMotionValue(0);

  const swipeAction = useRef(onSwipeArticle);
  swipeAction.current = onSwipeArticle;
  const swipeEnabled = !!onSwipeArticle;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !swipeEnabled) return;
    const viewport = window.visualViewport;
    const isZoomed = () => (viewport?.scale ?? 1) > 1;
    let start: Touch | undefined;
    let horizontal = false;

    function reset() {
      start = undefined;
      horizontal = false;
    }
    const syncZoom = () => {
      const zoomed = isZoomed();
      el.toggleAttribute('data-swipe-navigation', !zoomed);
      if (zoomed) reset();
      else el.scrollLeft = 0;
    };
    function begin(event: TouchEvent) {
      reset();
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch || isZoomed()) return;
      // Leave system back/forward edge gestures entirely to the browser.
      if (touch.clientX < 40 || window.innerWidth - touch.clientX < 40) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest('a, button, input, video, audio')) return;
      if (window.getSelection()?.type === 'Range') return;
      start = touch;
    }
    function move(event: TouchEvent) {
      if (!start) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch?.identifier !== start.identifier) return reset();
      if (horizontal) return;
      const dx = Math.abs(touch.clientX - start.clientX);
      const dy = Math.abs(touch.clientY - start.clientY);
      if (Math.max(dx, dy) < 10) return;
      if (dx < dy * 2 || window.getSelection()?.type === 'Range') return reset();
      horizontal = true;
    }
    function finish(event: TouchEvent) {
      const touch = event.changedTouches[0];
      if (horizontal && start && touch?.identifier === start.identifier && !event.touches.length && !isZoomed()) {
        const dx = touch.clientX - start.clientX;
        const dy = touch.clientY - start.clientY;
        if (Math.abs(dx) >= 60 && Math.abs(dx) >= Math.abs(dy) * 2) {
          swipeAction.current?.(dx < 0 ? 'next' : 'previous');
        }
      }
      reset();
    }
    syncZoom();
    viewport?.addEventListener('resize', syncZoom);
    el.addEventListener('touchstart', begin, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', finish);
    el.addEventListener('touchcancel', reset);
    return () => {
      viewport?.removeEventListener('resize', syncZoom);
      el.removeAttribute('data-swipe-navigation');
      el.removeEventListener('touchstart', begin);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', finish);
      el.removeEventListener('touchcancel', reset);
    };
  }, [swipeEnabled]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const options = { container: el, axis: 'y' as const, trackContentSize: true };
    return scroll((progress, info) => {
      railScaleX.set(progress);
      railOpacity.set(info.y.scrollLength > 0 ? 1 : 0);
    }, options);
  }, [railScaleX, railOpacity]);

  let body: React.ReactNode;
  let hasArticle = false;

  if (state.status === 'loading') {
    body = <ReaderSkeleton />;
  } else if (state.status === 'error') {
    body = (
      <ErrorState
        message={state.errorMessage ?? 'Could not open this article.'}
        onRetry={state.onRetry ?? (() => {})}
      />
    );
  } else if (!item) {
    body = (
      <EmptyState
        icon={Newspaper}
        title="Select an article"
        body="Choose an article from the list to read it here."
      />
    );
  } else if (item.contentHtml.trim() === '') {
    body = (
      <EmptyState
        icon={Newspaper}
        title="This article has no readable body."
        body="The feed did not include any content for this article."
        action={item.link ? { label: 'Open original', onClick: onOpenOriginal } : undefined}
      />
    );
  } else {
    hasArticle = true;
    body = (
      <article aria-label={item.title} className="px-6 py-6">
        <header className="mb-5 flex flex-col gap-2 border-b border-border pb-4">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-xl font-semibold leading-tight text-text-primary">
              {item.title}
            </h1>
            <div className="shrink-0">
              <Toolbar
                item={item}
                onToggleRead={onToggleRead}
                onToggleStar={onToggleStar}
                onOpenOriginal={onOpenOriginal}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
            <span className="text-text-secondary">{item.feedTitle}</span>
            {item.author ? (
              <>
                <span aria-hidden="true">-</span>
                <span>{item.author}</span>
              </>
            ) : null}
            <span aria-hidden="true">-</span>
            <time className="num" dateTime={new Date(item.publishedAt).toISOString()}>
              {formatFullDate(item.publishedAt)}
            </time>
          </div>
        </header>

        <motion.div
          key={item.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduce ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
          className="reader-prose text-text-primary"
          // Server-sanitized HTML (PLAN Section 5.4); intentionally not re-sanitized.
          dangerouslySetInnerHTML={{ __html: contentHtml || item.contentHtml }}
        />
      </article>
    );
  }

  return (
    <section
      ref={setScroller}
      onScroll={onReaderScroll && ((event) => onReaderScroll(event.currentTarget))}
      aria-label="Reader"
      aria-busy={state.status === 'loading' ? true : undefined}
      tabIndex={-1}
      className="reader-pane h-full overflow-y-auto bg-bg outline-none"
    >
      {hasArticle ? (
        <div aria-hidden className="pointer-events-none sticky top-0 z-20 h-0">
          <motion.div
            className="h-0.5 w-full origin-left bg-accent"
            style={{ scaleX: railScaleX, opacity: railOpacity }}
          />
        </div>
      ) : null}
      {body}
    </section>
  );
}
