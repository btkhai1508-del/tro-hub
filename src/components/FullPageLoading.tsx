import { useEffect, useState } from 'react';

/**
 * Whole-page loading layer (refresh, month change): fades the page out a little and shows one spinner in the
 * middle, over the sidebar and the bottom bar too. Fades in 160 ms / out 220 ms; with prefers-reduced-motion
 * it appears and disappears without animation. Replaces the "Đang cập nhật dữ liệu…" pill next to the title,
 * which pushed the header around.
 */
export function FullPageLoading({ show }: { show: boolean }) {
  const [mounted, setMounted] = useState(show);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (show) {
      setMounted(true);
      const raf = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const t = setTimeout(() => setMounted(false), 240);
    return () => clearTimeout(t);
  }, [show]);

  if (!mounted) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy={show}
      className={`full-page-loading fixed inset-0 z-[60] flex items-center justify-center bg-white/55 backdrop-blur-[1px] dark:bg-neutral-950/55 motion-reduce:transition-none ${visible ? 'opacity-100 duration-[160ms]' : 'opacity-0 duration-[220ms]'} transition-opacity ease-out`}
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/90 text-neutral-900 shadow-lg dark:bg-neutral-800/90 dark:text-white">
        <span aria-hidden="true" className="ui-spinner h-7 w-7 motion-reduce:[animation-duration:1.6s]" />
      </span>
      <span className="sr-only">Đang tải dữ liệu…</span>
    </div>
  );
}
