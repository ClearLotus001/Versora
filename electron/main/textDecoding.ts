import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import type {
  BinaryDiffDescriptor,
  BinaryFileSummary,
  DetectedTextEncoding,
} from '../../shared/fileContentMeta.js';
import type { FilePayload } from './types.js';

const MAX_TEXT_DECODE_BYTES = 64 * 1024 * 1024;
const BINARY_SAMPLE_BYTES = 65_536;
const HEX_PREVIEW_MAX_BYTES = 1024;
const HEX_BYTES_PER_LINE = 16;

interface BinarySignatureRule {
  label: string;
  match: (bytes: Uint8Array) => boolean;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

const BINARY_SIGNATURE_RULES: readonly BinarySignatureRule[] = [
  { label: 'PNG', match: (b) => startsWithBytes(b, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) },
  { label: 'JPEG', match: (b) => startsWithBytes(b, [0xFF, 0xD8, 0xFF]) },
  { label: 'GIF', match: (b) => startsWithAscii(b, 'GIF87a') || startsWithAscii(b, 'GIF89a') },
  { label: 'WebP', match: (b) => startsWithAscii(b, 'RIFF') && startsWithAscii(b, 'WEBP', 8) },
  { label: 'PDF', match: (b) => startsWithAscii(b, '%PDF-') },
  { label: 'ZIP / OOXML', match: (b) => startsWithBytes(b, [0x50, 0x4B, 0x03, 0x04]) || startsWithBytes(b, [0x50, 0x4B, 0x05, 0x06]) || startsWithBytes(b, [0x50, 0x4B, 0x07, 0x08]) },
  { label: 'OLE / CFB', match: (b) => startsWithBytes(b, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) },
  { label: 'GZIP', match: (b) => startsWithBytes(b, [0x1F, 0x8B, 0x08]) },
  { label: 'BZIP2', match: (b) => startsWithAscii(b, 'BZh') && b.length >= 4 && b[3]! >= 0x31 && b[3]! <= 0x39 },
  { label: 'XZ', match: (b) => startsWithBytes(b, [0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00]) },
  { label: '7z', match: (b) => startsWithBytes(b, [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) },
  { label: 'RAR', match: (b) => startsWithAscii(b, 'Rar!\x1A\x07') },
  { label: 'Zstandard', match: (b) => startsWithBytes(b, [0x28, 0xB5, 0x2F, 0xFD]) },
  { label: 'PE / EXE', match: (b) => startsWithBytes(b, [0x4D, 0x5A]) && hasNulByte(b.subarray(0, Math.min(b.length, 512))) },
  { label: 'ELF', match: (b) => startsWithBytes(b, [0x7F, 0x45, 0x4C, 0x46]) },
  { label: 'Mach-O', match: (b) => startsWithBytes(b, [0xCF, 0xFA, 0xED, 0xFE]) || startsWithBytes(b, [0xCE, 0xFA, 0xED, 0xFE]) || startsWithBytes(b, [0xCA, 0xFE, 0xBA, 0xBE]) && hasNulByte(b.subarray(0, Math.min(b.length, 64))) },
  { label: 'SQLite', match: (b) => startsWithAscii(b, 'SQLite format 3\0') },
  { label: 'WebAssembly', match: (b) => startsWithBytes(b, [0x00, 0x61, 0x73, 0x6D]) },
  { label: 'BMP', match: (b) => startsWithBytes(b, [0x42, 0x4D]) && b.length >= 14 && (b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0) },
  { label: 'ICO', match: (b) => startsWithBytes(b, [0x00, 0x00, 0x01, 0x00]) },
  { label: 'WAV', match: (b) => startsWithAscii(b, 'RIFF') && startsWithAscii(b, 'WAVE', 8) },
  { label: 'FLAC', match: (b) => startsWithAscii(b, 'fLaC') },
  { label: 'OGG', match: (b) => startsWithAscii(b, 'OggS') },
  { label: 'MP3 (ID3)', match: (b) => startsWithAscii(b, 'ID3') && b.length >= 10 && b[5] === 0 },
  { label: 'MP4 / ISOBMFF', match: (b) => b.length >= 12 && startsWithAscii(b, 'ftyp', 4) },
  { label: 'WOFF', match: (b) => startsWithAscii(b, 'wOFF') },
  { label: 'WOFF2', match: (b) => startsWithAscii(b, 'wOF2') },
  { label: 'OpenType', match: (b) => startsWithAscii(b, 'OTTO') },
  { label: 'TrueType', match: (b) => startsWithBytes(b, [0x00, 0x01, 0x00, 0x00, 0x00]) },
];

function hasNulByte(sample: Uint8Array): boolean {
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

function detectBinarySignature(sample: Uint8Array): string | null {
  for (const rule of BINARY_SIGNATURE_RULES) {
    if (rule.match(sample)) return rule.label;
  }
  return null;
}

function isDisallowedControlCode(code: number): boolean {
  // Allow HT(9), LF(10), CR(13); treat BEL/BS/VT/FF/ESC/other C0 + DEL as binary control chars.
  // Allow ESC(0x1B) only rarely unless high ratio.
  return (code < 0x20 && code !== 0x09 && code !== 0x0A && code !== 0x0D) || code === 0x7F;
}

function isBinaryTextCandidate(text: string): boolean {
  const sampleLength = Math.min(text.length, 8192);
  if (sampleLength === 0) return false;
  let badCount = 0;
  let replacementCount = 0;
  for (let i = 0; i < sampleLength; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) return true;
    if (code === 0xFFFD) {
      replacementCount += 1;
    } else if (isDisallowedControlCode(code)) {
      badCount += 1;
    }
  }
  if (replacementCount > 2 && replacementCount / sampleLength > 0.01) return true;
  if (badCount > 0 && sampleLength <= 32 && badCount / sampleLength > 0.15) return true;
  return badCount > 2 && badCount / sampleLength > 0.01;
}

function hasHighControlByteRatio(sample: Uint8Array): boolean {
  if (sample.length === 0) return false;
  let controlCount = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const byte = sample[i]!;
    if (byte === 0) return true;
    if (isDisallowedControlCode(byte)) {
      controlCount += 1;
    }
  }
  return controlCount > 2 && controlCount / sample.length > 0.01;
}

function isValidUtf16AsciiLowByte(byte: number): boolean {
  return byte === 0x09 || byte === 0x0A || byte === 0x0D || (byte >= 0x20 && byte <= 0x7E);
}

function detectUtf16WithoutBom(sample: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if (sample.length < 4 || sample.length % 2 !== 0) return null;
  const pairCount = Math.floor(Math.min(sample.length, 4096) / 2);
  if (pairCount < 2) return null;

  let evenZeros = 0;
  let oddZeros = 0;
  let leAsciiZeroPairs = 0;
  let beAsciiZeroPairs = 0;
  let leInvalidZeroPairs = 0;
  let beInvalidZeroPairs = 0;
  for (let i = 0; i < pairCount * 2; i += 2) {
    const first = sample[i]!;
    const second = sample[i + 1]!;
    if (first === 0 && second === 0) return null;
    if (first === 0) {
      evenZeros += 1;
      if (isValidUtf16AsciiLowByte(second)) beAsciiZeroPairs += 1;
      else beInvalidZeroPairs += 1;
    }
    if (second === 0) {
      oddZeros += 1;
      if (isValidUtf16AsciiLowByte(first)) leAsciiZeroPairs += 1;
      else leInvalidZeroPairs += 1;
    }
  }

  const evenRatio = evenZeros / pairCount;
  const oddRatio = oddZeros / pairCount;
  if (leInvalidZeroPairs === 0 && leAsciiZeroPairs >= 2 && oddRatio >= 0.3 && evenRatio <= 0.02) {
    return 'utf-16le';
  }
  if (beInvalidZeroPairs === 0 && beAsciiZeroPairs >= 2 && evenRatio >= 0.3 && oddRatio <= 0.02) {
    return 'utf-16be';
  }
  return null;
}

function decodeUtf32(bytes: Uint8Array, littleEndian: boolean): string {
  const usableLength = bytes.length - (bytes.length % 4);
  const chunks: string[] = [];
  for (let i = 0; i < usableLength; i += 4) {
    const codePoint = littleEndian
      ? (bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) >>> 0
      : (((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) >>> 0);
    if (codePoint <= 0x10FFFF && (codePoint < 0xD800 || codePoint > 0xDFFF)) {
      chunks.push(String.fromCodePoint(codePoint));
    } else {
      chunks.push('\uFFFD');
    }
  }
  if (usableLength < bytes.length) {
    chunks.push('\uFFFD');
  }
  return chunks.join('');
}

interface LegacyCandidate {
  encoding: Exclude<DetectedTextEncoding, 'UTF-8' | 'UTF-8 BOM' | 'UTF-16LE' | 'UTF-16BE' | 'UTF-32LE' | 'UTF-32BE'>;
  icuLabel: string;
}

const LEGACY_CANDIDATES: readonly LegacyCandidate[] = [
  { encoding: 'GB18030', icuLabel: 'gb18030' },
  { encoding: 'Big5', icuLabel: 'big5' },
  { encoding: 'Shift_JIS', icuLabel: 'shift_jis' },
  { encoding: 'EUC-KR', icuLabel: 'euc-kr' },
  { encoding: 'Windows-1252', icuLabel: 'windows-1252' },
];

function scoreDecodedText(
  text: string,
  encoding: LegacyCandidate['encoding'],
  rawBytes: Uint8Array,
): number {
  const sampleLen = Math.min(text.length, 16_384);
  let score = 0;
  let hanCount = 0;
  let kanaCount = 0;
  let hangulCount = 0;
  let replacementCount = 0;
  let suspiciousCount = 0;

  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xFFFD) {
      replacementCount += 1;
      score -= 25;
      continue;
    }
    if (code >= 0x4E00 && code <= 0x9FFF) {
      hanCount += 1;
      score += 3;
      continue;
    }
    if ((code >= 0x3000 && code <= 0x303F) || (code >= 0xFF00 && code <= 0xFFEF)) {
      if (code >= 0xFF65 && code <= 0xFF9F) {
        // Half-width katakana very commonly shows up as mojibake when decoding GBK as Shift_JIS
        score -= 1;
      } else {
        score += 2;
      }
      continue;
    }
    if ((code >= 0x3040 && code <= 0x30FF) || (code >= 0x31F0 && code <= 0x31FF)) {
      kanaCount += 1;
      score += 3;
      continue;
    }
    if (code >= 0xAC00 && code <= 0xD7AF) {
      hangulCount += 1;
      score += 3;
      continue;
    }
    if (code >= 0x0080 && code <= 0x009F) {
      suspiciousCount += 1;
      score -= 8;
      continue;
    }
    if (code >= 0xE000 && code <= 0xF8FF) {
      suspiciousCount += 1;
      score -= 6;
      continue;
    }
    if ((code >= 0x00C0 && code <= 0x00FF) && code !== 0x00D7 && code !== 0x00F7) {
      score += encoding === 'Windows-1252' ? 2 : -1;
    }
  }

