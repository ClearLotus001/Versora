import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Binary, Check, Copy, FileWarning } from 'lucide-react';
import { useI18n } from '@/context/i18n';
import type { BinaryDiffDescriptor, BinaryFileSummary } from '@/types';
import { copyText } from '@/utils/app/clipboard';
import { cssAlpha, cssVar } from '@/theme/cssUtils';
import Tooltip from '@/components/shared/Tooltip';
import { resolveDiffIndicatorCssPalette } from '@/utils/diff/diffIndicatorVisuals';

interface BinaryDiffViewProps {
  binaryDiff: BinaryDiffDescriptor;
  baseTitle: string;
  mineTitle: string;
  baseVersionLabel: string;
  mineVersionLabel: string;
  fileName: string;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unitIndex]}`;
}

function formatSizeDelta(baseBytes: number | null | undefined, mineBytes: number | null | undefined): string {
  if (baseBytes == null || mineBytes == null) return '—';
  const delta = mineBytes - baseBytes;
  if (delta === 0) return '0 B';
  const sign = delta > 0 ? '+' : '-';
  return `${sign}${formatByteSize(Math.abs(delta))} (${sign}${Math.abs(delta)} B)`;
}

function formatOffset(offset: number | null): string {
  if (offset == null) return '—';
  return `0x${offset.toString(16).toUpperCase().padStart(8, '0')} (${offset})`;
}

const BinarySideCard = memo(({
  side,
  title,
  versionLabel,
  summary,
  accent,
}: {
  side: 'base' | 'mine';
  title: string;
  versionLabel: string;
  summary: BinaryFileSummary | null;
  accent: string;
}) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const handleCopyHash = useCallback(() => {
    if (!summary?.sha256) return;
    void copyText(summary.sha256).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    });
  }, [summary]);

  return (
    <section
      data-testid={`binary-side-card-${side}`}
      className="rounded-2xl border border-border-default bg-bg-surface/85 p-4 flex flex-col gap-3 min-w-0"
      style={{
        boxShadow: `inset 0 1px 0 var(--liquid-glass-highlight), 0 8px 20px -18px ${cssAlpha('border2', '88')}`,
      }}>
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-full shrink-0"
            style={{ background: accent }}
          />
          <span className="font-ui text-[13px] font-bold text-text-title truncate">
            {title}
          </span>
        </div>
        {versionLabel && (
          <span
            className="px-2 py-0.5 rounded-md text-[11px] font-code shrink-0 border"
            style={{
              color: accent,
              borderColor: `color-mix(in srgb, ${accent} 34%, transparent)`,
              background: `color-mix(in srgb, ${accent} 10%, transparent)`,
            }}>
            {versionLabel}
          </span>
        )}
      </div>

      {!summary ? (
        <div className="text-[12px] text-text-secondary font-ui py-4 text-center">
          {t('binaryDiffMissingSide')}
        </div>
      ) : (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[12px] items-center">
          <dt className="text-text-secondary font-ui">{t('binaryDiffFormatLabel')}</dt>
          <dd className="text-text-title font-code truncate">
            {summary.signatureLabel || t('binaryDiffUnknownFormat')}
          </dd>

          <dt className="text-text-secondary font-ui">{t('binaryDiffSizeLabel')}</dt>
          <dd className="text-text-title font-code">
            {formatByteSize(summary.byteLength)} ({summary.byteLength.toLocaleString()} B)
          </dd>

          <dt className="text-text-secondary font-ui">{t('binaryDiffHashLabel')}</dt>
          <dd className="flex items-center gap-1.5 min-w-0">
            <span className="font-code text-[11px] text-text-primary truncate select-all">
              {summary.sha256}
            </span>
            <Tooltip content={copied ? t('binaryDiffCopiedHash') : t('binaryDiffCopyHash')} maxWidth={200}>
              <button
                type="button"
                onClick={handleCopyHash}
                aria-label={copied ? t('binaryDiffCopiedHash') : t('binaryDiffCopyHash')}
                className="shrink-0 size-6 rounded-md border border-border-default bg-bg-base/70 text-text-secondary hover:text-accent hover:bg-bg-surface-hover inline-flex items-center justify-center cursor-pointer transition-colors">
                {copied ? <Check size={12} /> : <Copy size={12} />}
              </button>
            </Tooltip>
          </dd>
        </dl>
      )}
    </section>
  );
});

const BinaryDiffView = memo(({
  binaryDiff,
  baseTitle,
  mineTitle,
  baseVersionLabel,
  mineVersionLabel,
  fileName,
}: BinaryDiffViewProps) => {
  const { t } = useI18n();
  const statusPalette = useMemo(
    () => resolveDiffIndicatorCssPalette(binaryDiff.isIdentical ? 'neutral' : 'modify'),
    [binaryDiff.isIdentical],
  );
  const delPalette = useMemo(() => resolveDiffIndicatorCssPalette('delete'), []);
  const addPalette = useMemo(() => resolveDiffIndicatorCssPalette('add'), []);

  const basePreview = binaryDiff.base?.hexPreview ?? [];
  const minePreview = binaryDiff.mine?.hexPreview ?? [];
  const maxPreviewLines = Math.max(basePreview.length, minePreview.length);
  const shownBytes = Math.max(
    binaryDiff.base ? Math.min(binaryDiff.base.byteLength, 1024) : 0,
    binaryDiff.mine ? Math.min(binaryDiff.mine.byteLength, 1024) : 0,
  );
  const maxTotalBytes = Math.max(
    binaryDiff.base?.byteLength ?? 0,
    binaryDiff.mine?.byteLength ?? 0,
  );
  const hasTruncatedPreview = Boolean(
    binaryDiff.base?.previewTruncated || binaryDiff.mine?.previewTruncated,
  );

  return (
    <div
      data-testid="binary-diff-view"
      className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden p-5 flex flex-col gap-4 bg-bg-base">
      <div className="w-full max-w-[1280px] mx-auto flex flex-col gap-4 min-w-0">
        <div
          className="rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3"
          style={{
            borderColor: statusPalette.border,
            background: `linear-gradient(135deg, ${statusPalette.softBackground} 0%, var(--bg-surface) 100%)`,
          }}>
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="size-9 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                borderColor: statusPalette.border,
                color: statusPalette.text,
                background: statusPalette.background,
              }}>
              {binaryDiff.mixedBinaryAndText ? <FileWarning size={18} /> : <Binary size={18} />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-ui text-[15px] font-bold text-text-title">
                  {binaryDiff.isIdentical
                    ? t('binaryDiffIdenticalTitle')
                    : t('binaryDiffChangedTitle')}
                </h2>
                {fileName && (
                  <span className="font-code text-[12px] text-text-secondary truncate max-w-[360px]">
                    {fileName}
                  </span>
                )}
              </div>
              {binaryDiff.mixedBinaryAndText && (
                <p className="mt-1 text-[12px] text-text-secondary font-ui">
                  {t('binaryDiffMixedNotice')}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-4 text-[12px] font-ui shrink-0 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="text-text-secondary">{t('binaryDiffDeltaLabel')}:</span>
              <span className="font-code text-text-title font-semibold">
                {formatSizeDelta(binaryDiff.base?.byteLength, binaryDiff.mine?.byteLength)}
              </span>
            </div>
            {!binaryDiff.isIdentical && (
              <div className="flex items-center gap-1.5">
                <span className="text-text-secondary">{t('binaryDiffFirstOffsetLabel')}:</span>
                <span className="font-code font-semibold" style={{ color: statusPalette.text }}>
                  {formatOffset(binaryDiff.firstDiffOffset)}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
          <BinarySideCard
            side="base"
            title={baseTitle}
            versionLabel={baseVersionLabel}
            summary={binaryDiff.base}
            accent={cssVar('versionBase')}
          />
          <BinarySideCard
            side="mine"
            title={mineTitle}
            versionLabel={mineVersionLabel}
            summary={binaryDiff.mine}
            accent={cssVar('versionMine')}
          />
        </div>

        <section className="rounded-2xl border border-border-default bg-bg-surface/85 overflow-hidden flex flex-col min-w-0">
          <div className="px-4 py-2.5 border-b border-border-default flex flex-wrap items-center justify-between gap-2 bg-bg-surface-solid">
            <span className="font-ui text-[12px] font-bold text-text-title">
              {t('binaryDiffHexPreviewTitle')}
            </span>
            {maxPreviewLines > 0 && (
              <span className="font-ui text-[11px] text-text-secondary">
                {hasTruncatedPreview
                  ? t('binaryDiffHexPreviewTruncated', {
                      shown: shownBytes,
                      total: maxTotalBytes.toLocaleString(),
                    })
                  : t('binaryDiffHexPreviewFull', {
                      total: maxTotalBytes.toLocaleString(),
                    })}
              </span>
            )}
          </div>

          {maxPreviewLines === 0 ? (
            <div className="p-6 text-center text-[12px] text-text-secondary font-ui">
              {t('binaryDiffNoPreview')}
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-border-default font-code text-[11.5px] leading-[1.6] select-text">
              <div className="overflow-x-auto p-3 min-w-0">
                {Array.from({ length: maxPreviewLines }, (_, index) => {
                  const leftLine = basePreview[index] ?? '';
                  const rightLine = minePreview[index] ?? '';
                  const isDifferent = leftLine !== rightLine;
                  return (
                    <div
                      key={`base-${index}`}
                      className="whitespace-pre px-2 rounded"
                      style={isDifferent ? {
                        background: delPalette.softBackground,
                        color: cssVar('t0'),
                      } : {
                        color: cssVar('t1'),
                      }}>
                      {leftLine || ' '}
                    </div>
                  );
                })}
              </div>
              <div className="overflow-x-auto p-3 min-w-0">
                {Array.from({ length: maxPreviewLines }, (_, index) => {
                  const leftLine = basePreview[index] ?? '';
                  const rightLine = minePreview[index] ?? '';
                  const isDifferent = leftLine !== rightLine;
                  return (
                    <div
                      key={`mine-${index}`}
                      className="whitespace-pre px-2 rounded"
                      style={isDifferent ? {
                        background: addPalette.softBackground,
                        color: cssVar('t0'),
                      } : {
                        color: cssVar('t1'),
                      }}>
                      {rightLine || ' '}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});

export default BinaryDiffView;
