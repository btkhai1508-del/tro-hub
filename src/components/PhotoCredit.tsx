import React from 'react';
import { UNSPLASH_HOME } from '../lib/dailyBackground';
import { useShownBackgroundPhoto } from '../lib/useDailyBackground';

const PLACEMENT = {
  // Bottom-left of the login screen, inside its padding.
  login: 'photo-credit absolute bottom-1.5 left-3 z-20 sm:bottom-3 sm:left-4',
  // Wide screens in the app: the 16px strip under the floating sidebar (bottom-4), clear of the page content.
  corner: 'photo-credit fixed bottom-0 left-6 z-30 hidden lg:block',
  // Own small line under the contact line of the phone footer.
  footer: 'photo-credit block pt-1.5 text-center',
} as const;

/** "Ảnh: <tác giả> / Unsplash", required by Unsplash; nothing while the built-in wallpaper shows. */
export function PhotoCredit({ placement }: { placement: keyof typeof PLACEMENT }) {
  const photo = useShownBackgroundPhoto();
  if (!photo) return null;
  return (
    <p className={PLACEMENT[placement]}>
      Ảnh:{' '}
      <a href={photo.authorUrl} target="_blank" rel="noopener noreferrer">{photo.author}</a>
      {' / '}
      <a href={UNSPLASH_HOME} target="_blank" rel="noopener noreferrer">Unsplash</a>
    </p>
  );
}
