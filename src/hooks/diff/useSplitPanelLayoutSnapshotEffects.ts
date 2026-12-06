import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';

import type { TextSplitLayoutSnapshot } from '@/types';
import {
  areCollapseExpansionStatesEqual,
  cloneCollapseExpansionState,
  EMPTY_COLLAPSE_EXPANSION_STATE,
  type CollapseExpansionState,
} from '@/utils/collapse/collapseState';

interface UseSplitPanelLayoutSnapshotEffectsParams {
  diffIdentity: unknown;
  isWorkbookMode: boolean;
  horizontalSplitEnabled: boolean;
  layoutSnapshot: TextSplitLayoutSnapshot | null;
  sharedExpandedBlocks: CollapseExpansionState | null;
  expandedBlocks: CollapseExpansionState;
  setExpandedBlocks: Dispatch<SetStateAction<CollapseExpansionState>>;
  onLayoutSnapshotChange?: ((snapshot: TextSplitLayoutSnapshot) => void) | undefined;
  onExpandedBlocksChange?: ((expandedBlocks: CollapseExpansionState) => void) | undefined;
  scrollRef: RefObject<HTMLDivElement | null>;
  leftPaneScrollRef: RefObject<HTMLDivElement | null>;
  rightPaneScrollRef: RefObject<HTMLDivElement | null>;
  restoreSplitRatio: (ratio: number) => number;
  splitRatio: number;
  splitRatioRef: MutableRefObject<number>;
  defaultSplitRatio: number;
}

