import React, { createContext, useContext, useEffect } from 'react';

export const DEMO_BANNER_MESSAGE =
  'Você está utilizando a versão demonstrativa do IPCA-CASA. Os dados são ilustrativos e não podem ser alterados. Assine para desbloquear todos os recursos.';

export const DEMO_LOCKED_TOOLTIP =
  'Modo demonstração (somente leitura). Os dados são ilustrativos e não podem ser alterados. Assine para desbloquear todos os recursos.';

export class DemoWriteBlockedError extends Error {
  public readonly code = 'DEMO_READ_ONLY' as const;
  public readonly actionLabel: string;

  constructor(actionLabel = 'Operação de escrita') {
    super(
      `[IPCA-Casa DEMO] Ação bloqueada em modo somente leitura: ${actionLabel}.`
    );
    this.name = 'DemoWriteBlockedError';
    this.actionLabel = actionLabel;
  }
}

let runtimeDemoLock = false;

export function setRuntimeDemoLock(locked: boolean): void {
  runtimeDemoLock = Boolean(locked);
}

export function isDemoPathname(pathname?: string): boolean {
  const raw =
    typeof pathname === 'string'
      ? pathname
      : typeof window !== 'undefined' && window.location
      ? window.location.pathname
      : '';
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase().replace(/\/+$/, '') || '/';
  return normalized === '/demo' || normalized.startsWith('/demo/');
}

export function isDemoMode(): boolean {
  return runtimeDemoLock || isDemoPathname();
}

export function canEditData(): boolean {
  return !isDemoMode();
}

export function canWriteData(): boolean {
  return !isDemoMode();
}

export function assertCanWriteData(actionLabel = 'Alterar dados'): void {
  if (!canWriteData()) {
    throw new DemoWriteBlockedError(actionLabel);
  }
}

export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): Readonly<T> {
  if (value && typeof value === 'object' && !seen.has(value as object)) {
    seen.add(value as object);
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key], seen);
    }
  }
  return value as Readonly<T>;
}

export interface DemoPermissionContextValue {
  isDemo: boolean;
  canEdit: boolean;
  canWrite: boolean;
  guardDemoAction: (actionLabel?: string) => boolean;
}

const DemoPermissionContext = createContext<DemoPermissionContextValue | null>(null);

export interface DemoPermissionProviderProps {
  isDemo: boolean;
  onBlockedAction?: (actionLabel: string) => void;
  children: React.ReactNode;
}

export const DemoPermissionProvider: React.FC<DemoPermissionProviderProps> = ({
  isDemo,
  onBlockedAction,
  children,
}) => {
  // Sincroniza imediatamente durante a renderização para impedir qualquer janela de escrita antes do useEffect
  setRuntimeDemoLock(isDemo);

  useEffect(() => {
    setRuntimeDemoLock(isDemo);
    return () => {
      setRuntimeDemoLock(false);
    };
  }, [isDemo]);

  const effectiveDemo = Boolean(isDemo) || isDemoPathname();

  const value: DemoPermissionContextValue = {
    isDemo: effectiveDemo,
    canEdit: !effectiveDemo,
    canWrite: !effectiveDemo,
    guardDemoAction: (actionLabel = 'Editar dados') => {
      if (!effectiveDemo) return false;
      onBlockedAction?.(actionLabel);
      return true;
    },
  };

  return React.createElement(DemoPermissionContext.Provider, { value }, children);
};

export function useDemoPermissions(): DemoPermissionContextValue {
  const ctx = useContext(DemoPermissionContext);
  if (ctx) return ctx;
  const effectiveDemo = isDemoMode();
  return {
    isDemo: effectiveDemo,
    canEdit: !effectiveDemo,
    canWrite: !effectiveDemo,
    guardDemoAction: () => effectiveDemo,
  };
}
