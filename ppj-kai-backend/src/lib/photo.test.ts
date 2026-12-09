import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePhotoSource } from './photo';

test('parsePhotoSource accepts only kamera and galeri', () => {
  assert.equal(parsePhotoSource('kamera'), 'kamera');
  assert.equal(parsePhotoSource('galeri'), 'galeri');
  assert.equal(parsePhotoSource('Galeri'), null);
  assert.equal(parsePhotoSource(undefined), null);
  assert.equal(parsePhotoSource(5), null);
});
