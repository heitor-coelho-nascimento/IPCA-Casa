import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EconomicCalculationSummary, FamilyProfile, ProfileMode } from '../types';
import { IBGESeriesMetadata } from '../services/ibge';
import { formatIsoDateBR } from '../utils/dates';
import { getProfileModeCopy, resolveProfileMode } from '../utils/profileMode';

export interface HeaderProps {
  isSidebarCollapsed: boolean;
  activeProfile: FamilyProfile;
  profiles: FamilyProfile[];
  onSelectProfile: (profileId: string) => void;
  ibgeData?: IBGESeriesMetadata | null;
  summary?: EconomicCalculationSummary | null;
  searchTerm?: string;
  onSearchChange?: (value: string) => void;
  onOpenNewItem?: () => void;
  onResetToDemo?: () => void;
  onNavigateToSettings?: () => void;
  onCreateProfile?: () => void;
  selectedTimeframe?: string;
  onSelectTimeframe?: (tf: '12M' | 'YTD' | '1M') => void;
  onSwitchToEmptyBasket?: () => void;
  onSwitchToDemoBasket?: () => void;
  isDemo?: boolean;
  demoProfileLabel?: string;
  onChangeDemoProfile?: () => void;
  userAvatarUrl?: string;
  onOpenMobileMenu?: () => void;
  profileMode?: ProfileMode;
}

interface DynamicAlert {
  id: string;
  title: string;
  description: string;
  icon: string;
  tone: 'danger' | 'success' | 'info';
}

