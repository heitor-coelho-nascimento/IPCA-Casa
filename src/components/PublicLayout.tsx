import React, { useEffect, useState } from 'react';
import { openCookiePreferencesModal } from '../services/consent';
import { scrollToPageTop } from '../utils/scroll';

export interface PublicNavigationHandlers {
  onNavigate: (path: string) => void;
  onOpenLogin: () => void;
  onOpenRegister: () => void;
  onEnterDemo: () => void;
  onOpenTerms?: () => void;
  onOpenPlans?: () => void;
  currentUserDisplayName?: string | null;
  onGoToPanel?: () => void;
}

interface PublicLayoutProps extends PublicNavigationHandlers {
  currentPath: string;
  children: React.ReactNode;
}

const NAV_LINKS = [
  { path: '/', label: 'Início' },
  { path: '/como-funciona', label: 'Como Funciona' },
  { path: '/metodologia', label: 'Metodologia' },
  { path: '/ipca-oficial', label: 'IPCA Oficial' },
  { path: '/planos', label: 'Planos' },
  { path: '/privacidade', label: 'Privacidade' },
];

export const PublicLayout: React.FC<PublicLayoutProps> = ({
  currentPath,
  onNavigate,
  onOpenLogin,
  onEnterDemo,
  onOpenTerms,
  onOpenPlans,
  currentUserDisplayName,
  onGoToPanel,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [currentPath]);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;

    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };

    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setMobileMenuOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.body.style.overflow = originalOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [mobileMenuOpen]);

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const handleOpenPlansAction = () => {
    setMobileMenuOpen(false);
    if (onOpenPlans) {
      onOpenPlans();
    } else {
      onNavigate('/planos');
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] bg-[#f8f9ff] text-[#0b1c30] flex flex-col justify-between selection:bg-[#dae2fd]">
      {/* Top Navigation */}
      <header className="sticky top-0 z-40 border-b border-[#eff4ff] bg-[#ffffff]/90 backdrop-blur-md pt-[env(safe-area-inset-top)]">
        <div className="h-16 px-4 sm:px-6 lg:px-16 flex items-center justify-between gap-2 sm:gap-3">
          <button
            type="button"
            onClick={scrollToPageTop}
            aria-label="IPCA-Casa — voltar ao topo da página"
            className="flex items-center gap-2.5 sm:gap-3 cursor-pointer text-left min-w-0 shrink-0"
          >
            <div className="w-9 h-9 rounded-xl bg-[#000000] text-[#ffffff] flex items-center justify-center font-bold text-base shadow-sm shrink-0">
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                analytics
              </span>
            </div>
            <div className="flex flex-col min-w-0">
              <span className="font-bold text-lg sm:text-xl text-[#0b1c30] leading-none tracking-tight whitespace-nowrap">
                IPCA-Casa
              </span>
              <span className="hidden sm:block text-[11px] font-mono uppercase tracking-wider text-[#45464d] mt-0.5 whitespace-nowrap">
                Inteligência Financeira Real
              </span>
            </div>
          </button>

          <nav aria-label="Navegação principal" className="hidden lg:flex items-center gap-1">
            {NAV_LINKS.map((link) => {
              const active = currentPath === link.path;
              return (
                <a
                  key={link.path}
                  href={link.path}
                  onClick={(e) => handleLinkClick(e, link.path)}
                  aria-current={active ? 'page' : undefined}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#eff4ff] text-[#0b1c30]'
                      : 'text-[#45464d] hover:text-[#0b1c30] hover:bg-[#eff4ff]/60'
                  }`}
                >
                  {link.label}
                </a>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onEnterDemo}
              className="hidden xl:flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-[#45464d] hover:text-[#0b1c30] hover:bg-[#eff4ff] transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                science
              </span>
              <span>Explorar Demonstração</span>
            </button>

            {currentUserDisplayName && onGoToPanel ? (
              <button
                type="button"
                onClick={onGoToPanel}
                className="hidden sm:inline-flex items-center justify-center min-h-[40px] px-3 sm:px-4 py-2 rounded-lg text-xs font-semibold text-[#0b1c30] bg-[#eff4ff] hover:bg-[#dce9ff] transition-colors cursor-pointer max-w-[160px] truncate"
              >
                Painel ({currentUserDisplayName.split(' ')[0]})
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenLogin}
                className="hidden sm:inline-flex items-center justify-center min-h-[40px] px-3 sm:px-4 py-2 rounded-lg text-xs font-semibold text-[#0b1c30] hover:bg-[#eff4ff] transition-colors cursor-pointer whitespace-nowrap"
              >
                Entrar
              </button>
            )}

            <button
              type="button"
              onClick={handleOpenPlansAction}
              className="min-h-[40px] px-3 sm:px-5 py-2 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-all shadow-sm cursor-pointer whitespace-nowrap"
            >
              Quero Assinar
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-expanded={mobileMenuOpen}
              aria-controls="public-mobile-drawer"
              aria-label="Abrir menu de navegação"
              className="lg:hidden w-11 h-11 rounded-lg flex items-center justify-center text-[#0b1c30] hover:bg-[#eff4ff] transition-colors cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-[24px]" aria-hidden="true">
                menu
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Slide-over Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-[#0b1c30]/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />

          <div
            id="public-mobile-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Menu de navegação"
            className="relative z-10 w-80 max-w-[85vw] h-full h-[100dvh] bg-[#ffffff] shadow-2xl flex flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <div className="h-16 px-4 border-b border-[#eff4ff] flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  scrollToPageTop();
                  setMobileMenuOpen(false);
                }}
                aria-label="IPCA-Casa — voltar ao topo da página"
                className="flex items-center gap-2.5 text-left cursor-pointer"
              >
                <div className="w-8 h-8 rounded-lg bg-[#000000] text-[#ffffff] flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                    analytics
                  </span>
                </div>
                <div className="flex flex-col">
                  <span className="font-bold text-base text-[#0b1c30] leading-none tracking-tight">
                    IPCA-Casa
                  </span>
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#45464d] mt-0.5">
                    Navegação
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Fechar menu de navegação"
                className="w-11 h-11 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <nav
              aria-label="Links das páginas públicas"
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 flex flex-col gap-1.5"
            >
              {NAV_LINKS.map((link) => {
                const active = currentPath === link.path;
                return (
                  <a
                    key={link.path}
                    href={link.path}
                    onClick={(e) => handleLinkClick(e, link.path)}
                    aria-current={active ? 'page' : undefined}
                    className={`min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-between transition-colors ${
                      active
                        ? 'bg-[#131b2e] text-[#ffffff]'
                        : 'text-[#0b1c30] hover:bg-[#eff4ff]'
                    }`}
                  >
                    <span>{link.label}</span>
                    {active && (
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        chevron_right
                      </span>
                    )}
                  </a>
                );
              })}

              <div className="mt-3 pt-3 border-t border-[#eff4ff] flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onEnterDemo();
                  }}
                  className="min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold text-[#006a61] bg-[#86f2e4]/20 hover:bg-[#86f2e4]/35 flex items-center gap-2 transition-colors cursor-pointer text-left"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    science
                  </span>
                  <span>Explorar Demonstração</span>
                </button>

                {currentUserDisplayName && onGoToPanel ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onGoToPanel();
                    }}
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold text-[#0b1c30] bg-[#eff4ff] hover:bg-[#dce9ff] flex items-center gap-2 transition-colors cursor-pointer text-left"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      dashboard
                    </span>
                    <span className="truncate">Ir ao Painel ({currentUserDisplayName.split(' ')[0]})</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenLogin();
                    }}
                    className="min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold text-[#0b1c30] bg-[#eff4ff] hover:bg-[#dce9ff] flex items-center gap-2 transition-colors cursor-pointer text-left"
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      login
                    </span>
                    <span>Entrar na minha conta</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleOpenPlansAction}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-sm font-mono font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>Quero Assinar</span>
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                    arrow_forward
                  </span>
                </button>
              </div>
            </nav>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">{children}</div>

      {/* Institutional Footer with Internal Crawl Links */}
      <footer className="px-4 sm:px-6 lg:px-16 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] border-t border-[#eff4ff] bg-[#ffffff] text-xs text-[#45464d]">
        <div className="max-w-[1340px] mx-auto flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-bold text-[#0b1c30]">IPCA-Casa</span>
              <span>• Calculadora da Inflação Familiar e Poder de Compra Real</span>
            </div>
            <p className="text-[11px] text-[#76777d] leading-relaxed">
              Integração direta com séries públicas do IBGE / SIDRA (Tabelas 1737 e 7060). Uso educacional e de planejamento doméstico.
            </p>
          </div>

          <nav aria-label="Links institucionais do rodapé" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {NAV_LINKS.map((link) => (
              <a
                key={link.path}
                href={link.path}
                onClick={(e) => handleLinkClick(e, link.path)}
                className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4"
              >
                {link.label}
              </a>
            ))}
            <a
              href="/termos"
              onClick={(e) => handleLinkClick(e, '/termos')}
              className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4"
            >
              Termos de Uso
            </a>
            <button
              type="button"
              onClick={openCookiePreferencesModal}
              className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4 cursor-pointer"
            >
              Preferências de Cookies
            </button>
            <a
              href="/privacidade#contato-privacidade"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onNavigate('/privacidade');
              }}
              className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4"
            >
              Contato de Privacidade
            </a>
            <button
              type="button"
              onClick={onEnterDemo}
              className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4 cursor-pointer"
            >
              Modo Demonstração
            </button>
            {onOpenTerms && (
              <button
                type="button"
                onClick={onOpenTerms}
                className="py-1 inline-block hover:text-[#0b1c30] underline underline-offset-4 cursor-pointer"
              >
                Termos Rápidos
              </button>
            )}
          </nav>
        </div>
      </footer>
    </div>
  );
};
