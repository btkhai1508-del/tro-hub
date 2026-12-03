import React from 'react';
import { useTheme } from '../context/ThemeContext';
import { useDailyBackground } from '../lib/useDailyBackground';
import { PhotoCredit } from './PhotoCredit';

/** Original wallpapers extracted from the supplied macOS 26 material boards.
 * Render one theme at a time so hidden artwork doesn't compete with page loads.
 * The day's Unsplash photo (light or dark, by theme) fades in over it once loaded; until then, or when
 * there is none, the built-in artwork stays. */
export function Background({ login = false }: { login?: boolean }) {
  const { isDark } = useTheme();
  const { layers, active, photoShown } = useDailyBackground(isDark);
  return (
    <>
      <div aria-hidden="true" className="app-wallpaper pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <img
          src={isDark ? '/backgrounds/macos26-dark.webp' : '/backgrounds/macos26-light.webp'}
          alt=""
          draggable={false}
          width={3024}
          height={1964}
          decoding="async"
          fetchPriority="high"
          data-theme={isDark ? 'dark' : 'light'}
          className={photoShown ? 'wallpaper-art wallpaper-art-hidden' : 'wallpaper-art'}
        />
        {layers.map((layer) => (
          <div key={layer.theme} className="wallpaper-photo" data-active={layer.theme === active ? 'true' : 'false'} style={{ backgroundColor: layer.photo.color }}>
            <img src={layer.src} alt="" draggable={false} decoding="async" className="wallpaper-photo-img" />
          </div>
        ))}
        <div className="wallpaper-photo-veil" data-on={photoShown ? 'true' : 'false'} />
        <div className={login ? 'wallpaper-overlay wallpaper-overlay-login' : 'wallpaper-overlay'} />
      </div>
      {/* Phones in the app get the credit in ContactFooter (the bottom bar covers the corner). */}
      <PhotoCredit placement={login ? 'login' : 'corner'} />
    </>
  );
}