export function useSplitPanelLayoutSnapshotEffects({
  diffIdentity,
  isWorkbookMode,
  horizontalSplitEnabled,
  layoutSnapshot,
  sharedExpandedBlocks,
  expandedBlocks,
  setExpandedBlocks,
  onLayoutSnapshotChange,
  onExpandedBlocksChange,
  scrollRef,
  leftPaneScrollRef,
  rightPaneScrollRef,
  restoreSplitRatio,
  splitRatio,
  splitRatioRef,
  defaultSplitRatio,
}: UseSplitPanelLayoutSnapshotEffectsParams) {
  const snapshotEmitRafRef = useRef(0);
  const latestLayoutSnapshotRef = useRef(layoutSnapshot);
  const latestSharedExpandedBlocksRef = useRef(sharedExpandedBlocks);
  latestLayoutSnapshotRef.current = layoutSnapshot;
  latestSharedExpandedBlocksRef.current = sharedExpandedBlocks;

  useEffect(() => {
    if (isWorkbookMode || !sharedExpandedBlocks) return;
    setExpandedBlocks((previous) => (
      areCollapseExpansionStatesEqual(previous, sharedExpandedBlocks)
        ? previous
        : cloneCollapseExpansionState(sharedExpandedBlocks)
    ));
  }, [isWorkbookMode, setExpandedBlocks, sharedExpandedBlocks]);

  useEffect(() => {
    if (isWorkbookMode) return;
    const currentSnapshot = latestLayoutSnapshotRef.current;
    const snapshotState = latestSharedExpandedBlocksRef.current
      ?? currentSnapshot?.expandedBlocks
      ?? EMPTY_COLLAPSE_EXPANSION_STATE;
    setExpandedBlocks((previous) => (
      areCollapseExpansionStatesEqual(previous, snapshotState)
        ? previous
        : cloneCollapseExpansionState(snapshotState)
    ));

    if (horizontalSplitEnabled) {
      const nextRatio = currentSnapshot?.layout === 'split-h'
        ? currentSnapshot.splitRatio
        : defaultSplitRatio;
      restoreSplitRatio(nextRatio);

      const left = leftPaneScrollRef.current;
      const right = rightPaneScrollRef.current;
      const rafId = requestAnimationFrame(() => {
        if (left) {
          left.scrollTop = currentSnapshot?.layout === 'split-h' ? currentSnapshot.leftScrollTop : 0;
          left.scrollLeft = currentSnapshot?.layout === 'split-h' ? currentSnapshot.leftScrollLeft : 0;
        }
        if (right) {
          right.scrollTop = currentSnapshot?.layout === 'split-h' ? currentSnapshot.rightScrollTop : 0;
          right.scrollLeft = currentSnapshot?.layout === 'split-h' ? currentSnapshot.rightScrollLeft : 0;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }

    const scroller = scrollRef.current;
    if (!scroller) return;
    const rafId = requestAnimationFrame(() => {
      scroller.scrollTop = currentSnapshot?.layout === 'split-v' ? currentSnapshot.scrollTop : 0;
      scroller.scrollLeft = currentSnapshot?.layout === 'split-v' ? currentSnapshot.scrollLeft : 0;
    });
    return () => cancelAnimationFrame(rafId);
  }, [
    defaultSplitRatio,
    diffIdentity,
    horizontalSplitEnabled,
    isWorkbookMode,
    leftPaneScrollRef,
    restoreSplitRatio,
    rightPaneScrollRef,
    scrollRef,
    setExpandedBlocks,
  ]);

  const emitLayoutSnapshot = useCallback(() => {
    if (isWorkbookMode || !onLayoutSnapshotChange) return;

    if (horizontalSplitEnabled) {
      const left = leftPaneScrollRef.current;
      const right = rightPaneScrollRef.current;
      onLayoutSnapshotChange({
        layout: 'split-h',
        leftScrollTop: left?.scrollTop ?? 0,
        leftScrollLeft: left?.scrollLeft ?? 0,
        rightScrollTop: right?.scrollTop ?? 0,
        rightScrollLeft: right?.scrollLeft ?? 0,
        splitRatio: splitRatioRef.current,
        expandedBlocks: cloneCollapseExpansionState(expandedBlocks),
      });
      return;
    }

    const scroller = scrollRef.current;
    onLayoutSnapshotChange({
      layout: 'split-v',
      scrollTop: scroller?.scrollTop ?? 0,
      scrollLeft: scroller?.scrollLeft ?? 0,
      expandedBlocks: cloneCollapseExpansionState(expandedBlocks),
    });
  }, [
    expandedBlocks,
    horizontalSplitEnabled,
    isWorkbookMode,
    leftPaneScrollRef,
    onLayoutSnapshotChange,
    rightPaneScrollRef,
    scrollRef,
    splitRatioRef,
  ]);

  useEffect(() => {
    if (isWorkbookMode || !onLayoutSnapshotChange) return;
    emitLayoutSnapshot();
  }, [emitLayoutSnapshot, expandedBlocks, isWorkbookMode, onLayoutSnapshotChange, splitRatio]);

  useEffect(() => {
    if (isWorkbookMode || !onExpandedBlocksChange) return;
    onExpandedBlocksChange(expandedBlocks);
  }, [expandedBlocks, isWorkbookMode, onExpandedBlocksChange]);

  useEffect(() => {
    if (isWorkbookMode || !onLayoutSnapshotChange) return undefined;
    const scrollTargets = horizontalSplitEnabled
      ? [leftPaneScrollRef.current, rightPaneScrollRef.current]
      : [scrollRef.current];

    const handleScroll = () => {
      if (snapshotEmitRafRef.current) return;
      snapshotEmitRafRef.current = requestAnimationFrame(() => {
        snapshotEmitRafRef.current = 0;
        emitLayoutSnapshot();
      });
    };

    scrollTargets.forEach((target) => target?.addEventListener('scroll', handleScroll, { passive: true }));
    return () => {
      scrollTargets.forEach((target) => target?.removeEventListener('scroll', handleScroll));
      if (snapshotEmitRafRef.current) {
        cancelAnimationFrame(snapshotEmitRafRef.current);
        snapshotEmitRafRef.current = 0;
      }
      emitLayoutSnapshot();
    };
  }, [emitLayoutSnapshot, horizontalSplitEnabled, isWorkbookMode, leftPaneScrollRef, onLayoutSnapshotChange, rightPaneScrollRef, scrollRef]);
}
