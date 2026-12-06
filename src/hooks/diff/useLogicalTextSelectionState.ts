import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';

import type { DiffLine } from '@/types';
import { copyText } from '@/utils/app/clipboard';
import {
  buildSelectAllLogicalTextSelection,
  buildLogicalTextSelectionCopyText,
  expandLogicalTextSelectionToWord,
  getLogicalTextSelectionRangeForLine,
  isLogicalTextPointWithinSelection,
  isLogicalTextSelectionCollapsed,
  moveLogicalTextSelectionPoint,
  resolveLogicalTextLineContentForSide,
  type LogicalTextSelection,
  type LogicalTextSelectionMode,
  type LogicalTextSelectionPoint,
  type LogicalTextSelectionRange,
  type LogicalTextSelectionSide,
} from '@/utils/diff/logicalTextSelection';
import { resolveLogicalTextSelectionPointFromClientPoint } from '@/utils/diff/logicalTextSelectionDom';

interface DragState {
  anchorPoint: LogicalTextSelectionPoint;
  pointerId: number;
  startX: number;
  startY: number;
  didDrag: boolean;
  keepSelectionOnClick: boolean;
}

interface UseLogicalTextSelectionStateParams {
  enabled: boolean;
  hostRef: RefObject<HTMLElement | null>;
  diffLines: readonly DiffLine[];
  copyMode: LogicalTextSelectionMode;
  onSelectionIntent?: (() => void) | undefined;
}

interface UseLogicalTextSelectionStateResult {
  textSelection: LogicalTextSelection | null;
  textSelectionCopyText: string | null;
  clearTextSelection: () => void;
  getTextSelectionRangeForLine: (
    lineIdx: number,
    side: LogicalTextSelectionSide,
    textLength: number,
  ) => LogicalTextSelectionRange | null;
}

function isInteractiveElement(target: Element | null) {
  return Boolean(target?.closest('button, [role="button"], a[href], input, select, textarea, [contenteditable="true"]'));
}

function isEditableActiveElement() {
  const active = document.activeElement;
  return active instanceof HTMLElement
    && (active.matches('input, textarea, select') || active.isContentEditable);
}

function clearNativeTextSelection() {
  const selection = window.getSelection?.();
  if (selection && selection.rangeCount > 0) {
    selection.removeAllRanges();
  }
}

