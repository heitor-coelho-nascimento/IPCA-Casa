import React, { useEffect } from 'react';
import { ProfileMode } from '../types';
import { getProfileModeCopy } from '../utils/profileMode';
import { scrollToPageTop } from '../utils/scroll';

export type NavTab =
  | 'visao-geral'
  | 'importacao-inteligente'
  | 'impacto-no-bolso'
  | 'pix-ou-cartao'
  | 'ipca-oficial'
  | 'minha-cesta-familiar'
  | 'precos-e-historico'
  | 'analise-da-inflacao'
  | 'renda-e-poder-de-compra'
  | 'estrategias-de-economia'
  | 'relatorios'
  | 'assinatura'
  | 'configuracoes';

export interface SidebarProps {
  currentTab?: NavTab;
  activeTab?: NavTab;
  onSelectTab: (tab: NavTab) => void;
  isDemo: boolean;
  onToggleDemo?: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onLogout?: () => void;
  userName?: string;
  userAvatar?: string;
  authProvider?: 'local' | 'google' | 'password' | 'email';
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
  profileMode?: ProfileMode;
  demoProfileLabel?: string;
  onChangeDemoProfile?: () => void;
  onGoToPlans?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  activeTab,
  onSelectTab,
  isDemo,
  isCollapsed,
  onToggleCollapse,
  onLogout,
  userName,
  userAvatar,
  authProvider,
  isMobileOpen = false,
  onCloseMobile,
  profileMode = 'pessoal',
  demoProfileLabel,
  onChangeDemoProfile,
  onGoToPlans,
}) => {
  const effectiveTab = activeTab || currentTab || 'visao-geral';
  const modeCopy = getProfileModeCopy(profileMode);

  // Bloqueio de scroll do body, suporte a Escape e fechamento ao redimensionar para desktop
  useEffect(() => {
    if (isMobileOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          onCloseMobile?.();
        }
      };
      const handleResize = () => {
        if (window.innerWidth >= 768) {
          onCloseMobile?.();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('resize', handleResize);
      return () => {
        document.body.style.overflow = originalOverflow;
        window.removeEventListener('keydown', handleKeyDown);
        window.removeEventListener('resize', handleResize);
      };
    }
    return undefined;
  }, [isMobileOpen, onCloseMobile]);

  const navItems = [
    { id: 'visao-geral' as NavTab, label: 'Visão geral', icon: 'grid_view' },
    { id: 'importacao-inteligente' as NavTab, label: 'IMPORTAÇÃO INTELIGENTE', icon: 'document_scanner', highlight: true },
    { id: 'impacto-no-bolso' as NavTab, label: 'Impacto no seu Bolso', icon: 'payments', highlight: true },
    { id: 'pix-ou-cartao' as NavTab, label: 'PIX OU CARTÃO?', icon: 'compare_arrows', highlight: true },
    { id: 'ipca-oficial' as NavTab, label: 'IPCA Oficial (IBGE)', icon: 'public' },
    { id: 'minha-cesta-familiar' as NavTab, label: modeCopy.basketNavLabel, icon: 'shopping_basket' },
    { id: 'precos-e-historico' as NavTab, label: 'Preços e histórico', icon: 'stacked_line_chart' },
    { id: 'analise-da-inflacao' as NavTab, label: 'Análise da inflação', icon: 'finance_mode' },
    { id: 'renda-e-poder-de-compra' as NavTab, label: modeCopy.incomeNavLabel, icon: 'price_change' },
    { id: 'estrategias-de-economia' as NavTab, label: 'Estratégias de economia', icon: 'lightbulb' },
    { id: 'relatorios' as NavTab, label: 'Fechamentos e relatórios', icon: 'article' },
    { id: 'assinatura' as NavTab, label: 'Minha Assinatura', icon: 'credit_card' },
    { id: 'configuracoes' as NavTab, label: 'Configurações', icon: 'tune' },
  ];

  const handleItemClick = (id: NavTab) => {
    onSelectTab(id);
    if (onCloseMobile) {
      onCloseMobile();
    }
  };

  const handleLogoClick = () => {
    scrollToPageTop();
    if (onCloseMobile) {
      onCloseMobile();
    }
  };

  const renderNavList = (collapsed: boolean, isMobile = false) => (
    <nav
      aria-label="Navegação do painel"
      className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-4 flex flex-col gap-1"
    >
      {navItems.map((item) => {
        const isActive = effectiveTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => handleItemClick(item.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`w-full ${
              isMobile ? 'min-h-[44px] py-2' : 'h-10'
            } px-3 rounded-lg flex items-center gap-3 transition-colors text-left cursor-pointer shrink-0 ${
              isActive
                ? 'bg-[#131b2e] text-[#ffffff] font-semibold shadow-[0_1px_3px_0_rgba(15,23,42,0.08)]'
                : item.highlight
                ? 'bg-[#86f2e4]/15 text-[#006a61] hover:bg-[#86f2e4]/25 font-medium'
                : 'text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30]'
            }`}
            title={item.label}
          >
            <span
              className={`material-symbols-outlined text-[20px] shrink-0 ${
                isActive ? 'text-[#ffffff]' : item.highlight ? 'text-[#006a61]' : 'text-[#45464d]'
              }`}
              aria-hidden="true"
            >
              {item.icon}
            </span>
            {!collapsed && (
              <span className="text-[13px] truncate flex-1">{item.label}</span>
            )}
            {!collapsed && item.id === 'impacto-no-bolso' && !isActive && (
              <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-[#006a61] text-[#ffffff] uppercase tracking-wider shrink-0">
                R$
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );

  const renderUserFooter = (collapsed: boolean, isMobile = false) => (
    <div
      className={`shrink-0 p-4 border-t border-[#eff4ff] flex flex-col gap-2 ${
        isMobile ? 'pb-[max(1rem,env(safe-area-inset-bottom))]' : ''
      }`}
    >
      {!collapsed && userName && (
        <div className="px-2 py-1 flex items-center gap-2.5">
          {userAvatar ? (
            <img
              src={userAvatar}
              alt={`Avatar de ${userName}`}
              width={28}
              height={28}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-full object-cover border border-[#e5eeff] shrink-0"
            />
          ) : (
            <div className="w-7 h-7 rounded-full bg-[#131b2e] text-[#ffffff] flex items-center justify-center text-[11px] font-semibold shrink-0">
              {userName.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-[#0b1c30] truncate">{userName}</div>
            <div className="text-[10px] font-mono text-[#76777d] truncate">
              {isDemo
                ? 'Sessão Demo'
                : authProvider === 'google'
                ? 'Conta Google'
                : 'Conta Verificada'}
            </div>
          </div>
        </div>
      )}

      {onLogout && (
        <button
          type="button"
          onClick={onLogout}
          className={`w-full ${
            isMobile ? 'min-h-[44px]' : 'h-9'
          } rounded-lg flex items-center justify-center gap-2 text-xs font-medium text-[#ba1a1a] hover:bg-[#ffdad6]/30 transition-colors cursor-pointer ${
            collapsed ? 'px-0' : 'px-3'
          }`}
          title={isDemo ? 'Sair do Modo Demonstração' : 'Encerrar Sessão'}
        >
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">logout</span>
          {!collapsed && <span>{isDemo ? 'Sair da Demonstração' : 'Encerrar Sessão'}</span>}
        </button>
      )}
    </div>
  );

  return (
    <>
      {/* 1. Desktop Sidebar (fixo/sticky no fluxo normal de tela) */}
      <aside
        className={`hidden md:flex flex-col shrink-0 h-screen h-[100dvh] sticky top-0 overflow-hidden bg-[#ffffff] border-r border-[#eff4ff] select-none transition-all duration-300 z-30 ${
          isCollapsed ? 'w-20' : 'w-72'
        }`}
      >
        {/* Brand Header */}
        <div className="h-16 px-4 lg:px-6 flex items-center justify-between gap-2 border-b border-[#eff4ff] shrink-0">
          <button
            type="button"
            onClick={handleLogoClick}
            aria-label="IPCA-Casa — voltar ao topo da página"
            className="flex items-center gap-3 overflow-hidden cursor-pointer text-left min-w-0"
          >
            <div className="w-8 h-8 rounded-lg bg-[#000000] text-[#ffffff] flex items-center justify-center shrink-0 font-bold text-base shadow-sm">
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">analytics</span>
            </div>
            {!isCollapsed && (
              <div className="flex flex-col min-w-0">
                <span className="font-semibold text-lg text-[#0b1c30] leading-none tracking-tight truncate">
                  IPCA-Casa
                </span>
                <span className="text-[11px] font-mono uppercase tracking-wider text-[#45464d] mt-0.5 truncate">
                  {modeCopy.badgeLabel}
                </span>
              </div>
            )}
          </button>
          <button
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer shrink-0"
            type="button"
            onClick={onToggleCollapse}
            aria-label={isCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
            title={isCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              {isCollapsed ? 'menu' : 'menu_open'}
            </span>
          </button>
        </div>

        {/* Demo Mode Notice */}
        {isDemo && !isCollapsed && (
          <div className="mx-4 mt-3 p-3 rounded-xl bg-[#eff4ff] border border-[#dce9ff] text-xs flex flex-col gap-2 shrink-0">
            <div className="flex items-center gap-1.5 font-bold text-[#006a61]">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">lock</span>
              <span className="truncate">{demoProfileLabel || 'Ambiente de Demonstração'}</span>
            </div>
            <p className="text-[11px] text-[#45464d] leading-snug">
              Dados fictícios somente leitura. As informações não podem ser alteradas.
            </p>
            <div className="flex flex-col gap-1.5 pt-0.5">
              {onChangeDemoProfile && (
                <button
                  type="button"
                  onClick={onChangeDemoProfile}
                  className="w-full h-8 px-2.5 rounded-lg bg-[#ffffff] border border-[#dce9ff] hover:border-[#0b1c30] text-[#0b1c30] text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  Trocar perfil demonstrativo
                </button>
              )}
              {onGoToPlans && (
                <button
                  type="button"
                  onClick={onGoToPlans}
                  className="w-full h-8 px-2.5 rounded-lg bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  Conhecer planos
                </button>
              )}
            </div>
          </div>
        )}

        {renderNavList(isCollapsed, false)}

        {renderUserFooter(isCollapsed, false)}
      </aside>

      {/* 2. Mobile Drawer & Overlay Backdrop */}
      {isMobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          {/* Backdrop com fechamento ao tocar fora */}
          <div
            className="fixed inset-0 bg-[#0b1c30]/50 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobile}
            aria-hidden="true"
          />

          {/* Painel do Drawer */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Menu de Navegação Principal"
            className="relative w-72 max-w-[85vw] h-full h-[100dvh] bg-[#ffffff] shadow-2xl z-50 flex flex-col overflow-hidden select-none pt-[env(safe-area-inset-top)]"
          >
            <div className="h-16 px-4 flex items-center justify-between gap-2 border-b border-[#eff4ff] shrink-0">
              <button
                type="button"
                onClick={handleLogoClick}
                aria-label="IPCA-Casa — voltar ao topo da página"
                className="flex items-center gap-3 cursor-pointer text-left min-w-0"
              >
                <div className="w-8 h-8 rounded-lg bg-[#000000] text-[#ffffff] flex items-center justify-center shrink-0 font-bold text-base shadow-sm">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">analytics</span>
                </div>
                <div className="flex flex-col min-w-0">
                  <span className="font-semibold text-lg text-[#0b1c30] leading-none tracking-tight truncate">
                    IPCA-Casa
                  </span>
                  <span className="text-[11px] font-mono uppercase tracking-wider text-[#45464d] mt-0.5 truncate">
                    {modeCopy.badgeLabel}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Fechar menu"
                className="w-11 h-11 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[22px]" aria-hidden="true">close</span>
              </button>
            </div>

            {isDemo && (
              <div className="mx-4 mt-3 p-3 rounded-xl bg-[#eff4ff] border border-[#dce9ff] text-xs flex flex-col gap-2 shrink-0">
                <div className="flex items-center gap-1.5 font-bold text-[#006a61]">
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">lock</span>
                  <span className="truncate">{demoProfileLabel || 'Ambiente de Demonstração'}</span>
                </div>
                <p className="text-[11px] text-[#45464d] leading-snug">
                  Dados fictícios somente leitura. As informações não podem ser alteradas.
                </p>
                <div className="flex flex-col gap-1.5 pt-0.5">
                  {onChangeDemoProfile && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeDemoProfile();
                        onCloseMobile?.();
                      }}
                      className="w-full min-h-[40px] px-2.5 rounded-lg bg-[#ffffff] border border-[#dce9ff] hover:border-[#0b1c30] text-[#0b1c30] text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Trocar perfil demonstrativo
                    </button>
                  )}
                  {onGoToPlans && (
                    <button
                      type="button"
                      onClick={() => {
                        onGoToPlans();
                        onCloseMobile?.();
                      }}
                      className="w-full min-h-[40px] px-2.5 rounded-lg bg-[#006a61] hover:bg-[#00554d] text-[#ffffff] text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Conhecer planos
                    </button>
                  )}
                </div>
              </div>
            )}

            {renderNavList(false, true)}

            {renderUserFooter(false, true)}
          </div>
        </div>
      )}
    </>
  );
};
