import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronUp, ChevronDown } from 'lucide-react';
import { FONT_SIZE, FONT_UI } from '@/constants/typography';
import { useI18n } from '@/context/i18n';
import { cssAlpha, cssVar } from '@/theme/cssUtils';
import Tooltip from '@/components/shared/Tooltip';

interface CollapseJumpButtonProps {
  onPrev: () => void;
  onNext: () => void;
  currentIndex: number;
  totalCount: number;
  storageKey?: string;
  contextLabel?: string;
}

interface FloatingPosition {
  right: number;
  bottom: number;
}

interface SnapPreview {
  horizontal: 'left' | 'right' | null;
  vertical: 'top' | 'bottom' | null;
}

interface DragState {
  startX: number;
  startY: number;
  startRight: number;
  startBottom: number;
  parentWidth: number;
  parentHeight: number;
}

const STORAGE_PREFIX = 'versora.collapse-jump-position';
const EDGE_PADDING = 8;
const SNAP_THRESHOLD = 24;
const DEFAULT_POSITION: FloatingPosition = { right: 10, bottom: 10 };
const BADGE_HEIGHT = 24;
const MIN_BADGE_WIDTH = 24;
const DOCK_HANG_OFFSET = 10;
const PANEL_GAP = 18;
const COLLAPSE_DELAY_MS = 120;

export function getCollapseJumpBadgeWidth(text: string, isDockCollapsed: boolean): number {
  if (text.length <= 3) return MIN_BADGE_WIDTH;

  const estimatedGlyphWidth = isDockCollapsed ? 6 : 5.5;
  const horizontalSpace = isDockCollapsed ? 10 : 12;
  return Math.max(
    MIN_BADGE_WIDTH,
    Math.ceil(text.length * estimatedGlyphWidth + horizontalSpace),
  );
}

