import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitWithin, isSupportedImageType, COMPRESS } from '../src/lib/imageCompress';

test('fitWithin scales longest side down only', () => {
  assert.deepEqual(fitWithin(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(3000, 4000, 1600), { width: 1200, height: 1600 });
});

test('isSupportedImageType', () => {
  assert.equal(isSupportedImageType('application/pdf'), false);
  assert.equal(isSupportedImageType('video/mp4'), false);
  assert.equal(isSupportedImageType('image/jpeg'), true);
  assert.equal(isSupportedImageType('image/heic'), true);
  assert.equal(COMPRESS.TARGET_LENGTH, 1_200_000);
});