  // Slight tie-breaker priors for distinct scripts
  if (encoding === 'Shift_JIS' && kanaCount > 0) {
    score += kanaCount * 4 + Math.min(hanCount, 100);
  }
  if (encoding === 'EUC-KR' && hangulCount > 0) {
    score += hangulCount > hanCount * 2 ? hangulCount * 2 : hangulCount;
  }
  if (encoding === 'GB18030' && hanCount > 0 && kanaCount === 0 && hangulCount === 0) {
    score += Math.min(hanCount, 200);
  }
  if (encoding === 'Big5' && hanCount > 0) {
    // Only prefer Big5 over GB18030 if Big5 actually scored cleanly higher
    score += Math.min(hanCount, 150);
  }

  // If high bytes are isolated Latin-1 bytes (>= 0xA0) surrounded by single-byte ASCII/whitespace, boost Windows-1252
  if (encoding === 'Windows-1252') {
    let isolatedHighBytes = 0;
    const scanLen = Math.min(rawBytes.length, 8192);
    for (let i = 0; i < scanLen; i += 1) {
      if (rawBytes[i]! >= 0xA0) {
        const prevHigh = i > 0 && rawBytes[i - 1]! >= 0x80;
        const nextHigh = i + 1 < scanLen && rawBytes[i + 1]! >= 0x80;
        if (!prevHigh && !nextHigh) isolatedHighBytes += 1;
      }
    }
    score += isolatedHighBytes * 4;
    if (replacementCount === 0 && suspiciousCount === 0) score += 2;
  }