const CollapseJumpButton = memo(({
  onPrev,
  onNext,
  currentIndex,
  totalCount,
  storageKey,
  contextLabel = '',
}: CollapseJumpButtonProps) => {
  const { t } = useI18n();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [position, setPosition] = useState<FloatingPosition>(DEFAULT_POSITION);
  const positionRef = useRef<FloatingPosition>(DEFAULT_POSITION);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [dockedHorizontal, setDockedHorizontal] = useState<'left' | 'right' | null>(null);
  const [snapPreview, setSnapPreview] = useState<SnapPreview>({ horizontal: null, vertical: null });
  const [snapPulseNonce, setSnapPulseNonce] = useState(0);
  const hasCollapses = totalCount > 0;
  const isDockCollapsed = Boolean(dockedHorizontal && !isHovered && !isDragging);
  const badgeText = isDockCollapsed
    ? (currentIndex > 0 ? String(currentIndex) : String(totalCount))
    : currentIndex > 0
    ? `${currentIndex}/${totalCount}`
    : `${totalCount}`;
  const badgeWidth = getCollapseJumpBadgeWidth(badgeText, isDockCollapsed);

  const clampPosition = useCallback((
    next: FloatingPosition,
    parentWidth: number,
    parentHeight: number,
  ): FloatingPosition => {
    const maxRight = Math.max(EDGE_PADDING, parentWidth - badgeWidth - EDGE_PADDING);
    const maxBottom = Math.max(EDGE_PADDING, parentHeight - BADGE_HEIGHT - EDGE_PADDING);
    return {
      right: Math.max(EDGE_PADDING, Math.min(next.right, maxRight)),
      bottom: Math.max(EDGE_PADDING, Math.min(next.bottom, maxBottom)),
    };
  }, [badgeWidth]);

  const resolveDockedHorizontal = useCallback((
    next: FloatingPosition,
    parentWidth: number,
  ): SnapPreview['horizontal'] => {
    const maxRight = Math.max(EDGE_PADDING, parentWidth - badgeWidth - EDGE_PADDING);
    if (Math.abs(next.right - maxRight) <= 1) return 'left';
    if (Math.abs(next.right - EDGE_PADDING) <= 1) return 'right';
    return null;
  }, [badgeWidth]);

  const applySnap = useCallback((
    next: FloatingPosition,
    parentWidth: number,
    parentHeight: number,
  ) => {
    const maxRight = Math.max(EDGE_PADDING, parentWidth - badgeWidth - EDGE_PADDING);
    const maxBottom = Math.max(EDGE_PADDING, parentHeight - BADGE_HEIGHT - EDGE_PADDING);
    const clamped = clampPosition(next, parentWidth, parentHeight);
    const leftDistance = Math.abs(maxRight - clamped.right);
    const rightDistance = Math.abs(clamped.right - EDGE_PADDING);
    const topDistance = Math.abs(maxBottom - clamped.bottom);
    const bottomDistance = Math.abs(clamped.bottom - EDGE_PADDING);

    const horizontal: SnapPreview['horizontal'] = leftDistance <= SNAP_THRESHOLD
      ? 'left'
      : rightDistance <= SNAP_THRESHOLD
      ? 'right'
      : null;
    const vertical: SnapPreview['vertical'] = topDistance <= SNAP_THRESHOLD
      ? 'top'
      : bottomDistance <= SNAP_THRESHOLD
      ? 'bottom'
      : null;

    return {
      position: {
        right: horizontal === 'left'
          ? maxRight
          : horizontal === 'right'
          ? EDGE_PADDING
          : clamped.right,
        bottom: vertical === 'top'
          ? maxBottom
          : vertical === 'bottom'
          ? EDGE_PADDING
          : clamped.bottom,
      },
      preview: { horizontal, vertical },
    };
  }, [badgeWidth, clampPosition]);

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const anchor = anchorRef.current;
    const parent = anchor?.offsetParent;
    if (!(anchor instanceof HTMLElement) || !(parent instanceof HTMLElement)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('button')) return;
    if (target?.dataset.dragReset === 'true' && event.detail > 1) return;

    dragStateRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      startRight: position.right,
      startBottom: position.bottom,
      parentWidth: parent.clientWidth,
      parentHeight: parent.clientHeight,
    };
    setIsDragging(true);
    setIsHovered(false);
    event.preventDefault();
  };

  const persistPosition = useCallback((nextPosition: FloatingPosition) => {
    if (!storageKey || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(`${STORAGE_PREFIX}:${storageKey}`, JSON.stringify(nextPosition));
    } catch {
      // ignore storage errors
    }
  }, [storageKey]);

  useLayoutEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}:${storageKey}`);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<FloatingPosition> | null;
      if (typeof parsed?.right !== 'number' || typeof parsed?.bottom !== 'number') return;
      const loaded = { right: parsed.right, bottom: parsed.bottom };
      positionRef.current = loaded;
      setPosition(loaded);
      const parent = anchorRef.current?.offsetParent;
      if (parent instanceof HTMLElement && parent.clientWidth > 0) {
        setDockedHorizontal(resolveDockedHorizontal(loaded, parent.clientWidth));
      }
    } catch {
      // ignore bad persisted position
    }
  }, [resolveDockedHorizontal, storageKey]);

  useEffect(() => {
    const anchor = anchorRef.current;
    const parent = anchor?.offsetParent;
    if (!(anchor instanceof HTMLElement) || !(parent instanceof HTMLElement)) return;

    const updatePosition = () => {
      setPosition((prev) => {
        const clamped = clampPosition(prev, parent.clientWidth, parent.clientHeight);
        if (dockedHorizontal) {
          const docked = {
            ...clamped,
            right: dockedHorizontal === 'left'
              ? Math.max(EDGE_PADDING, parent.clientWidth - badgeWidth - EDGE_PADDING)
              : EDGE_PADDING,
          };
          positionRef.current = docked;
          return docked;
        }
        positionRef.current = clamped;
        return clamped;
      });
    };

    updatePosition();
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updatePosition)
      : null;
    observer?.observe(parent);
    window.addEventListener('resize', updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
    };
  }, [badgeWidth, clampPosition, dockedHorizontal]);

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (event: PointerEvent) => {
      const state = dragStateRef.current;
      if (!state) return;
      const deltaX = event.clientX - state.startX;
      const deltaY = event.clientY - state.startY;
      const next = applySnap(
        {
          right: state.startRight - deltaX,
          bottom: state.startBottom - deltaY,
        },
        state.parentWidth,
        state.parentHeight,
      );
      setSnapPreview(next.preview);
      positionRef.current = next.position;
      setPosition(next.position);
    };

    const finishDrag = () => {
      const latestPosition = positionRef.current;
      const anchor = anchorRef.current;
      const parent = anchor?.offsetParent;
      if (anchor instanceof HTMLElement && parent instanceof HTMLElement) {
        const nextDock = resolveDockedHorizontal(latestPosition, parent.clientWidth);
        setDockedHorizontal(nextDock);
        if (nextDock) setSnapPulseNonce((value) => value + 1);
      }
      persistPosition(latestPosition);
      dragStateRef.current = null;
      setIsDragging(false);
      setIsHovered(false);
      setSnapPreview({ horizontal: null, vertical: null });
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [applySnap, isDragging, persistPosition, resolveDockedHorizontal]);

  useEffect(() => () => {
    if (collapseTimerRef.current) {
      clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const statusText = currentIndex > 0
    ? t('collapseJumpStatus', { current: currentIndex, total: totalCount })
    : t('collapseJumpStatus', { current: 1, total: totalCount });
  const contextText = contextLabel
    ? t('collapseJumpSheetContext', { sheet: contextLabel })
    : '';
  const previousTitle = t('collapseJumpPrevTitle');
  const nextTitle = t('collapseJumpNextTitle');
  const previousAriaLabel = contextText ? `${previousTitle} · ${contextText} · ${statusText}` : previousTitle;
  const nextAriaLabel = contextText ? `${nextTitle} · ${contextText} · ${statusText}` : nextTitle;
  const activeDockSide = snapPreview.horizontal ?? dockedHorizontal;

  const anchorStyle = {
    position: 'absolute',
    zIndex: 34,
    right: position.right,
    bottom: position.bottom,
    width: badgeWidth,
    height: BADGE_HEIGHT,
    transform: activeDockSide === 'left'
      ? `translateX(${-DOCK_HANG_OFFSET}px)`
      : activeDockSide === 'right'
      ? `translateX(${DOCK_HANG_OFFSET}px)`
      : 'translateX(0)',
    transition: isDragging ? 'none' : 'transform 180ms ease',
    cursor: isDragging ? 'grabbing' : 'grab',
    touchAction: 'none',
    overflow: 'visible',
  } as const;

  const badgeStyle = {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    width: badgeWidth,
    minWidth: MIN_BADGE_WIDTH,
    height: BADGE_HEIGHT,
    paddingInline: isDockCollapsed ? 4 : 6,
    borderRadius: 999,
    background: isDockCollapsed ? cssVar('acc2') : cssAlpha('acc2', '16'),
    color: isDockCollapsed ? cssVar('bg0') : cssVar('acc2'),
    border: `1px solid ${activeDockSide ? cssAlpha('acc2', '66') : cssVar('border')}`,
    boxShadow: activeDockSide
      ? `0 0 0 1px ${cssAlpha('acc2', '22')}, 0 12px 24px -18px ${cssAlpha('acc2', '66')}`
      : `0 12px 24px -18px ${cssVar('border2')}`,
    fontSize: isDockCollapsed ? 10 : 9,
    fontWeight: 800,
    fontFamily: FONT_UI,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1,
    whiteSpace: 'nowrap',
    flexShrink: 0,
    userSelect: 'none',
    backdropFilter: 'blur(6px)',
    transition: isDragging ? 'none' : 'all 160ms ease',
  } as const;

  const panelStyle: CSSProperties = (() => {
    if (!dockedHorizontal) {
      return {
        position: 'absolute' as const,
        left: '50%',
        bottom: BADGE_HEIGHT + PANEL_GAP,
        transform: 'translateX(-50%)',
        opacity: 1,
      };
    }

    const base = {
      position: 'absolute',
      bottom: 0,
      opacity: isDockCollapsed ? 0 : 1,
      pointerEvents: isDockCollapsed ? 'none' : 'auto',
      transition: isDragging ? 'none' : 'opacity 160ms ease, transform 180ms ease',
    } as const;

    return dockedHorizontal === 'left'
      ? {
          ...base,
          left: badgeWidth + 8,
          transform: `translateX(${isDockCollapsed ? -10 : 0}px)`,
        }
      : {
          ...base,
          right: badgeWidth + 8,
          transform: `translateX(${isDockCollapsed ? 10 : 0}px)`,
        };
  })();

  const panelShellStyle = {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
    padding: '6px 5px',
    borderRadius: 16,
    border: `1px solid ${activeDockSide ? cssAlpha('acc2', '66') : cssVar('border')}`,
    background: cssAlpha('bg1', 'e8'),
    boxShadow: activeDockSide
      ? `0 0 0 1px ${cssAlpha('acc2', '22')}, 0 18px 36px -24px ${cssAlpha('acc2', '66')}`
      : `0 18px 32px -24px ${cssVar('border2')}`,
    backdropFilter: 'blur(6px)',
  } as const;

  const buttonStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 30,
    height: 30,
    borderRadius: 999,
    border: `1px solid ${cssVar('border')}`,
    background: `linear-gradient(180deg, ${cssVar('bg2')} 0%, ${cssVar('bg1')} 100%)`,
    color: cssVar('t0'),
    fontFamily: FONT_UI,
    fontSize: FONT_SIZE.xs,
    fontWeight: 800,
    boxShadow: `0 10px 20px -18px ${cssVar('border2')}`,
    cursor: 'pointer',
    lineHeight: 1,
  } as const;

  if (!hasCollapses) return null;

  return (
    <div
      ref={anchorRef}
      onPointerDown={startDrag}
      onMouseEnter={() => {
        if (collapseTimerRef.current) {
          clearTimeout(collapseTimerRef.current);
          collapseTimerRef.current = null;
        }
        setIsHovered(true);
      }}
      onMouseLeave={() => {
        if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = setTimeout(() => {
          setIsHovered(false);
          collapseTimerRef.current = null;
        }, dockedHorizontal ? COLLAPSE_DELAY_MS : 0);
      }}
      onFocus={() => {
        if (collapseTimerRef.current) {
          clearTimeout(collapseTimerRef.current);
          collapseTimerRef.current = null;
        }
        setIsHovered(true);
      }}
      onBlur={() => {
        if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = setTimeout(() => {
          setIsHovered(false);
          collapseTimerRef.current = null;
        }, dockedHorizontal ? COLLAPSE_DELAY_MS : 0);
      }}
      style={anchorStyle}>
      {activeDockSide && (
        <span
          key={`${activeDockSide}-${snapPulseNonce}`}
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: -6,
            bottom: -6,
            width: 3,
            borderRadius: 999,
            background: `linear-gradient(180deg, ${cssAlpha('acc2', '00')} 0%, ${cssAlpha('acc2', 'cc')} 18%, ${cssAlpha('acc2', 'cc')} 82%, ${cssAlpha('acc2', '00')} 100%)`,
            boxShadow: `0 0 0 1px ${cssAlpha('acc2', '22')}, 0 0 16px ${cssAlpha('acc2', '55')}`,
            left: activeDockSide === 'left' ? -8 : undefined,
            right: activeDockSide === 'right' ? -8 : undefined,
            animation: snapPulseNonce > 0 ? 'collapseDockPulse 420ms ease-out 1' : undefined,
          }}
        />
      )}

      <span
        onDoubleClick={() => {
          dragStateRef.current = null;
          setIsDragging(false);
          setSnapPreview({ horizontal: null, vertical: null });
          setDockedHorizontal(null);
          positionRef.current = DEFAULT_POSITION;
          setPosition(DEFAULT_POSITION);
          persistPosition(DEFAULT_POSITION);
        }}
        data-drag-reset="true"
        style={badgeStyle}>
        {badgeText}
      </span>

      <div style={panelStyle}>
        <div style={panelShellStyle}>
          <Tooltip content={
            <div className="grid gap-0.5">
              <span>{previousTitle}</span>
              {contextText && <span className="text-text-primary text-[11px] font-semibold">{contextText}</span>}
              <span className="text-text-secondary text-[11px]">{statusText}</span>
            </div>
          } placement="top">
            <button type="button" onClick={onPrev} aria-label={previousAriaLabel} style={buttonStyle}>
              <ChevronUp size={14} />
            </button>
          </Tooltip>
          <Tooltip content={
            <div className="grid gap-0.5">
              <span>{nextTitle}</span>
              {contextText && <span className="text-text-primary text-[11px] font-semibold">{contextText}</span>}
              <span className="text-text-secondary text-[11px]">{statusText}</span>
            </div>
          } placement="top">
            <button type="button" onClick={onNext} aria-label={nextAriaLabel} style={buttonStyle}>
              <ChevronDown size={14} />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
});

export default CollapseJumpButton;
