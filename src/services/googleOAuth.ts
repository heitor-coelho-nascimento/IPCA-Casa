import { AuthSession } from '../types';
import {
  isFirebaseConfigured,
  mapFirebaseAuthError,
  signInWithGooglePopup,
} from '../lib/firebaseAuthOnly';

export interface GoogleLoginResult {
  success: boolean;
  session?: AuthSession;
  isNewUser?: boolean;
  error?: string;
}

export async function startGoogleOAuthPopup(): Promise<GoogleLoginResult> {
  if (!isFirebaseConfigured()) {
    return {
      success: false,
      error: 'Autenticação Google via Firebase não está configurada neste ambiente.',
    };
  }

  try {
    const firebaseUser = await signInWithGooglePopup();
    if (!firebaseUser.email || firebaseUser.emailVerified === false) {
      return {
        success: false,
        error: 'Sua conta Google precisa possuir um e-mail verificado.',
      };
    }

    const nowIso = new Date().toISOString();
    const fallbackEmail = firebaseUser.email.trim().toLowerCase();
    const fallbackUser = {
      id: firebaseUser.uid,
      email: fallbackEmail,
      displayName: firebaseUser.displayName?.trim() || fallbackEmail.split('@')[0] || 'Usuário',
      avatarUrl:
        typeof firebaseUser.photoURL === 'string' && firebaseUser.photoURL.trim().startsWith('https://')
          ? firebaseUser.photoURL.trim()
          : undefined,
      authProvider: 'google' as const,
      emailVerified: true,
      createdAt: nowIso,
      lastLoginAt: nowIso,
      profileId: `prof_${firebaseUser.uid}`,
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const { user, isNewUser } = await Promise.race([
        import('./firestore').then(({ FirestoreService }) =>
          FirestoreService.ensureUserBootstrapped(firebaseUser)
        ),
        new Promise<{ user: typeof fallbackUser; isNewUser: boolean }>((resolve) => {
          timer = setTimeout(() => resolve({ user: fallbackUser, isNewUser: false }), 8000);
        }),
      ]);
      return {
        success: true,
        session: { user },
        isNewUser,
      };
    } catch {
      return {
        success: true,
        session: { user: fallbackUser },
        isNewUser: false,
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  } catch (err) {
    return {
      success: false,
      error: mapFirebaseAuthError(err),
    };
  }
}
