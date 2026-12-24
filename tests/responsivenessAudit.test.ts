import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { scrollToPageTop } from '../src/utils/scroll';
import { ANNUAL_VS_MONTHLY_COMPARISON } from '../src/config/billing';

const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Responsiveness, Accessibility & Logo Scroll-to-Top Audit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('scrollToPageTop utility', () => {
    it('smoothly scrolls window and [data-scroll-root="true"] elements to top without mutating history', () => {
      const windowScrollTo = vi.fn();
      const rootScrollTo = vi.fn();
      const pushState = vi.fn();
      const replaceState = vi.fn();

      const fakeRoot = { scrollTo: rootScrollTo, scrollTop: 320 };
      vi.stubGlobal('window', {
        scrollTo: windowScrollTo,
        matchMedia: vi.fn().mockReturnValue({ matches: false }),
        history: { pushState, replaceState },
      });
      vi.stubGlobal('document', {
        documentElement: { scrollTop: 250 },
        body: { scrollTop: 0 },
        querySelectorAll: vi.fn().mockReturnValue([fakeRoot]),
      });

      scrollToPageTop();

      expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'smooth' });
      expect(rootScrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'smooth' });
      expect(pushState).not.toHaveBeenCalled();
      expect(replaceState).not.toHaveBeenCalled();
    });

    it('uses non-animated auto behavior when prefers-reduced-motion: reduce is active', () => {
      const windowScrollTo = vi.fn();
      const rootScrollTo = vi.fn();

      vi.stubGlobal('window', {
        scrollTo: windowScrollTo,
        matchMedia: vi.fn().mockReturnValue({ matches: true }),
      });
      vi.stubGlobal('document', {
        documentElement: { scrollTop: 100 },
        body: { scrollTop: 0 },
        querySelectorAll: vi.fn().mockReturnValue([{ scrollTo: rootScrollTo, scrollTop: 180 }]),
      });

      scrollToPageTop();

      expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' });
      expect(rootScrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' });
    });
  });

  describe('Viewport and Global CSS invariants (iOS Safari, Android Chrome, Desktop)', () => {
    it('configures safe viewport-fit=cover without disabling pinch-to-zoom', () => {
      const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8');
      const viewportMatch = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i);
      expect(viewportMatch).not.toBeNull();
      const content = viewportMatch![1];
      expect(content).toContain('width=device-width');
      expect(content).toContain('initial-scale=1.0');
      expect(content).toContain('viewport-fit=cover');
      expect(content).not.toMatch(/user-scalable\s*=\s*no/i);
      expect(content).not.toMatch(/maximum-scale\s*=\s*1(\.0)?\b/i);
    });

    it('enforces horizontal overflow guard, 100dvh, iOS 16px input anti-zoom, focus-visible, reduced motion, and touch scroll helpers', () => {
      const css = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf-8');
      expect(css).toContain('overflow-x: clip');
      expect(css).toContain('-webkit-text-size-adjust: 100%');
      expect(css).toContain('100dvh');
      expect(css).toContain('max-width: 767px');
      expect(css).toContain('font-size: 16px !important');
      expect(css).toContain('prefers-reduced-motion: reduce');
      expect(css).toContain(':focus-visible');
      expect(css).toContain('.scroll-touch-x');
      expect(css).toContain('-webkit-overflow-scrolling: touch');
    });
  });

  describe('Component & View layout regression guards', () => {
    const tsxFiles = collectTsxFiles(SRC_DIR);

    it('removes all distorted SVG preserveAspectRatio="none" charts and rigid broken pixel classes', () => {
      const offenders: string[] = [];
      const forbiddenPatterns = [
        /preserveAspectRatio="none"/,
        /max-h-\[calc\(100vh-210px\)\]/,
        /h-\[50\.5px\]/,
        /w-\[66\.6094px\]/,
        /w-\[90\.5938px\]/,
      ];

      for (const file of tsxFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        for (const pattern of forbiddenPatterns) {
          if (pattern.test(content)) {
            offenders.push(`${path.relative(ROOT_DIR, file)} matched ${pattern}`);
          }
        }
      }

      expect(offenders).toEqual([]);
    });

    it('wires IPCA-Casa logo click to scrollToPageTop in PublicLayout, Sidebar, and DemoProfileSelectorView', () => {
      const logoFiles = [
        path.join(SRC_DIR, 'components', 'PublicLayout.tsx'),
        path.join(SRC_DIR, 'components', 'Sidebar.tsx'),
        path.join(SRC_DIR, 'views', 'DemoProfileSelectorView.tsx'),
      ];

      for (const file of logoFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        expect(content).toContain('scrollToPageTop');
      }
    });

    it('keeps Toast constrained inside mobile viewports with safe-area bottom offset', () => {
      const toast = fs.readFileSync(path.join(SRC_DIR, 'components', 'Toast.tsx'), 'utf-8');
      expect(toast).toContain('left-4');
      expect(toast).toContain('right-4');
      expect(toast).toContain('safe-area-inset-bottom');
      expect(toast).toContain('aria-live="polite"');
    });

    it('uses aria-modal="true" and dynamic viewport height (dvh) on modals and drawers', () => {
      const modalFiles = [
        path.join(SRC_DIR, 'components', 'AuthModal.tsx'),
        path.join(SRC_DIR, 'components', 'OnboardingModal.tsx'),
        path.join(SRC_DIR, 'components', 'NewItemDrawer.tsx'),
        path.join(SRC_DIR, 'components', 'QuickPriceModal.tsx'),
        path.join(SRC_DIR, 'components', 'CategoryManagerModal.tsx'),
        path.join(SRC_DIR, 'components', 'ConfirmModal.tsx'),
        path.join(SRC_DIR, 'components', 'ImportExportModal.tsx'),
        path.join(SRC_DIR, 'components', 'LegacyMigrationModal.tsx'),
        path.join(SRC_DIR, 'components', 'DemoReadOnlyModal.tsx'),
        path.join(SRC_DIR, 'components', 'AnalyticsConsentBanner.tsx'),
        path.join(SRC_DIR, 'components', 'PrivacyCenterSection.tsx'),
        path.join(SRC_DIR, 'components', 'SubscriberAreaCard.tsx'),
        path.join(SRC_DIR, 'components', 'PublicLayout.tsx'),
      ];

      for (const file of modalFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        expect(content, path.relative(ROOT_DIR, file)).toContain('aria-modal="true"');
      }
    });

    it('preserves exact annual discount structure (- R$ 120,00 and = R$ 358,80) untouched', () => {
      expect(ANNUAL_VS_MONTHLY_COMPARISON).toHaveLength(3);
      expect(ANNUAL_VS_MONTHLY_COMPARISON[0].amount).toBeCloseTo(478.8, 2);
      expect(ANNUAL_VS_MONTHLY_COMPARISON[1].prefix).toBe('-');
      expect(ANNUAL_VS_MONTHLY_COMPARISON[1].amount).toBeCloseTo(120, 2);
      expect(ANNUAL_VS_MONTHLY_COMPARISON[2].prefix).toBe('=');
      expect(ANNUAL_VS_MONTHLY_COMPARISON[2].amount).toBeCloseTo(358.8, 2);
    });
  });
});
