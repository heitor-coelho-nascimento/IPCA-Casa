/**
 * Smoothly scrolls the current page back to the top without reloading,
 * changing routes, losing form/component state, or interrupting operations.
 * Respects `prefers-reduced-motion: reduce` for accessibility.
 */
export function scrollToPageTop(): void {
  if (typeof window === 'undefined') return;

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const behavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';

  try {
    window.scrollTo({ top: 0, left: 0, behavior });
  } catch {
    window.scrollTo(0, 0);
  }

  // Also reset any primary scroll container if the shell uses an inner scroller
  if (typeof document !== 'undefined') {
    const scrollers = document.querySelectorAll<HTMLElement>('[data-scroll-root="true"]');
    scrollers.forEach((el) => {
      if (el.scrollTop > 0) {
        try {
          el.scrollTo({ top: 0, left: 0, behavior });
        } catch {
          el.scrollTop = 0;
        }
      }
    });
  }
}
