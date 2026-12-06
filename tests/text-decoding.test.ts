import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBinaryDiffDescriptor,
  decodeBufferToFilePayload,
  decodeWindowsProcessOutput,
} from '../electron/main/textDecoding';

function encodeUtf16(text: string, littleEndian: boolean, withBom: boolean): Buffer {
  const units: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (littleEndian) {
      units.push(code & 0xFF, (code >> 8) & 0xFF);
    } else {
      units.push((code >> 8) & 0xFF, code & 0xFF);
    }
  }
  const body = Buffer.from(units);
  if (!withBom) return body;
  const bom = Buffer.from(littleEndian ? [0xFF, 0xFE] : [0xFE, 0xFF]);
  return Buffer.concat([bom, body]);
}

function encodeUtf32(text: string, littleEndian: boolean): Buffer {
  const bytes: number[] = littleEndian ? [0xFF, 0xFE, 0x00, 0x00] : [0x00, 0x00, 0xFE, 0xFF];
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) ?? 0xFFFD;
    if (littleEndian) {
      bytes.push(cp & 0xFF, (cp >> 8) & 0xFF, (cp >> 16) & 0xFF, (cp >> 24) & 0xFF);
    } else {
      bytes.push((cp >> 24) & 0xFF, (cp >> 16) & 0xFF, (cp >> 8) & 0xFF, cp & 0xFF);
    }
  }
  return Buffer.from(bytes);
}

test('decodeBufferToFilePayload handles UTF-8, UTF-8 BOM, UTF-16LE/BE (with and without BOM), and UTF-32LE/BE', () => {
  const sample = 'Hello 世界 🚀\nLine 2';

  const utf8 = decodeBufferToFilePayload(Buffer.from(sample, 'utf8'));
  assert.equal(utf8.isBinary, false);
  assert.equal(utf8.encoding, 'UTF-8');
  assert.equal(utf8.content, sample);

  const utf8Bom = decodeBufferToFilePayload(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(sample, 'utf8')]));
  assert.equal(utf8Bom.isBinary, false);
  assert.equal(utf8Bom.encoding, 'UTF-8 BOM');
  assert.equal(utf8Bom.content, sample);

  const utf16LeBom = decodeBufferToFilePayload(encodeUtf16(sample, true, true));
  assert.equal(utf16LeBom.isBinary, false);
  assert.equal(utf16LeBom.encoding, 'UTF-16LE');
  assert.equal(utf16LeBom.content, sample);

  const utf16BeBom = decodeBufferToFilePayload(encodeUtf16(sample, false, true));
  assert.equal(utf16BeBom.isBinary, false);
  assert.equal(utf16BeBom.encoding, 'UTF-16BE');
  assert.equal(utf16BeBom.content, sample);

  const asciiMultiLine = 'line one=alpha\nline two=beta\nline three=gamma\n';
  const utf16LeNoBom = decodeBufferToFilePayload(encodeUtf16(asciiMultiLine, true, false));
  assert.equal(utf16LeNoBom.isBinary, false);
  assert.equal(utf16LeNoBom.encoding, 'UTF-16LE');
  assert.equal(utf16LeNoBom.content, asciiMultiLine);

  const utf16BeNoBom = decodeBufferToFilePayload(encodeUtf16(asciiMultiLine, false, false));
  assert.equal(utf16BeNoBom.isBinary, false);
  assert.equal(utf16BeNoBom.encoding, 'UTF-16BE');
  assert.equal(utf16BeNoBom.content, asciiMultiLine);

  const utf32Le = decodeBufferToFilePayload(encodeUtf32(sample, true));
  assert.equal(utf32Le.isBinary, false);
  assert.equal(utf32Le.encoding, 'UTF-32LE');
  assert.equal(utf32Le.content, sample);

  const utf32Be = decodeBufferToFilePayload(encodeUtf32(sample, false));
  assert.equal(utf32Be.isBinary, false);
  assert.equal(utf32Be.encoding, 'UTF-32BE');
  assert.equal(utf32Be.content, sample);
});

