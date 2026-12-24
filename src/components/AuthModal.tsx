import React, { useEffect, useRef, useState } from 'react';
import { COMMERCIAL_PLANS, formatBRL } from '../config/billing';
import { POLICY_VERSION, TERMS_VERSION } from '../config/privacy';
import { AuthService } from '../services/auth';
import { savePendingTermsAcceptance } from '../services/consent';
import { BillingPlanId, UserAccount } from '../types';
import { markPerf, measurePerf } from '../utils/performance';
import { GoogleSignInButton } from './GoogleSignInButton';

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: 'login' | 'register' | 'recover' | 'verify-email' | 'terms';
  initialError?: string | null;
  pendingVerificationEmail?: string | null;
  pendingPlanId?: BillingPlanId | null;
  onClose: () => void;
  onSuccess: (user: UserAccount, isNewUser?: boolean) => void;
  onEnterDemo: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialMode = 'login',
  initialError = null,
  pendingVerificationEmail = null,
  pendingPlanId = null,
  onClose,
  onSuccess,
  onEnterDemo,
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'recover' | 'verify-email' | 'terms'>(
    initialMode
  );

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState(pendingVerificationEmail || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [existingEmailPrompt, setExistingEmailPrompt] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(initialError || null);
      setExistingEmailPrompt(false);
      setMessage(null);
      setAcceptedTerms(false);
      if (pendingVerificationEmail) {
        setEmail(pendingVerificationEmail);
      }
    }
  }, [isOpen, initialMode, initialError, pendingVerificationEmail]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading && !googleLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, loading, googleLoading, onClose]);

  if (!isOpen) return null;

  const handleGoogleSignIn = async () => {
    if (submitLockRef.current || loading || googleLoading) return;
    setError(null);
    setMessage(null);

    if (mode === 'register' && !acceptedTerms) {
      setError('Marque a caixa de concordância com os Termos de Uso e Política de Privacidade antes de criar sua conta.');
      return;
    }

    if (mode === 'register' && acceptedTerms) {
      savePendingTermsAcceptance({
        acceptedTerms: true,
        acceptedPrivacy: true,
        termsVersion: TERMS_VERSION,
        policyVersion: POLICY_VERSION,
        acceptanceMethod: 'google_signin',
        capturedAt: new Date().toISOString(),
      });
    }

    submitLockRef.current = true;
    setGoogleLoading(true);
    markPerf('login_start');

    try {
      const { startGoogleOAuthPopup } = await import('../services/googleOAuth');
      const result = await startGoogleOAuthPopup();
      if (!result.success || !result.session) {
        setError(result.error || 'Falha ao entrar com Google.');
      } else {
        markPerf('login_complete');
        measurePerf('login_google', 'login_start', 'login_complete');
        // onSuccess fecha o modal e executa a navegação autenticada sem acionar o redirect de cancelamento do onClose
        onSuccess(result.session.user, Boolean(result.isNewUser));
      }
    } catch {
      setError('Erro inesperado ao autenticar com o Google.');
    } finally {
      submitLockRef.current = false;
      setGoogleLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading || googleLoading) return;
    setError(null);
    setMessage(null);
    submitLockRef.current = true;
    setLoading(true);
    markPerf('login_start');

    try {
      const result = await AuthService.login({ email, password });
      if (result.requiresEmailVerification) {
        if (result.pendingEmail) setEmail(result.pendingEmail);
        setMode('verify-email');
        setError(result.error || 'Confirme seu e-mail antes de acessar o painel.');
        return;
      }
      if (result.success && result.session) {
        markPerf('login_complete');
        measurePerf('login_email_password', 'login_start', 'login_complete');
        setPassword('');
        onSuccess(result.session.user, Boolean(result.isNewUser));
        return;
      }
      setError(result.error || 'Falha ao autenticar.');
    } catch {
      setError('Erro ao processar autenticação. Tente novamente.');
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading || googleLoading) return;
    setError(null);
    setExistingEmailPrompt(false);
    setMessage(null);

    if (!acceptedTerms) {
      setError('Você precisa ler e concordar com os Termos de Uso e a Política de Privacidade para criar sua conta.');
      return;
    }

    if (password !== confirmPassword) {
      setError('A confirmação da senha não coincide com a senha digitada.');
      return;
    }

    savePendingTermsAcceptance({
      acceptedTerms: true,
      acceptedPrivacy: true,
      termsVersion: TERMS_VERSION,
      policyVersion: POLICY_VERSION,
      acceptanceMethod: 'email_register',
      capturedAt: new Date().toISOString(),
    });

    submitLockRef.current = true;
    setLoading(true);
    try {
      const result = await AuthService.register({ email, displayName, password });
      if (!result.success) {
        if (result.errorCode === 'email_already_in_use') {
          setExistingEmailPrompt(true);
          setError(
            'Já existe uma conta cadastrada com este e-mail. Para sua segurança, entre na sua conta existente ou recupere sua senha para vincular a contratação sem duplicar cadastros.'
          );
        } else {
          setError(result.error || 'Falha ao cadastrar conta.');
        }
        return;
      }

      if (result.requiresEmailVerification) {
        setPassword('');
        setConfirmPassword('');
        if (result.pendingEmail) setEmail(result.pendingEmail);
        setMode('verify-email');
        setMessage(
          result.verificationEmailSent
            ? `Conta criada no Firebase! Enviamos um link de verificação para ${result.pendingEmail || email}. Confirme seu e-mail antes de acessar o painel.`
            : 'Conta criada! Clique em "Reenviar E-mail de Verificação" caso a mensagem não tenha chegado.'
        );
        return;
      }

      if (result.session) {
        setPassword('');
        setConfirmPassword('');
        onSuccess(result.session.user, true);
      }
    } catch {
      setError('Erro ao registrar conta. Tente novamente.');
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  const handleCheckVerification = async () => {
    if (submitLockRef.current || loading || googleLoading) return;
    setError(null);
    setMessage(null);
    submitLockRef.current = true;
    setLoading(true);
    try {
      const status = await AuthService.checkEmailVerifiedAndBootstrap();
      if (status.verified && status.user) {
        onSuccess(status.user, Boolean(status.isNewUser));
      } else {
        setError(status.error || 'Verificação ainda pendente.');
      }
    } catch {
      setError('Erro ao verificar confirmação de e-mail.');
    } finally {
      submitLockRef.current = false;
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      const res = await AuthService.resendVerificationEmail();
      if (res.success) {
        setMessage(res.message);
      } else {
        setError(res.message);
      }
    } catch {
      setError('Não foi possível reenviar o e-mail de verificação.');
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchVerificationAccount = async () => {
    await AuthService.logout();
    setError(null);
    setMessage(null);
    setMode('login');
  };

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      const result = await AuthService.recoverPassword(email);
      if (result.success) {
        setMessage(result.message);
      } else {
        setError(result.message);
      }
    } catch {
      setError('Falha ao solicitar redefinição de senha.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading && !googleLoading) onClose();
      }}
      className="fixed inset-0 bg-[#213145]/50 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="bg-[#ffffff] rounded-2xl max-w-md w-full shadow-2xl p-4 sm:p-6 flex flex-col gap-4 sm:gap-5 border border-[#eff4ff] max-h-[92dvh] overflow-y-auto">
        {/* Modal Header */}
        <div className="flex items-start sm:items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#000000] text-[#ffffff] flex items-center justify-center font-bold text-sm shadow-sm shrink-0">
              <span className="material-symbols-outlined text-[18px]">analytics</span>
            </div>
            <div className="min-w-0">
              <h2 id="auth-modal-title" className="text-base font-bold text-[#0b1c30] leading-tight">
                {mode === 'login' && 'Entrar na sua Conta'}
                {mode === 'register' && 'Criar Conta no IPCA-Casa'}
                {mode === 'recover' && 'Recuperar Senha'}
                {mode === 'verify-email' && 'Verificar Endereço de E-mail'}
                {mode === 'terms' && 'Termos & Privacidade'}
              </h2>
              <span className="text-[11px] font-mono text-[#76777d] block truncate">
                {mode === 'login' && 'Firebase Authentication • Dados em nuvem isolados'}
                {mode === 'register' && 'Conta protegida com verificação de e-mail'}
                {mode === 'recover' && 'Redefinição oficial via Firebase Authentication'}
                {mode === 'verify-email' && 'Proteção obrigatória para acesso ao Cloud Firestore'}
                {mode === 'terms' && 'Compromisso com privacidade e LGPD'}
              </span>
            </div>
          </div>
          <button
            onClick={onClose}
            type="button"
            disabled={loading || googleLoading}
            aria-label="Fechar janela de autenticação"
            className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#76777d] hover:bg-[#eff4ff] hover:text-[#0b1c30] transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {pendingPlanId && (mode === 'login' || mode === 'register' || mode === 'verify-email') && (
          <div className="p-3.5 rounded-xl bg-[#86f2e4]/20 border border-[#006a61]/30 text-xs text-[#0b1c30] flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#006a61]">
                Etapa 1 de 2 — Cadastro da Conta
              </span>
              <span className="font-mono text-[10px] text-[#45464d]">
                Próximo: Pagamento Seguro
              </span>
            </div>
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-[16px] text-[#006a61] shrink-0 mt-0.5">
                workspace_premium
              </span>
              <span className="leading-relaxed">
                Plano selecionado:{' '}
                <strong>
                  {COMMERCIAL_PLANS[pendingPlanId].name} ({formatBRL(COMMERCIAL_PLANS[pendingPlanId].monthlyPrice)}/mês
                  {pendingPlanId === 'annual' ? ' • ciclo anual 12 meses' : ' • ciclo mensal'})
                </strong>
                . Sua contratação será registrada e vinculada à sua conta permanente antes da emissão da cobrança.
              </span>
            </div>
          </div>
        )}

        {(mode === 'login' || mode === 'register') && (
          <div className="flex items-center p-1 bg-[#eff4ff] rounded-xl">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
                setExistingEmailPrompt(false);
                setMessage(null);
              }}
              className={`flex-1 min-h-[40px] sm:min-h-0 py-2 sm:py-1.5 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                mode === 'login' ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm' : 'text-[#45464d]'
              }`}
            >
              Já tenho conta (Entrar)
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
                setExistingEmailPrompt(false);
                setMessage(null);
              }}
              className={`flex-1 min-h-[40px] sm:min-h-0 py-2 sm:py-1.5 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                mode === 'register' ? 'bg-[#ffffff] text-[#0b1c30] shadow-sm' : 'text-[#45464d]'
              }`}
            >
              Criar Conta
            </button>
          </div>
        )}

        {error && (
          <div className="p-3 bg-[#ffdad6]/40 border border-[#ba1a1a]/30 rounded-xl text-xs font-mono text-[#ba1a1a] leading-relaxed flex flex-col gap-2.5">
            <span>{error}</span>
            {existingEmailPrompt && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setPassword('');
                    setConfirmPassword('');
                    setError(null);
                    setExistingEmailPrompt(false);
                    setMessage(
                      pendingPlanId
                        ? 'Informe sua senha para entrar e continuar a contratação do plano selecionado.'
                        : 'Informe sua senha para acessar sua conta existente.'
                    );
                  }}
                  className="h-8 px-3 rounded-lg bg-[#0b1c30] text-[#ffffff] hover:bg-[#213145] text-[11px] font-mono font-semibold cursor-pointer"
                >
                  Entrar na conta existente
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('recover');
                    setPassword('');
                    setConfirmPassword('');
                    setError(null);
                    setExistingEmailPrompt(false);
                    setMessage(null);
                  }}
                  className="h-8 px-3 rounded-lg bg-[#ffffff] border border-[#ba1a1a]/40 text-[#0b1c30] hover:bg-[#eff4ff] text-[11px] font-mono font-semibold cursor-pointer"
                >
                  Recuperar minha senha
                </button>
              </div>
            )}
          </div>
        )}

        {message && (
          <div className="p-3 bg-[#86f2e4]/20 border border-[#006a61]/30 rounded-xl text-xs font-mono text-[#006a61] leading-relaxed">
            {message}
          </div>
        )}

        {(mode === 'login' || mode === 'register') && (
          <div className="flex flex-col gap-3">
            <GoogleSignInButton
              onClick={handleGoogleSignIn}
              loading={googleLoading}
              disabled={loading}
              label={mode === 'register' ? 'Cadastrar com Google (Nuvem)' : 'Continuar com Google (Nuvem)'}
              className="w-full"
            />
            <div className="flex items-center gap-3">
              <div className="flex-1 h-px bg-[#eff4ff]" />
              <span className="text-[11px] font-mono text-[#76777d]">
                ou acesse com e-mail e senha (Firebase)
              </span>
              <div className="flex-1 h-px bg-[#eff4ff]" />
            </div>
          </div>
        )}

        {/* Mode: LOGIN */}
        {mode === 'login' && (
          <form onSubmit={handleLogin} className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-mono text-[#45464d]">E-mail:</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="seu.email@exemplo.com"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-mono text-[#45464d]">Senha:</label>
                <button
                  type="button"
                  onClick={() => {
                    setMode('recover');
                    setError(null);
                    setMessage(null);
                  }}
                  className="text-[11px] text-[#497cff] hover:underline cursor-pointer"
                >
                  Esqueceu a senha?
                </button>
              </div>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>

            <button
              type="submit"
              disabled={loading || googleLoading}
              className="mt-2 h-10 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-all cursor-pointer shadow-sm disabled:opacity-50"
            >
              {loading ? 'Autenticando...' : 'Entrar no Sistema'}
            </button>
          </form>
        )}

        {/* Mode: REGISTER */}
        {mode === 'register' && (
          <form onSubmit={handleRegister} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-mono text-[#45464d]">Seu Nome ou da Família:</label>
              <input
                type="text"
                required
                maxLength={120}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Ex: Família Costa ou João Paulo"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-mono text-[#45464d]">E-mail:</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="seu.email@exemplo.com"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-mono text-[#45464d]">Senha:</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mín. 6 dígitos"
                  className="h-11 sm:h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-mono text-[#45464d]">Confirmar Senha:</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repita a senha"
                  className="h-11 sm:h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#f8f9ff] border border-[#eff4ff] cursor-pointer mt-1">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms(e.target.checked)}
                required
                className="mt-0.5 h-4 w-4 accent-[#006a61] cursor-pointer shrink-0"
              />
              <span className="text-[11px] text-[#45464d] leading-relaxed">
                Li e concordo com os{' '}
                <button
                  type="button"
                  onClick={() => setMode('terms')}
                  className="text-[#0b1c30] underline font-semibold cursor-pointer"
                >
                  Termos de Uso e Política de Privacidade
                </button>{' '}
                (versão {TERMS_VERSION}). O consentimento para cookies opcionais é gerenciado separadamente.
              </span>
            </label>

            <p className="text-[11px] text-[#76777d]">
              Ao criar a conta, enviaremos um link de verificação para confirmar sua identidade antes de liberar o painel.
            </p>

            <button
              type="submit"
              disabled={loading || googleLoading || !acceptedTerms}
              className="mt-1 h-10 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-all cursor-pointer shadow-sm disabled:opacity-50"
            >
              {loading ? 'Criando Conta...' : 'Criar Conta e Enviar Verificação'}
            </button>
          </form>
        )}

        {/* Mode: VERIFY EMAIL GATE */}
        {mode === 'verify-email' && (
          <div className="flex flex-col gap-3">
            <div className="p-4 bg-[#eff4ff] rounded-xl border border-[#dce9ff] text-xs text-[#0b1c30] flex flex-col gap-2">
              <div className="flex items-center gap-2 font-bold text-[#006a61]">
                <span className="material-symbols-outlined text-[18px]">mark_email_read</span>
                <span>Confirmação de Identidade Obrigatória</span>
              </div>
              <p className="leading-relaxed text-[#45464d]">
                Para proteger seus dados financeiros no Cloud Firestore, apenas contas com e-mail verificado podem gravar ou consultar informações pessoais. Verifique a caixa de entrada de{' '}
                <strong className="text-[#0b1c30]">{email || 'seu e-mail'}</strong>.
              </p>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={handleCheckVerification}
              className="h-10 rounded-lg bg-[#006a61] text-[#ffffff] hover:bg-[#005049] text-xs font-mono font-semibold transition-all cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Validando no Firebase...' : 'Já confirmei meu e-mail — Entrar'}
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={handleResendVerification}
              className="h-9 rounded-lg bg-[#eff4ff] text-[#0b1c30] hover:bg-[#dce9ff] text-xs font-mono font-medium transition-all cursor-pointer disabled:opacity-50"
            >
              Reenviar E-mail de Verificação
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={handleSwitchVerificationAccount}
              className="text-xs text-[#45464d] hover:text-[#0b1c30] text-center mt-1 cursor-pointer"
            >
              Voltar e entrar com outra conta
            </button>
          </div>
        )}

        {/* Mode: RECOVER PASSWORD */}
        {mode === 'recover' && (
          <form onSubmit={handleRecover} className="flex flex-col gap-3">
            <p className="text-xs text-[#45464d] leading-relaxed">
              Informe seu e-mail cadastrado. O Firebase Authentication enviará um link oficial caso exista uma conta ativa para este endereço.
            </p>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-mono text-[#45464d]">E-mail:</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="seu.email@exemplo.com"
                className="h-10 px-3.5 rounded-lg border border-[#c6c6cd] text-xs text-[#0b1c30] bg-[#ffffff] focus:outline-none focus:border-[#000000]"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="mt-1 h-10 rounded-lg bg-[#000000] text-[#ffffff] hover:bg-[#213145] text-xs font-mono font-semibold transition-all cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Enviando solicitação...' : 'Enviar Link de Redefinição'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
                setMessage(null);
              }}
              className="text-xs text-[#45464d] hover:text-[#0b1c30] text-center mt-1 cursor-pointer"
            >
              Voltar ao Login
            </button>
          </form>
        )}

        {/* Mode: TERMS */}
        {mode === 'terms' && (
          <div className="flex flex-col gap-3 text-xs text-[#45464d] max-h-72 overflow-y-auto pr-1">
            <h3 className="font-bold text-[#0b1c30]">Política de Privacidade e Proteção de Dados</h3>
            <p>
              1. <strong>Privacidade do Orçamento:</strong> O IPCA-Casa foi desenvolvido com o compromisso de isolamento total das informações financeiras. Dados de rendimentos e despesas são armazenados em ambiente privado e não são comercializados ou compartilhados.
            </p>
            <p>
              2. <strong>Dados Oficiais:</strong> Os indicadores do IPCA são coletados diretamente da API pública do SIDRA/IBGE para fins de auditoria e cálculo do poder de compra real.
            </p>
            <p>
              3. <strong>Segurança de Acesso:</strong> Contas por E-mail/Senha e Google utilizam Firebase Authentication com verificação obrigatória de e-mail e isolamento estrito por usuário via Cloud Firestore Security Rules.
            </p>
            <button
              type="button"
              onClick={() => setMode('register')}
              className="mt-2 h-9 rounded-lg bg-[#eff4ff] text-[#0b1c30] text-xs font-semibold hover:bg-[#e5eeff] cursor-pointer"
            >
              Voltar ao Cadastro
            </button>
          </div>
        )}

        <div className="pt-3 border-t border-[#eff4ff] flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[#76777d]">Quer apenas experimentar?</span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onEnterDemo();
            }}
            className="min-h-[36px] text-xs font-semibold text-[#006a61] hover:underline flex items-center gap-1 cursor-pointer"
          >
            <span>Acessar Modo Demonstração</span>
            <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
          </button>
        </div>
      </div>
    </div>
  );
};