export function useLogicalTextSelectionState({
  enabled,
  hostRef,
  diffLines,
  copyMode,
  onSelectionIntent,
}: UseLogicalTextSelectionStateParams): UseLogicalTextSelectionStateResult {
  const [textSelection, setTextSelection] = useState<LogicalTextSelection | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const dragEdgeScrollFrameRef = useRef(0);
  const lastDragPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const lastInteractionInHostRef = useRef(false);
  const lastResolvedPointRef = useRef<LogicalTextSelectionPoint | null>(null);
  const textSelectionRef = useRef<LogicalTextSelection | null>(null);
  const onSelectionIntentRef = useRef(onSelectionIntent);

  const commitTextSelection = useCallback((nextSelection: LogicalTextSelection | null) => {
    textSelectionRef.current = nextSelection;
    setTextSelection(nextSelection);
  }, []);

  const clearTextSelection = useCallback(() => {
    commitTextSelection(null);
  }, [commitTextSelection]);

  useEffect(() => {
    textSelectionRef.current = textSelection;
  }, [textSelection]);

  useEffect(() => {
    onSelectionIntentRef.current = onSelectionIntent;
  }, [onSelectionIntent]);

  const textSelectionCopyText = useMemo(() => {
    if (!textSelection || isLogicalTextSelectionCollapsed(textSelection)) return null;
    const next = buildLogicalTextSelectionCopyText(diffLines, textSelection, copyMode);
    return next || null;
  }, [copyMode, diffLines, textSelection]);

  const getTextSelectionRangeForLine = useCallback((
    lineIdx: number,
    side: LogicalTextSelectionSide,
    textLength: number,
  ) => getLogicalTextSelectionRangeForLine(textSelection, lineIdx, side, textLength), [textSelection]);

  useEffect(() => {
    if (!enabled) {
      commitTextSelection(null);
    }
  }, [commitTextSelection, enabled]);

  useEffect(() => {
    commitTextSelection(null);
  }, [commitTextSelection, diffLines]);

  useEffect(() => {
    if (!enabled) return undefined;
    const host = hostRef.current;
    if (!host) return undefined;

    const stopDragEdgeScroll = () => {
      if (dragEdgeScrollFrameRef.current) {
        cancelAnimationFrame(dragEdgeScrollFrameRef.current);
        dragEdgeScrollFrameRef.current = 0;
      }
      lastDragPointerRef.current = null;
    };

    const clearDragState = (pointerId?: number) => {
      const dragState = dragStateRef.current;
      if (!dragState) return;
      if (pointerId != null && dragState.pointerId !== pointerId) return;
      dragStateRef.current = null;
      stopDragEdgeScroll();
    };

    const commitClickCountSelection = (
      point: LogicalTextSelectionPoint,
      clickCount: number,
    ) => {
      const line = diffLines[point.lineIdx];
      const content = line ? resolveLogicalTextLineContentForSide(line, point.side) ?? '' : '';

      onSelectionIntentRef.current?.();
      clearNativeTextSelection();

      if (clickCount >= 3) {
        const nextFocus = { ...point, column: content.length };
        commitTextSelection({
          anchor: { ...point, column: 0 },
          focus: nextFocus,
        });
        lastResolvedPointRef.current = nextFocus;
        return;
      }

      const wordRange = expandLogicalTextSelectionToWord(content, point.column);
      const nextFocus = { ...point, column: wordRange.end };
      commitTextSelection({
        anchor: { ...point, column: wordRange.start },
        focus: nextFocus,
      });
      lastResolvedPointRef.current = nextFocus;
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (isInteractiveElement(target)) {
        lastInteractionInHostRef.current = host.contains(target);
        return;
      }

      const resolvedAnchorPoint = resolveLogicalTextSelectionPointFromClientPoint(host, event.clientX, event.clientY, null);
      const currentTextSelection = textSelectionRef.current;
      if (!resolvedAnchorPoint) {
        if (currentTextSelection) clearTextSelection();
        return;
      }

      lastInteractionInHostRef.current = true;
      lastResolvedPointRef.current = resolvedAnchorPoint;
      if (isEditableActiveElement()) {
        (document.activeElement as HTMLElement).blur();
      }
      const clickedTextContent = Boolean(target?.closest('[data-selectable-text-content="true"]'));
      const shouldExtendExistingSelection = event.shiftKey && currentTextSelection && !isLogicalTextSelectionCollapsed(currentTextSelection);
      const anchorPoint = shouldExtendExistingSelection ? currentTextSelection.anchor : resolvedAnchorPoint;
      const keepSelectionOnClick = shouldExtendExistingSelection
        || (clickedTextContent && isLogicalTextPointWithinSelection(currentTextSelection, anchorPoint));

      if (shouldExtendExistingSelection) {
        onSelectionIntentRef.current?.();
        commitTextSelection({
          anchor: currentTextSelection.anchor,
          focus: resolvedAnchorPoint,
        });
        lastResolvedPointRef.current = resolvedAnchorPoint;
      }

      dragStateRef.current = {
        anchorPoint,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        didDrag: false,
        keepSelectionOnClick,
      };
      event.preventDefault();
    };

    const handleClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.detail < 2) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('[data-selectable-text-content="true"]')) return;
      if (isInteractiveElement(target)) return;

      const resolvedPoint = resolveLogicalTextSelectionPointFromClientPoint(host, event.clientX, event.clientY, null);
      if (!resolvedPoint) return;

      lastInteractionInHostRef.current = true;
      lastResolvedPointRef.current = resolvedPoint;
      clearDragState();
      commitClickCountSelection(resolvedPoint, event.detail);
      event.preventDefault();
    };

    const handlePointerMove = (event: PointerEvent) => {
      const dragState = dragStateRef.current;
      if (!dragState || dragState.pointerId !== event.pointerId) return;
      if ((event.buttons & 1) !== 1) return;

      const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
      if (!dragState.didDrag && distance < 3) return;

      lastDragPointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      const updateSelectionAtPointer = (clientX: number, clientY: number) => {
        const focusPoint = resolveLogicalTextSelectionPointFromClientPoint(
          host,
          clientX,
          clientY,
          dragState.anchorPoint,
        ) ?? dragState.anchorPoint;

        if (!dragState.didDrag) {
          onSelectionIntentRef.current?.();
        }
        dragState.didDrag = true;
        dragStateRef.current = dragState;
        lastResolvedPointRef.current = focusPoint;
        commitTextSelection({
          anchor: dragState.anchorPoint,
          focus: focusPoint,
        });
      };

      updateSelectionAtPointer(event.clientX, event.clientY);

      const hostRect = host.getBoundingClientRect();
      const edgeThreshold = 28;
      const needsEdgeScroll = event.clientY < hostRect.top + edgeThreshold || event.clientY > hostRect.bottom - edgeThreshold;
      if (needsEdgeScroll && !dragEdgeScrollFrameRef.current) {
        const stepScroll = () => {
          const activeDrag = dragStateRef.current;
          const pointer = lastDragPointerRef.current;
          if (!activeDrag || !pointer) {
            dragEdgeScrollFrameRef.current = 0;
            return;
          }
          const rect = host.getBoundingClientRect();
          let deltaY = 0;
          if (pointer.clientY < rect.top + edgeThreshold) {
            deltaY = -Math.max(4, Math.min(24, (rect.top + edgeThreshold - pointer.clientY) * 0.45));
          } else if (pointer.clientY > rect.bottom - edgeThreshold) {
            deltaY = Math.max(4, Math.min(24, (pointer.clientY - (rect.bottom - edgeThreshold)) * 0.45));
          }
          if (deltaY !== 0) {
            host.scrollTop += deltaY;
            const focusPoint = resolveLogicalTextSelectionPointFromClientPoint(
              host,
              pointer.clientX,
              pointer.clientY,
              activeDrag.anchorPoint,
            );
            if (focusPoint) {
              lastResolvedPointRef.current = focusPoint;
              commitTextSelection({
                anchor: activeDrag.anchorPoint,
                focus: focusPoint,
              });
            }
            dragEdgeScrollFrameRef.current = requestAnimationFrame(stepScroll);
          } else {
            dragEdgeScrollFrameRef.current = 0;
          }
        };
        dragEdgeScrollFrameRef.current = requestAnimationFrame(stepScroll);
      } else if (!needsEdgeScroll) {
        stopDragEdgeScroll();
      }
      event.preventDefault();
    };

    const handlePointerUp = (event: PointerEvent) => {
      const dragState = dragStateRef.current;
      if (!dragState || dragState.pointerId !== event.pointerId) return;

      if (!dragState.didDrag && !dragState.keepSelectionOnClick) {
        clearTextSelection();
      }
      clearDragState(event.pointerId);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      clearDragState(event.pointerId);
    };

    const handleDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || !host.contains(target)) {
        lastInteractionInHostRef.current = false;
      }
    };

    const handleDragStart = (event: DragEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && host.contains(target)) {
        event.preventDefault();
      }
    };

    host.addEventListener('pointerdown', handlePointerDown, true);
    host.addEventListener('click', handleClick, true);
    document.addEventListener('pointermove', handlePointerMove);
    document.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('pointercancel', handlePointerCancel);
    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    document.addEventListener('dragstart', handleDragStart, true);

    return () => {
      host.removeEventListener('pointerdown', handlePointerDown, true);
      host.removeEventListener('click', handleClick, true);
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerup', handlePointerUp);
      document.removeEventListener('pointercancel', handlePointerCancel);
      document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
      document.removeEventListener('dragstart', handleDragStart, true);
      stopDragEdgeScroll();
      dragStateRef.current = null;
    };
  }, [clearTextSelection, commitTextSelection, diffLines, enabled, hostRef]);

  useEffect(() => {
    if (!enabled) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!lastInteractionInHostRef.current) return;
      if (isEditableActiveElement()) return;
      if (!event.ctrlKey && !event.metaKey && event.shiftKey && !event.altKey && (
        event.key === 'ArrowLeft'
        || event.key === 'ArrowRight'
        || event.key === 'ArrowUp'
        || event.key === 'ArrowDown'
      )) {
        const currentTextSelection = textSelectionRef.current;
        const focusPoint = currentTextSelection?.focus ?? lastResolvedPointRef.current;
        if (!focusPoint) return;

        const directionMap = {
          ArrowLeft: 'left',
          ArrowRight: 'right',
          ArrowUp: 'up',
          ArrowDown: 'down',
        } as const;
        const direction = directionMap[event.key as keyof typeof directionMap];
        const nextFocus = moveLogicalTextSelectionPoint(diffLines, focusPoint, direction);
        if (!nextFocus) return;

        const anchorPoint = currentTextSelection?.anchor ?? focusPoint;
        onSelectionIntentRef.current?.();
        lastResolvedPointRef.current = nextFocus;
        commitTextSelection({
          anchor: anchorPoint,
          focus: nextFocus,
        });
        event.preventDefault();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() === 'a') {
        const nextSelection = buildSelectAllLogicalTextSelection(diffLines, copyMode);
        if (!nextSelection) return;

        event.preventDefault();
        onSelectionIntentRef.current?.();
        lastResolvedPointRef.current = nextSelection.focus;
        commitTextSelection(nextSelection);
        return;
      }
      if (event.key.toLowerCase() !== 'c') return;
      const currentCopyText = buildLogicalTextSelectionCopyText(diffLines, textSelectionRef.current, copyMode);
      if (!currentCopyText) return;

      event.preventDefault();
      void copyText(currentCopyText);
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [commitTextSelection, copyMode, diffLines, enabled]);

  return {
    textSelection,
    textSelectionCopyText,
    clearTextSelection,
    getTextSelectionRangeForLine,
  };
}
