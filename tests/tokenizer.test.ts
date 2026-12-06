import test from 'node:test';
import assert from 'node:assert/strict';

import { tokenize } from '../src/engine/text/tokenizer';

test('tokenize keeps # characters inside string literals as strings rather than comments', () => {
  const colorTokens = tokenize('const color = "#ff00aa";');
  assert.equal(
    colorTokens.some((token) => token.type === 'string' && token.text === '"#ff00aa"'),
    true,
  );
  assert.equal(
    colorTokens.some((token) => token.type === 'comment'),
    false,
  );

  const urlTokens = tokenize('const url = "https://a.test/#sec";');
  assert.equal(
    urlTokens.some((token) => token.type === 'string' && token.text === '"https://a.test/#sec"'),
    true,
  );
  assert.equal(
    urlTokens.some((token) => token.type === 'comment'),
    false,
  );
});

test('tokenize does not misclassify JS private class fields as hash comments', () => {
  const tokens = tokenize('this.#secret = value + 1;');
  assert.equal(
    tokens.some((token) => token.type === 'comment'),
    false,
  );
  assert.equal(tokens.map((token) => token.text).join(''), 'this.#secret = value + 1;');
});

test('tokenize detects full-line and trailing Python or Shell hash comments', () => {
  const leadingComment = tokenize('# leading comment');
  assert.deepEqual(leadingComment, [{ type: 'comment', text: '# leading comment' }]);

  const trailingComment = tokenize('x = 1 # trailing note');
  assert.equal(
    trailingComment.some((token) => token.type === 'comment' && token.text === '# trailing note'),
    true,
  );
  assert.equal(
    trailingComment.some((token) => token.type === 'keyword' || (token.type === 'plain' && token.text.includes('x = '))),
    true,
  );
});