  return score;
}

function decodeLegacyText(bytes: Uint8Array): { text: string; encoding: DetectedTextEncoding } {
  const sampleBytes = bytes.length > 32_768 ? bytes.subarray(0, 32_768) : bytes;
  let bestCandidate: LegacyCandidate | null = null;
  let bestScore = -Infinity;

  for (const candidate of LEGACY_CANDIDATES) {
    try {
      const strictDecoder = new TextDecoder(candidate.icuLabel, { fatal: true });
      const sampleText = strictDecoder.decode(sampleBytes);
      const score = scoreDecodedText(sampleText, candidate.encoding, sampleBytes) + 100;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = candidate;
      }
    } catch {
      // Not valid strictly in this encoding; keep checking other fatal decoders
    }
  }

  if (bestCandidate) {
    try {
      const fullDecoder = new TextDecoder(bestCandidate.icuLabel, { fatal: true });
      return { text: fullDecoder.decode(bytes), encoding: bestCandidate.encoding };
    } catch {
      // Fall back to permissive decode if tail outside 32KB sample had an odd byte
      const permissive = new TextDecoder(bestCandidate.icuLabel);
      return { text: permissive.decode(bytes), encoding: bestCandidate.encoding };
    }
  }

  // If every single strict encoding failed (still passed binary check), try permissive gb18030 vs utf-8
  let bestFallbackEncoding: DetectedTextEncoding = 'UTF-8';
  let bestFallbackText = new TextDecoder('utf-8').decode(bytes);
  let bestFallbackScore = -Infinity;

  for (const candidate of LEGACY_CANDIDATES) {
    try {
      const text = new TextDecoder(candidate.icuLabel).decode(bytes);
      const score = scoreDecodedText(text, candidate.encoding, sampleBytes);
      if (score > bestFallbackScore) {
        bestFallbackScore = score;
        bestFallbackEncoding = candidate.encoding;
        bestFallbackText = text;
      }
    } catch {
      // Ignore unsupported decoder label
    }
  }

  return { text: bestFallbackText, encoding: bestFallbackEncoding };
}