function formatSignedPercent(val: number): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2).replace('.', ',')}%`;
}

function formatBRLCompact(val: number): string {
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export const Header: React.FC<HeaderProps> = ({
  isSidebarCollapsed,
  activeProfile,
  profiles,
  onSelectProfile,
  ibgeData = null,
  summary = null,
  searchTerm = '',
  onSearchChange = () => {},
  onNavigateToSettings = () => {},
  onCreateProfile,
  selectedTimeframe = '12M',
  onSelectTimeframe = () => {},
  isDemo = false,
  demoProfileLabel,
  onChangeDemoProfile,
  userAvatarUrl,
  onOpenMobileMenu,
  profileMode,
}) => {
  const modeCopy = getProfileModeCopy(profileMode || activeProfile.profileMode);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showIBGEMetadata, setShowIBGEMetadata] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showTimeframeMenu, setShowTimeframeMenu] = useState(false);
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  const timeframes: { id: '12M' | 'YTD' | '1M'; label: string }[] = [
    { id: '12M', label: 'Últimos 12 meses' },
    { id: 'YTD', label: 'Ano Atual (YTD)' },
    { id: '1M', label: 'Último Mês' },
  ];

  const currentLabel =
    timeframes.find((t) => t.id === selectedTimeframe)?.label || 'Últimos 12 meses';

  const closeAllMenus = () => {
    setShowProfileMenu(false);
    setShowTimeframeMenu(false);
    setShowNotifications(false);
  };

  useEffect(() => {
    const anyOpen =
      showProfileMenu || showTimeframeMenu || showNotifications || showIBGEMetadata || showMobileSearch;
    if (!anyOpen) return undefined;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowProfileMenu(false);
        setShowTimeframeMenu(false);
        setShowNotifications(false);
        setShowIBGEMetadata(false);
        setShowMobileSearch(false);
      }
    };

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (
        (showProfileMenu || showTimeframeMenu || showNotifications) &&
        headerRef.current &&
        !headerRef.current.contains(e.target as Node)
      ) {
        setShowProfileMenu(false);
        setShowTimeframeMenu(false);
        setShowNotifications(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [showProfileMenu, showTimeframeMenu, showNotifications, showIBGEMetadata, showMobileSearch]);

  const toggleMenu = (target: 'profile' | 'timeframe' | 'notifications') => {
    setShowProfileMenu(target === 'profile' ? (prev) => !prev : false);
    setShowTimeframeMenu(target === 'timeframe' ? (prev) => !prev : false);
    setShowNotifications(target === 'notifications' ? (prev) => !prev : false);
  };

  const alerts = useMemo<DynamicAlert[]>(() => {
    const list: DynamicAlert[] = [];

    if (ibgeData && (ibgeData.sourceMode === 'contingency' || ibgeData.sourceMode === 'cached_live')) {
      list.push({
        id: 'ibge-mode',
        title:
          ibgeData.sourceMode === 'cached_live'
            ? 'Série IBGE em Cache Local'
            : 'Série IBGE em Contingência Offline',
        description:
          ibgeData.sourceMode === 'cached_live'
            ? `Exibindo último retorno oficial salvo (${formatIsoDateBR(ibgeData.cachedFromAt || ibgeData.consultedAt)}).`
            : 'Sem resposta da API SIDRA no momento. Exibindo referência auditada até nova conexão.',
        icon: 'cloud_off',
        tone: 'info',
      });
    }

    if (!summary) return list;

    if (summary.totalItemsCount === 0) {
      list.push({
        id: 'empty-basket',
        title:
          modeCopy.mode === 'negocio'
            ? 'Cesta de Custos Vazia'
            : modeCopy.mode === 'estudante'
            ? 'Cesta Estudantil Vazia'
            : 'Cesta Familiar Vazia',
        description:
          modeCopy.mode === 'negocio'
            ? 'Cadastre insumos, matérias-primas e despesas operacionais em Insumos e Custos para medir sua variação real.'
            : modeCopy.mode === 'estudante'
            ? 'Cadastre lanches, transporte, materiais e cursos em Cesta Estudantil para acompanhar o impacto no seu orçamento.'
            : 'Cadastre produtos ou serviços em Minha Cesta e Gastos para apurar a inflação real da residência.',
        icon: 'shopping_basket',
        tone: 'info',
      });
      return list;
    }

    const topVillain = summary.topVillains.find((v) => v.weightedContribution > 0);
    if (topVillain) {
      list.push({
        id: 'top-villain',
        title: `Maior Pressão: ${topVillain.name}`,
        description: `Contribuição de +${topVillain.weightedContribution.toFixed(2).replace('.', ',')} p.p. com peso de ${topVillain.weightPercent.toFixed(1).replace('.', ',')}% na cesta.`,
        icon: 'trending_up',
        tone: 'danger',
      });
    }

    if (summary.eligibleItemsCount > 0 && ibgeData) {
      if (summary.spreadPP >= 0.5) {
        list.push({
          id: 'spread-high',
          title:
            modeCopy.mode === 'negocio'
              ? 'Custos Acima do IPCA Oficial'
              : modeCopy.mode === 'estudante'
              ? 'Gastos Estudantis Acima do IBGE'
              : 'Inflação Pessoal Acima do IBGE',
          description: `${
            modeCopy.mode === 'negocio'
              ? 'A variação de custos do negócio está'
              : modeCopy.mode === 'estudante'
              ? 'Sua cesta estudantil está'
              : 'Seu IPCA-Casa está'
          } +${summary.spreadPP.toFixed(2).replace('.', ',')} p.p. acima do IPCA oficial (${formatSignedPercent(ibgeData.accumulated12MRate)}).`,
          icon: 'warning',
          tone: 'danger',
        });
      } else if (summary.spreadPP <= -0.5) {
        list.push({
          id: 'spread-low',
          title: 'Cesta Abaixo do IPCA Oficial',
          description: `Sua composição familiar está ${summary.spreadPP.toFixed(2).replace('.', ',')} p.p. abaixo da média nacional no período.`,
          icon: 'check_circle',
          tone: 'success',
        });
      }
    }

    if (
      summary.purchasingPower.hasIncomeData &&
      summary.purchasingPower.monthlyPurchasingDeficitOrGain !== null &&
      summary.purchasingPower.monthlyPurchasingDeficitOrGain < 0
    ) {
      list.push({
        id: 'income-deficit',
        title: 'Perda Real do Poder de Compra',
        description: `Defasagem mensal estimada em ${formatBRLCompact(summary.purchasingPower.monthlyPurchasingDeficitOrGain)} frente à inflação da sua cesta.`,
        icon: 'price_change',
        tone: 'danger',
      });
    }

    return list;
  }, [summary, ibgeData, modeCopy.mode]);

  const hasCriticalAlert = alerts.some((a) => a.tone === 'danger');

  const ibgeHeaderText = useMemo(() => {
    if (!ibgeData || !Number.isFinite(ibgeData.accumulated12MRate)) {
      return 'IPCA Oficial IBGE: Carregando...';
    }
    return `IPCA Oficial IBGE: ${formatSignedPercent(ibgeData.accumulated12MRate)}`;
  }, [ibgeData]);

  const searchPlaceholder =
    modeCopy.mode === 'negocio'
      ? 'Buscar insumo ou custo...'
      : modeCopy.mode === 'estudante'
      ? 'Buscar na cesta estudantil...'
      : 'Buscar na cesta familiar...';

  const searchAriaLabel =
    modeCopy.mode === 'negocio'
      ? 'Buscar insumo ou custo'
      : modeCopy.mode === 'estudante'
      ? 'Buscar na cesta estudantil'
      : 'Buscar na cesta familiar';

  return (
    <>
      <header
        ref={headerRef}
        className="sticky top-0 z-30 w-full bg-[#f8f9ff]/90 backdrop-blur-xl border-b border-[#eff4ff] transition-all pt-[env(safe-area-inset-top)]"
      >
        <div className="h-16 w-full flex items-center justify-between gap-2 px-3 sm:px-6">
          {/* Left: Mobile trigger, Selectors & IBGE Tag */}
          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
            {onOpenMobileMenu && (
              <button
                type="button"
                onClick={onOpenMobileMenu}
                aria-label="Abrir menu de navegação"
                className="md:hidden w-11 h-11 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[22px]" aria-hidden="true">menu</span>
              </button>
            )}

            {/* Profile Switcher */}
            <div className="relative min-w-0">
              <button
                onClick={() => toggleMenu('profile')}
                aria-expanded={showProfileMenu}
                aria-haspopup="menu"
                className="flex items-center gap-1.5 sm:gap-2 bg-[#eff4ff] hover:bg-[#e5eeff] min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-lg cursor-pointer transition-colors max-w-[140px] sm:max-w-[220px]"
                type="button"
              >
                <span className="material-symbols-outlined text-[18px] text-[#45464d] shrink-0" aria-hidden="true">group</span>
                <span className="text-xs sm:text-[14px] font-medium text-[#0b1c30] truncate">
                  {activeProfile.name}
                </span>
                <span className="material-symbols-outlined text-[16px] text-[#45464d] shrink-0" aria-hidden="true">expand_more</span>
              </button>

              {showProfileMenu && (
                <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:left-0 top-[4.25rem] sm:top-full sm:mt-1.5 sm:w-72 max-h-[70dvh] overflow-y-auto bg-[#ffffff] rounded-xl shadow-xl border border-[#eff4ff] p-2 z-50">
                  <div className="px-2.5 py-1.5 text-[11px] font-mono text-[#76777d] uppercase tracking-wider">
                    {isDemo ? demoProfileLabel || 'Perfil Demonstrativo Ativo' : 'Selecione o Perfil Familiar'}
                  </div>
                  {profiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onSelectProfile(p.id);
                        setShowProfileMenu(false);
                      }}
                      className={`w-full min-h-[44px] sm:min-h-0 flex items-center justify-between px-3 py-2 rounded-lg text-left text-sm transition-colors cursor-pointer ${
                        p.id === activeProfile.id
                          ? 'bg-[#eff4ff] text-[#0b1c30] font-semibold'
                          : 'text-[#45464d] hover:bg-[#f8f9ff]'
                      }`}
                    >
                      <div className="flex flex-col min-w-0">
                        <span className="truncate">{p.name}</span>
                        <span className="text-[11px] text-[#76777d] font-normal truncate">
                          {p.referenceRegion} · {getProfileModeCopy(resolveProfileMode(p.profileMode)).shortTitle}
                        </span>
                      </div>
                      {p.id === activeProfile.id && (
                        <span className="material-symbols-outlined text-[16px] text-[#006a61] shrink-0" aria-hidden="true">
                          check
                        </span>
                      )}
                    </button>
                  ))}
                  <div className="border-t border-[#eff4ff] mt-1 pt-1 flex flex-col gap-1">
                    {isDemo && onChangeDemoProfile && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowProfileMenu(false);
                          onChangeDemoProfile();
                        }}
                        className="w-full min-h-[40px] sm:min-h-0 flex items-center gap-2 px-3 py-2 sm:py-1.5 text-xs text-[#006a61] font-semibold hover:bg-[#eff4ff] rounded-lg cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">swap_horiz</span>
                        <span>Trocar perfil demonstrativo</span>
                      </button>
                    )}
                    {onCreateProfile && !isDemo && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowProfileMenu(false);
                          onCreateProfile();
                        }}
                        className="w-full min-h-[40px] sm:min-h-0 flex items-center gap-2 px-3 py-2 sm:py-1.5 text-xs text-[#006a61] font-medium hover:bg-[#eff4ff] rounded-lg cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">person_add</span>
                        <span>Novo Perfil Familiar</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowProfileMenu(false);
                        onNavigateToSettings();
                      }}
                      className="w-full min-h-[40px] sm:min-h-0 flex items-center gap-2 px-3 py-2 sm:py-1.5 text-xs text-[#0b1c30] hover:bg-[#eff4ff] rounded-lg cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">tune</span>
                      <span>{isDemo ? 'Ver Configurações (Somente Leitura)' : 'Gerenciar Perfis & Região'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Timeframe Switcher */}
            <div className="relative shrink-0">
              <button
                onClick={() => toggleMenu('timeframe')}
                aria-expanded={showTimeframeMenu}
                aria-haspopup="menu"
                aria-label={`Período de análise: ${currentLabel}`}
                className="flex items-center gap-1.5 sm:gap-2 bg-[#eff4ff] hover:bg-[#e5eeff] h-10 px-2.5 sm:px-3 rounded-lg cursor-pointer transition-colors"
                type="button"
              >
                <span className="material-symbols-outlined text-[18px] text-[#45464d] shrink-0" aria-hidden="true">calendar_today</span>
                <span className="text-xs sm:text-[13px] font-mono text-[#0b1c30] font-medium whitespace-nowrap">
                  <span className="sm:hidden">{selectedTimeframe}</span>
                  <span className="hidden sm:inline">{currentLabel}</span>
                </span>
                <span className="material-symbols-outlined text-[16px] text-[#45464d] shrink-0" aria-hidden="true">expand_more</span>
              </button>

              {showTimeframeMenu && (
                <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:left-0 top-[4.25rem] sm:top-full sm:mt-1.5 sm:w-52 bg-[#ffffff] rounded-xl shadow-xl border border-[#eff4ff] p-1.5 z-50">
                  {timeframes.map((tf) => (
                    <button
                      key={tf.id}
                      type="button"
                      onClick={() => {
                        onSelectTimeframe(tf.id);
                        setShowTimeframeMenu(false);
                      }}
                      className={`w-full min-h-[40px] sm:min-h-0 text-left px-3 py-2 sm:py-1.5 rounded-lg text-xs cursor-pointer ${
                        selectedTimeframe === tf.id
                          ? 'bg-[#eff4ff] font-semibold text-[#0b1c30]'
                          : 'text-[#45464d] hover:bg-[#f8f9ff]'
                      }`}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Official IBGE Indicator Button (Desktop) */}
            <button
              onClick={() => {
                closeAllMenus();
                setShowIBGEMetadata(true);
              }}
              className="hidden xl:flex items-center gap-2 bg-[#dce9ff] hover:bg-[#d3e4fe] h-10 px-3.5 rounded-full cursor-pointer transition-colors shrink-0"
              type="button"
              title="Clique para auditar a série oficial do IBGE"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  ibgeData?.sourceMode === 'live'
                    ? 'bg-[#006a61] animate-pulse'
                    : 'bg-[#497cff]'
                }`}
              />
              <span className="font-mono text-[12px] text-[#497cff] font-semibold whitespace-nowrap">
                {ibgeHeaderText}
              </span>
              <span className="material-symbols-outlined text-[14px] text-[#497cff] shrink-0" aria-hidden="true">info</span>
            </button>
          </div>

          {/* Right: Search, IBGE (Compact), Actions & Profile */}
          <div className="flex items-center gap-1 sm:gap-2.5 shrink-0">
            {/* Desktop Search Bar */}
            <div className="relative hidden md:flex items-center">
              <span className="material-symbols-outlined absolute left-3 text-[18px] text-[#45464d]" aria-hidden="true">search</span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel}
                className="h-9 pl-9 pr-8 w-[200px] lg:w-[224px] rounded-lg bg-[#eff4ff] text-[#0b1c30] placeholder:text-[#45464d] text-sm focus:outline-none focus:bg-[#ffffff] focus:ring-1 focus:ring-[#006a61] transition-all"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 text-[#76777d] hover:text-[#0b1c30] cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
                </button>
              )}
            </div>

            {/* Mobile Search Toggle */}
            <button
              type="button"
              onClick={() => {
                closeAllMenus();
                setShowMobileSearch((prev) => !prev);
              }}
              aria-expanded={showMobileSearch}
              aria-label={showMobileSearch ? 'Fechar busca' : 'Abrir busca'}
              className={`md:hidden w-10 h-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                showMobileSearch || searchTerm
                  ? 'bg-[#dce9ff] text-[#0b1c30]'
                  : 'text-[#45464d] hover:bg-[#eff4ff] hover:text-[#0b1c30]'
              }`}
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
                {showMobileSearch ? 'search_off' : 'search'}
              </span>
            </button>

            {/* Compact IBGE Metadata Trigger (< xl) */}
            <button
              type="button"
              onClick={() => {
                closeAllMenus();
                setShowIBGEMetadata(true);
              }}
              aria-label="Auditar metadados oficiais do IBGE"
              title={ibgeHeaderText}
              className="hidden sm:flex xl:hidden w-10 h-10 rounded-lg items-center justify-center text-[#497cff] bg-[#dce9ff]/70 hover:bg-[#dce9ff] transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]" aria-hidden="true">account_balance</span>
            </button>

            {/* Notifications Button */}
            <div className="relative">
              <button
                onClick={() => toggleMenu('notifications')}
                aria-expanded={showNotifications}
                aria-label="Notificações e Alertas"
                className="relative w-10 h-10 md:w-9 md:h-9 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#dce9ff] hover:text-[#0b1c30] transition-colors cursor-pointer"
                type="button"
                title="Notificações e Alertas"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">notifications</span>
                {hasCriticalAlert && (
                  <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#ba1a1a]" />
                )}
              </button>

              {showNotifications && (
                <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:right-0 top-[4.25rem] sm:top-full sm:mt-1.5 sm:w-80 max-h-[70dvh] overflow-y-auto bg-[#ffffff] rounded-xl shadow-xl border border-[#eff4ff] p-3 z-50">
                  <div className="flex items-center justify-between pb-2 border-b border-[#eff4ff] gap-2">
                    <span className="font-semibold text-sm text-[#0b1c30]">Alertas do Orçamento</span>
                    <span
                      className={`text-[11px] font-mono px-2 py-0.5 rounded shrink-0 ${
                        alerts.length > 0
                          ? 'text-[#006a61] bg-[#86f2e4]/30'
                          : 'text-[#76777d] bg-[#eff4ff]'
                      }`}
                    >
                      {alerts.length} {alerts.length === 1 ? 'Ativo' : 'Ativos'}
                    </span>
                  </div>

                  {alerts.length === 0 ? (
                    <div className="py-5 px-2 text-center text-xs text-[#76777d]">
                      Nenhum alerta ativo para o perfil selecionado.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2 mt-2 text-xs max-h-72 overflow-y-auto">
                      {alerts.map((al) => (
                        <div key={al.id} className="p-2.5 rounded-lg bg-[#eff4ff] text-[#0b1c30]">
                          <div
                            className={`font-semibold flex items-center gap-1 ${
                              al.tone === 'danger'
                                ? 'text-[#ba1a1a]'
                                : al.tone === 'success'
                                ? 'text-[#006a61]'
                                : 'text-[#497cff]'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[14px] shrink-0" aria-hidden="true">{al.icon}</span>
                            <span className="truncate">{al.title}</span>
                          </div>
                          <p className="text-[#45464d] mt-0.5 leading-relaxed">{al.description}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* User Profile Avatar */}
            <div className="flex items-center gap-2 pl-1.5 sm:pl-2 border-l border-[#eff4ff]">
              <button
                type="button"
                onClick={onNavigateToSettings}
                aria-label={`Configurações do perfil ${activeProfile.name}`}
                title={`Perfil: ${activeProfile.name}`}
                className="w-10 h-10 md:w-9 md:h-9 rounded-full flex items-center justify-center cursor-pointer hover:opacity-90 transition-opacity"
              >
                {userAvatarUrl && !avatarLoadError ? (
                  <img
                    src={userAvatarUrl}
                    alt={`Foto de perfil de ${activeProfile.name}`}
                    width={32}
                    height={32}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarLoadError(true)}
                    className="w-8 h-8 rounded-full object-cover shadow-sm border border-[#e5eeff]"
                  />
                ) : (
                  <span className="w-8 h-8 rounded-full bg-[#131b2e] text-[#ffffff] flex items-center justify-center font-semibold text-xs shadow-sm">
                    {activeProfile.name
                      .split(' ')
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((w) => w[0]?.toUpperCase())
                      .join('') || 'IC'}
                  </span>
                )}
              </button>
              {isDemo && (
                <span className="hidden lg:inline-flex px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-[#eff4ff] text-[#45464d] border border-[#e5eeff]">
                  Demonstração
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Mobile Search Bar */}
        {showMobileSearch && (
          <div className="md:hidden border-t border-[#eff4ff] bg-[#ffffff] px-4 py-2.5">
            <div className="relative flex items-center">
              <span className="material-symbols-outlined absolute left-3 text-[18px] text-[#45464d]" aria-hidden="true">search</span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel}
                autoFocus
                className="w-full h-11 pl-10 pr-10 rounded-xl bg-[#eff4ff] text-[#0b1c30] placeholder:text-[#45464d] text-base focus:outline-none focus:bg-[#ffffff] focus:ring-2 focus:ring-[#006a61]"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  aria-label="Limpar busca"
                  className="absolute right-2 w-9 h-9 rounded-lg flex items-center justify-center text-[#76777d] hover:text-[#0b1c30] cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* IBGE SIDRA Metadata Modal */}
      {showIBGEMetadata && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="ibge-metadata-title"
          className="fixed inset-0 bg-[#213145]/40 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowIBGEMetadata(false);
            }
          }}
        >
          <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto shadow-2xl p-4 sm:p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-[24px] text-[#497cff] shrink-0" aria-hidden="true">account_balance</span>
                <span id="ibge-metadata-title" className="font-semibold text-base sm:text-lg text-[#0b1c30] truncate">
                  Metadados Oficiais - SIDRA/IBGE
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowIBGEMetadata(false)}
                aria-label="Fechar metadados do IBGE"
                className="w-11 h-11 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#45464d] hover:bg-[#eff4ff] cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]" aria-hidden="true">close</span>
              </button>
            </div>

            <div className="flex flex-col gap-2.5 text-sm">
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Fonte Primária:</span>
                <span className="font-medium text-[#0b1c30] sm:text-right break-words">
                  {ibgeData?.source || 'SIDRA / IBGE'}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Tabelas Consultadas:</span>
                <span className="font-mono font-medium text-[#0b1c30] sm:text-right">
                  {ibgeData?.tableCode || '1737 / 7060'} (IPCA)
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Variáveis Pesquisadas:</span>
                <span className="font-mono font-medium text-[#0b1c30] sm:text-right">
                  {ibgeData?.variableCode || '63, 69, 2265, 66'}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Abrangência Geográfica:</span>
                <span className="font-medium text-[#0b1c30] sm:text-right">
                  {ibgeData?.coverage || 'Brasil (Nacional)'}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Período de Referência:</span>
                <span className="font-medium text-[#0b1c30] sm:text-right">
                  {ibgeData?.referencePeriod || 'Aguardando resposta da API SIDRA'}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                <span className="text-[#45464d]">Taxa Acumulada 12 Meses:</span>
                <span className="font-mono font-bold text-[#497cff] text-base">
                  {ibgeData && Number.isFinite(ibgeData.accumulated12MRate)
                    ? formatSignedPercent(ibgeData.accumulated12MRate)
                    : 'Indisponível'}
                </span>
              </div>
              {ibgeData && (
                <div className="flex flex-col sm:flex-row sm:justify-between py-1 border-b border-[#eff4ff] gap-1 sm:gap-4">
                  <span className="text-[#45464d]">Última Referência / Consulta:</span>
                  <span className="font-mono text-xs text-[#0b1c30]">
                    {formatIsoDateBR(ibgeData.cachedFromAt || ibgeData.consultedAt)}
                  </span>
                </div>
              )}
              <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center py-1 gap-1.5 sm:gap-4">
                <span className="text-[#45464d]">Status da Conexão:</span>
                <span
                  className={`font-mono text-xs px-2 py-0.5 rounded font-semibold w-fit ${
                    ibgeData?.sourceMode === 'live'
                      ? 'bg-[#86f2e4]/30 text-[#006a61]'
                      : ibgeData?.sourceMode === 'cached_live'
                      ? 'bg-[#dce9ff] text-[#497cff]'
                      : 'bg-[#ffdad6] text-[#ba1a1a]'
                  }`}
                >
                  {ibgeData?.sourceMode === 'live'
                    ? 'Tempo Real (SIDRA/IBGE)'
                    : ibgeData?.sourceMode === 'cached_live'
                    ? 'Cache Local do Último Retorno Real'
                    : ibgeData
                    ? 'Referência de Contingência Offline'
                    : 'Consultando...'}
                </span>
              </div>
              {ibgeData?.lastErrorMessage && (
                <p className="text-[11px] font-mono text-[#76777d] bg-[#eff4ff] p-2 rounded-lg break-words">
                  Motivo: {ibgeData.lastErrorMessage}
                </p>
              )}
            </div>

            <div className="bg-[#eff4ff] p-3 rounded-xl text-xs text-[#45464d] leading-relaxed">
              <strong>Nota Metodológica:</strong> O IPCA mede a variação de preços para famílias com rendimento de 1 a 40 salários mínimos nas regiões metropolitanas. A comparação com o IPCA-Casa utiliza a metodologia de índice de Laspeyres ponderado.
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowIBGEMetadata(false)}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-5 py-2 bg-[#000000] text-[#ffffff] rounded-lg text-sm font-medium hover:bg-[#213145] transition-colors cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

