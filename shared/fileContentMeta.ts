export type DetectedTextEncoding =
  | 'UTF-8'
  | 'UTF-8 BOM'
  | 'UTF-16LE'
  | 'UTF-16BE'
  | 'UTF-32LE'
  | 'UTF-32BE'
  | 'GB18030'
  | 'Big5'
  | 'Shift_JIS'
  | 'EUC-KR'
  | 'Windows-1252';

export interface BinaryFileSummary {
  byteLength: number;
  sha256: string;
  signatureLabel: string | null;
  hexPreview: string[];
  previewTruncated: boolean;
}

export interface BinaryDiffDescriptor {
  isIdentical: boolean;
  base: BinaryFileSummary | null;
  mine: BinaryFileSummary | null;
  firstDiffOffset: number | null;
  mixedBinaryAndText?: boolean;
}

export interface TextEncodingInfo {
  baseEncoding: DetectedTextEncoding | null;
  mineEncoding: DetectedTextEncoding | null;
}