function formatHexPreviewLines(bytes: Uint8Array, maxBytes = HEX_PREVIEW_MAX_BYTES): string[] {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];

  for (let offset = 0; offset < limit; offset += HEX_BYTES_PER_LINE) {
    const end = Math.min(offset + HEX_BYTES_PER_LINE, limit);
    const hexParts: string[] = [];
    let ascii = '';

    for (let i = 0; i < HEX_BYTES_PER_LINE; i += 1) {
      if (offset + i < end) {
        const value = bytes[offset + i]!;
        hexParts.push(value.toString(16).padStart(2, '0'));
        ascii += value >= 0x20 && value <= 0x7E ? String.fromCharCode(value) : '.';
      } else {
        hexParts.push('  ');
      }
    }

    const leftHex = hexParts.slice(0, 8).join(' ');
    const rightHex = hexParts.slice(8).join(' ');
    const offsetHex = offset.toString(16).padStart(8, '0');
    lines.push(`${offsetHex}  ${leftHex}  ${rightHex}  |${ascii}|`);
  }

  return lines;
}

function makeBinaryPayload(
  bytes: Uint8Array,
  readMs: number,
  signatureLabel: string | null,
  sha256?: string,
  totalByteLength?: number,
): FilePayload {
  const byteLength = totalByteLength ?? bytes.length;
  const digest = sha256 ?? createHash('sha256').update(bytes).digest('hex');
  const head = bytes.subarray(0, Math.min(bytes.length, HEX_PREVIEW_MAX_BYTES));
  const binarySummary: BinaryFileSummary = {
    byteLength,
    sha256: digest,
    signatureLabel,
    hexPreview: formatHexPreviewLines(head, HEX_PREVIEW_MAX_BYTES),
    previewTruncated: byteLength > HEX_PREVIEW_MAX_BYTES,
  };
  return {
    content: null,
    isBinary: true,
    encoding: null,
    binarySummary,
    rawHeadBytes: bytes.length <= HEX_PREVIEW_MAX_BYTES ? Buffer.from(bytes) : Buffer.from(bytes.subarray(0, BINARY_SAMPLE_BYTES)),
    perf: { readMs, byteLength },
  };
}

