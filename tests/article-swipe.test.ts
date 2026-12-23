import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleSwipe } from '../src/web/lib/articleSwipe.js';

test('article drags adapt to phone width and tolerate a slight diagonal', () => {
  assert.equal(articleSwipe(-39, 24, 400, 390), 'next');
  assert.equal(articleSwipe(32, -8, 400, 320), 'previous');
  assert.equal(articleSwipe(44, 0, 400, 720), 'previous');
  assert.equal(articleSwipe(31, 0, 400, 280), undefined);
});

test('short flicks switch articles, slow drift and vertical gestures do not', () => {
  assert.equal(articleSwipe(-24, 3, 110, 390), 'next');
  assert.equal(articleSwipe(24, 0, 250, 390), undefined);
  assert.equal(articleSwipe(23, 0, 50, 390), undefined);
  assert.equal(articleSwipe(60, 50, 100, 390), undefined);
  assert.equal(articleSwipe(-40, 120, 100, 390), undefined);
});
