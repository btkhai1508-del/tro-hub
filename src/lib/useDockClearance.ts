import { useEffect } from 'react';

/**
 * Keeps `--dock-clearance` on <html> equal to the space the floating bottom bar (`.kit-dock`) takes from the
 * bottom of the screen, safe area included. `.dock-clear` pads the page by that plus 24px, so the last line
 * of a page (the contact footer) ends above the bar instead of under it. Nothing is set while the bar is hidden.
 */
export function useDockClearance(): void {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const dock = document.querySelector<HTMLElement>('.kit-dock');
        const rect = dock?.getBoundingClientRect();
        if (!rect || rect.height === 0) return;
        root.style.setProperty('--dock-clearance', `${Math.max(0, Math.round(window.innerHeight - rect.top))}px`);
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const dock = document.querySelector<HTMLElement>('.kit-dock');
    if (dock && observer) observer.observe(dock);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, []);
}