export function decodeBufferToFilePayload(buffer: Buffer, readMs = 0): FilePayload {
  const sample = buffer.subarray(0, Math.min(buffer.length, BINARY_SAMPLE_BYTES));
  const signatureLabel = detectBinarySignature(sample);
  if (signatureLabel) {
    return makeBinaryPayload(buffer, readMs, signatureLabel);
  }

  // BOM checks MUST precede raw NUL-byte binary detection for UTF-16/UTF-32
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    const withoutBom = buffer.subarray(3);
    if (hasHighControlByteRatio(withoutBom.subarray(0, BINARY_SAMPLE_BYTES))) {
      return makeBinaryPayload(buffer, readMs, null);
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(withoutBom);
      return {
        content: text,
        isBinary: false,
        encoding: 'UTF-8 BOM',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    } catch {
      const legacy = decodeLegacyText(withoutBom);
      return {
        content: legacy.text,
        isBinary: false,
        encoding: legacy.encoding,
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
  }

  if (buffer.length >= 4 && buffer[0] === 0xFF && buffer[1] === 0xFE && buffer[2] === 0x00 && buffer[3] === 0x00) {
    const text = decodeUtf32(buffer.subarray(4), true);
    if (!isBinaryTextCandidate(text)) {
      return {
        content: text,
        isBinary: false,
        encoding: 'UTF-32LE',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
    return makeBinaryPayload(buffer, readMs, null);
  }

  if (buffer.length >= 4 && buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0xFE && buffer[3] === 0xFF) {
    const text = decodeUtf32(buffer.subarray(4), false);
    if (!isBinaryTextCandidate(text)) {
      return {
        content: text,
        isBinary: false,
        encoding: 'UTF-32BE',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
    return makeBinaryPayload(buffer, readMs, null);
  }

  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    const body = buffer.subarray(2);
    const usable = body.subarray(0, body.length - (body.length % 2));
    const text = new TextDecoder('utf-16le').decode(usable);
    if (!isBinaryTextCandidate(text) && body.length % 2 === 0) {
      return {
        content: text,
        isBinary: false,
        encoding: 'UTF-16LE',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
    return makeBinaryPayload(buffer, readMs, null);
  }

  if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
    const body = buffer.subarray(2);
    const usable = body.subarray(0, body.length - (body.length % 2));
    const text = new TextDecoder('utf-16be').decode(usable);
    if (!isBinaryTextCandidate(text) && body.length % 2 === 0) {
      return {
        content: text,
        isBinary: false,
        encoding: 'UTF-16BE',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
    return makeBinaryPayload(buffer, readMs, null);
  }

  const bomlessUtf16 = detectUtf16WithoutBom(sample);
  if (bomlessUtf16 && buffer.length % 2 === 0) {
    const text = new TextDecoder(bomlessUtf16).decode(buffer);
    if (!isBinaryTextCandidate(text)) {
      return {
        content: text,
        isBinary: false,
        encoding: bomlessUtf16 === 'utf-16le' ? 'UTF-16LE' : 'UTF-16BE',
        binarySummary: null,
        rawHeadBytes: Buffer.from(sample),
        perf: { readMs, byteLength: buffer.length },
      };
    }
  }

  if (hasHighControlByteRatio(sample)) {
    return makeBinaryPayload(buffer, readMs, null);
  }

  try {
    const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return {
      content: utf8Text,
      isBinary: false,
      encoding: 'UTF-8',
      binarySummary: null,
      rawHeadBytes: Buffer.from(sample),
      perf: { readMs, byteLength: buffer.length },
    };
  } catch {
    const legacy = decodeLegacyText(buffer);
    return {
      content: legacy.text,
      isBinary: false,
      encoding: legacy.encoding,
      binarySummary: null,
      rawHeadBytes: Buffer.from(sample),
      perf: { readMs, byteLength: buffer.length },
    };
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function readHeadSample(filePath: string, size: number): Promise<Buffer> {
  const length = Math.min(size, BINARY_SAMPLE_BYTES);
  if (length <= 0) return Buffer.alloc(0);
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readFileToDecodedPayload(filePath: string, size: number): Promise<FilePayload> {
  const start = performance.now();
  if (size <= MAX_TEXT_DECODE_BYTES) {
    const buffer = await fs.promises.readFile(filePath);
    return decodeBufferToFilePayload(buffer, performance.now() - start);
  }

  const sample = await readHeadSample(filePath, size);
  const signatureLabel = detectBinarySignature(sample);
  const bomlessUtf16 = detectUtf16WithoutBom(sample);
  const hasBom = (sample.length >= 2 && ((sample[0] === 0xFF && sample[1] === 0xFE) || (sample[0] === 0xFE && sample[1] === 0xFF)))
    || (sample.length >= 3 && sample[0] === 0xEF && sample[1] === 0xBB && sample[2] === 0xBF);
  const likelyBinary = Boolean(signatureLabel) || (!hasBom && !bomlessUtf16 && hasHighControlByteRatio(sample));

  if (likelyBinary) {
    const sha256 = await computeFileSha256(filePath);
    return makeBinaryPayload(sample, performance.now() - start, signatureLabel, sha256, size);
  }

  throw new Error(`Text file is too large to decode in memory (${(size / (1024 * 1024)).toFixed(1)} MB; limit ${MAX_TEXT_DECODE_BYTES / (1024 * 1024)} MB).`);
}

function summarizeNonBinaryPayload(payload: FilePayload): BinaryFileSummary {
  const headSource = payload.rawHeadBytes ?? Buffer.from(payload.content ?? '', 'utf8');
  const hashSource = payload.content != null && (!payload.rawHeadBytes || payload.rawHeadBytes.length < payload.perf.byteLength)
    ? Buffer.from(payload.content, 'utf8')
    : headSource;
  const head = headSource.subarray(0, Math.min(headSource.length, HEX_PREVIEW_MAX_BYTES));
  return {
    byteLength: payload.perf.byteLength,
    sha256: createHash('sha256').update(hashSource).digest('hex'),
    signatureLabel: payload.encoding ? `Text (${payload.encoding})` : 'Text',
    hexPreview: formatHexPreviewLines(head, HEX_PREVIEW_MAX_BYTES),
    previewTruncated: payload.perf.byteLength > HEX_PREVIEW_MAX_BYTES,
  };
}

export function buildBinaryDiffDescriptor(
  basePayload: FilePayload,
  minePayload: FilePayload,
): BinaryDiffDescriptor {
  const baseSummary = basePayload.binarySummary ?? (basePayload.perf.byteLength > 0 || basePayload.content != null ? summarizeNonBinaryPayload(basePayload) : null);
  const mineSummary = minePayload.binarySummary ?? (minePayload.perf.byteLength > 0 || minePayload.content != null ? summarizeNonBinaryPayload(minePayload) : null);
  const mixedBinaryAndText = Boolean(basePayload.isBinary) !== Boolean(minePayload.isBinary);

  const isIdentical = !mixedBinaryAndText
    && baseSummary != null
    && mineSummary != null
    && baseSummary.byteLength === mineSummary.byteLength
    && baseSummary.sha256 === mineSummary.sha256;

  let firstDiffOffset: number | null = null;
  if (!isIdentical) {
    const leftBytes = basePayload.rawHeadBytes;
    const rightBytes = minePayload.rawHeadBytes;
    if (leftBytes && rightBytes) {
      const minLen = Math.min(leftBytes.length, rightBytes.length);
      for (let i = 0; i < minLen; i += 1) {
        if (leftBytes[i] !== rightBytes[i]) {
          firstDiffOffset = i;
          break;
        }
      }
      if (firstDiffOffset === null && (leftBytes.length !== rightBytes.length || (baseSummary?.byteLength ?? 0) !== (mineSummary?.byteLength ?? 0))) {
        firstDiffOffset = minLen;
      }
    }
  }

  return {
    isIdentical,
    base: baseSummary,
    mine: mineSummary,
    firstDiffOffset,
    ...(mixedBinaryAndText ? { mixedBinaryAndText: true } : {}),
  };
}

export function decodeWindowsProcessOutput(buffer: Buffer | string | undefined | null): string {
  if (!buffer) return '';
  if (typeof buffer === 'string') return buffer;
  if (buffer.length === 0) return '';

  const startOffset = (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) ? 3 : 0;
  const slice = startOffset ? buffer.subarray(startOffset) : buffer;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(slice);
    } catch {
      return slice.toString('utf8');
    }
  }
}