test('decodeBufferToFilePayload recovers legacy GB18030, Shift_JIS, EUC-KR, and Windows-1252 text without replacement mojibake', () => {
  // GBK/GB18030: "中文测试内容"
  const gbkBytes = Buffer.from([0xD6, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4, 0xC4, 0xDA, 0xC8, 0xDD]);
  const gbkPayload = decodeBufferToFilePayload(gbkBytes);
  assert.equal(gbkPayload.isBinary, false);
  assert.equal(gbkPayload.encoding, 'GB18030');
  assert.equal(gbkPayload.content, '中文测试内容');

  // Shift_JIS: "あいうえお"
  const sjisBytes = Buffer.from([0x82, 0xA0, 0x82, 0xA2, 0x82, 0xA4, 0x82, 0xA6, 0x82, 0xA8]);
  const sjisPayload = decodeBufferToFilePayload(sjisBytes);
  assert.equal(sjisPayload.isBinary, false);
  assert.equal(sjisPayload.encoding, 'Shift_JIS');
  assert.equal(sjisPayload.content, 'あいうえお');

  // EUC-KR: "안녕하세요"
  const eucKrBytes = Buffer.from([0xBE, 0xC8, 0xB3, 0xE7, 0xC7, 0xCF, 0xBC, 0xBC, 0xBF, 0xE4]);
  const eucKrPayload = decodeBufferToFilePayload(eucKrBytes);
  assert.equal(eucKrPayload.isBinary, false);
  assert.equal(eucKrPayload.encoding, 'EUC-KR');
  assert.equal(eucKrPayload.content, '안녕하세요');

  // Windows-1252: "Cafe\u0020na\u00EFve\u0020r\u00E9sum\u00E9" -> "Café naïve résumé"
  const win1252Bytes = Buffer.from([
    0x43, 0x61, 0x66, 0xE9, 0x20,
    0x6E, 0x61, 0xEF, 0x76, 0x65, 0x20,
    0x72, 0xE9, 0x73, 0x75, 0x6D, 0xE9,
  ]);
  const win1252Payload = decodeBufferToFilePayload(win1252Bytes);
  assert.equal(win1252Payload.isBinary, false);
  assert.equal(win1252Payload.encoding, 'Windows-1252');
  assert.equal(win1252Payload.content, 'Café naïve résumé');

  // Big5: "繁體中文，測試！"
  const big5Bytes = Buffer.from([
    0xC1, 0x63, 0xC5, 0xE9, 0xA4, 0xA4, 0xA4, 0xE5,
    0xA1, 0x41, 0xB4, 0xFA, 0xB8, 0xD5, 0xA1, 0x49,
  ]);
  const big5Payload = decodeBufferToFilePayload(big5Bytes);
  assert.equal(big5Payload.isBinary, false);
  assert.equal(big5Payload.encoding, 'Big5');
  assert.equal(big5Payload.content, '繁體中文，測試！');

  // GBK bytes in 0x81..0x9F / 0xE0..0xEF range without kana should decode as GB18030, not Shift_JIS
  const gbkLevel2Bytes = Buffer.from([0x9E, 0x76, 0xE0, 0xA4, 0xE1, 0xB0, 0xE2, 0xC1]);
  const gbkLevel2Payload = decodeBufferToFilePayload(gbkLevel2Bytes);
  assert.equal(gbkLevel2Payload.isBinary, false);
  assert.equal(gbkLevel2Payload.encoding, 'GB18030');
  assert.equal(gbkLevel2Payload.content, '瀡啶岚饬');

  // Shift_JIS mixed kanji + katakana: "日本語テスト"
  const sjisMixedBytes = Buffer.from([0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA, 0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
  const sjisMixedPayload = decodeBufferToFilePayload(sjisMixedBytes);
  assert.equal(sjisMixedPayload.isBinary, false);
  assert.equal(sjisMixedPayload.encoding, 'Shift_JIS');
  assert.equal(sjisMixedPayload.content, '日本語テスト');
});

test('decodeBufferToFilePayload detects binary signatures and control bytes, and buildBinaryDiffDescriptor reports offsets and mixed mode', () => {
  const pngA = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
  const pngB = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0E]);
  const zipBytes = Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const controlBytes = Buffer.from([0x01, 0x02, 0x03, 0x00, 0x05, 0x06, 0x07, 0x08]);

  const payloadPngA = decodeBufferToFilePayload(pngA);
  const payloadPngACopy = decodeBufferToFilePayload(Buffer.from(pngA));
  const payloadPngB = decodeBufferToFilePayload(pngB);
  const payloadZip = decodeBufferToFilePayload(zipBytes);
  const payloadControl = decodeBufferToFilePayload(controlBytes);

  assert.equal(payloadPngA.isBinary, true);
  assert.equal(payloadPngA.binarySummary?.signatureLabel, 'PNG');
  assert.equal(payloadZip.isBinary, true);
  assert.equal(payloadZip.binarySummary?.signatureLabel, 'ZIP / OOXML');
  assert.equal(payloadControl.isBinary, true);
  assert.equal(payloadControl.content, null);

  const identicalDesc = buildBinaryDiffDescriptor(payloadPngA, payloadPngACopy);
  assert.equal(identicalDesc.isIdentical, true);
  assert.equal(identicalDesc.firstDiffOffset, null);

  const diffDesc = buildBinaryDiffDescriptor(payloadPngA, payloadPngB);
  assert.equal(diffDesc.isIdentical, false);
  assert.equal(diffDesc.firstDiffOffset, 11);
  assert.equal(diffDesc.mixedBinaryAndText, undefined);

  const textPayload = decodeBufferToFilePayload(Buffer.from('plain utf-8 text', 'utf8'));
  const mixedDesc = buildBinaryDiffDescriptor(textPayload, payloadPngA);
  assert.equal(mixedDesc.isIdentical, false);
  assert.equal(mixedDesc.mixedBinaryAndText, true);
  assert.equal(mixedDesc.firstDiffOffset, 0);
});

test('decodeWindowsProcessOutput handles UTF-8, UTF-8 BOM, and legacy CP936/GBK child-process output', () => {
  assert.equal(decodeWindowsProcessOutput(undefined), '');
  assert.equal(decodeWindowsProcessOutput(Buffer.from('UTF-8 中文路径', 'utf8')), 'UTF-8 中文路径');
  assert.equal(
    decodeWindowsProcessOutput(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('带BOM输出', 'utf8')])),
    '带BOM输出',
  );
  // GBK: "错误" = 0xB4 0xED 0xCE 0xF3
  assert.equal(decodeWindowsProcessOutput(Buffer.from([0xB4, 0xED, 0xCE, 0xF3])), '错误');
});
