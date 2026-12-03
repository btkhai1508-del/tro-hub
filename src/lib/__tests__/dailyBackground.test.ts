import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedForToday, cleanPhoto, parseBackground, sizedPhotoUrl, vietnamDay } from '../dailyBackground.ts';

const photo = {
  url: 'https://images.unsplash.com/photo-1?ixid=abc&ixlib=rb-4.0.3',
  blurHash: 'LKO2',
  color: '#d9d9d9',
  author: 'Ann',
  authorUrl: 'https://unsplash.com/@ann?utm_source=tro_hub&utm_medium=referral',
  photoUrl: 'https://unsplash.com/photos/1?utm_source=tro_hub&utm_medium=referral',
};
const NOW = Date.parse('2026-12-03T03:00:00Z');

test('vietnamDay is UTC+7', () => {
  assert.equal(vietnamDay(Date.parse('2026-12-03T16:59:00Z')), '2026-12-03');
  assert.equal(vietnamDay(Date.parse('2026-12-03T17:00:00Z')), '2026-12-04');
});

test('sizedPhotoUrl: 1080 on narrow screens, 1920 otherwise, webp q70', () => {
  assert.equal(sizedPhotoUrl(photo.url, true), `${photo.url}&w=1080&q=70&fm=webp&fit=crop`);
  assert.equal(sizedPhotoUrl('https://images.unsplash.com/photo-2', false), 'https://images.unsplash.com/photo-2?w=1920&q=70&fm=webp&fit=crop');
});

test('cleanPhoto refuses photos not on Unsplash hosts', () => {
  assert.deepEqual(cleanPhoto(photo), photo);
  assert.equal(cleanPhoto({ ...photo, url: 'https://evil.example/x.jpg' }), null);
  assert.equal(cleanPhoto({ ...photo, authorUrl: 'javascript:alert(1)' }), null);
  assert.equal(cleanPhoto({ ...photo, url: 'http://images.unsplash.com/photo-1' }), null);
  assert.equal(cleanPhoto({ ...photo, color: 'red;background:url(x)' })?.color, '#808080');
});

test('parseBackground keeps the date and nulls', () => {
  assert.deepEqual(parseBackground({ success: true, date: '2026-12-03', light: photo, dark: null }), { date: '2026-12-03', light: photo, dark: null });
  assert.equal(parseBackground({ success: true }), null);
});

test('cachedForToday: only today, only with a photo, never throws', () => {
  const today = JSON.stringify({ date: '2026-12-03', light: photo, dark: photo });
  assert.equal(cachedForToday(today, NOW)?.date, '2026-12-03');
  assert.equal(cachedForToday(today, NOW + 86_400_000), null);
  assert.equal(cachedForToday(JSON.stringify({ date: '2026-12-03', light: null, dark: null }), NOW), null);
  assert.equal(cachedForToday('{not json', NOW), null);
  assert.equal(cachedForToday(null, NOW), null);
});
