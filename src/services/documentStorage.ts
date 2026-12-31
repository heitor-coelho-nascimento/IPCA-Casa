/**
 * IPCA-Casa: Armazenamento Privado de Documentos Financeiros Importados (Firebase Storage)
 * Isolamento estrito por usuário em: users/{userId}/importedDocuments/{docId}/{safeFileName}
 * Permite consulta autenticada posterior pelo titular e exclusão definitiva sob demanda.
 */
import { deleteObject, getBlob, getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { auth, storage } from '../lib/firebase';
import { sanitizeFirestoreId } from '../lib/firebaseConfig';
import { assertCanWriteData } from './demoPermissions';

export const MAX_PRIVATE_DOCUMENT_BYTES = 8 * 1024 * 1024; // 8 MB

function sanitizeStorageFileName(raw: string): string {
  const cleaned = String(raw || 'documento')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || 'documento';
}

export function buildPrivateDocumentStoragePath(
  userId: string,
  docId: string,
  fileName: string
): string {
  const uid = sanitizeFirestoreId(userId, 'usr');
  const cleanDocId = sanitizeFirestoreId(docId, 'doc');
  const safeFile = sanitizeStorageFileName(fileName);
  return `users/${uid}/importedDocuments/${cleanDocId}/${safeFile}`;
}

export function isValidUserStoragePath(userId: string, storagePath: string): boolean {
  const uid = sanitizeFirestoreId(userId, 'usr');
  return (
    typeof storagePath === 'string' &&
    storagePath.startsWith(`users/${uid}/importedDocuments/`) &&
    !storagePath.includes('..')
  );
}

/**
 * Envia o documento original para a pasta privada do usuário no Firebase Storage.
 * Retorna o `storagePath` gravado ou `null` se o Storage não estiver disponível (nunca bloqueia a extração).
 */
export async function uploadPrivateImportDocument(params: {
  userId: string;
  docId: string;
  file: File;
}): Promise<{ storagePath: string | null; warning?: string }> {
  assertCanWriteData('Armazenar documento original privado');

  if (!storage || !auth?.currentUser || auth.currentUser.uid !== params.userId) {
    return {
      storagePath: null,
      warning: 'Armazenamento privado na nuvem indisponível nesta sessão; apenas os metadados estruturados serão salvos.',
    };
  }

  if (params.file.size <= 0 || params.file.size > MAX_PRIVATE_DOCUMENT_BYTES) {
    return {
      storagePath: null,
      warning: 'Arquivo fora do limite de 8 MB para arquivamento original.',
    };
  }

  const storagePath = buildPrivateDocumentStoragePath(
    params.userId,
    params.docId,
    params.file.name
  );

  try {
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, params.file, {
      contentType: params.file.type || 'application/octet-stream',
      customMetadata: {
        ownerUid: params.userId,
        docId: sanitizeFirestoreId(params.docId, 'doc'),
        uploadedAt: new Date().toISOString(),
      },
    });
    return { storagePath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[IPCA-Casa Storage] Falha ao arquivar documento privado:', msg);
    return {
      storagePath: null,
      warning: 'Não foi possível arquivar a cópia original na nuvem; os dados financeiros extraídos continuam íntegros.',
    };
  }
}

/**
 * Gera URL temporária autenticada para consulta do documento original pelo próprio titular.
 */
export async function getPrivateImportDocumentUrl(
  userId: string,
  storagePath: string
): Promise<string> {
  if (!storage || !auth?.currentUser || auth.currentUser.uid !== userId) {
    throw new Error('Autenticação do titular obrigatória para consultar o documento original.');
  }
  if (!isValidUserStoragePath(userId, storagePath)) {
    throw new Error('Caminho de documento inválido para este usuário.');
  }
  const storageRef = ref(storage, storagePath);
  return getDownloadURL(storageRef);
}

/**
 * Baixa o arquivo original privado do Firebase Storage como um objeto `File` pronto para reprocessamento.
 */
export async function downloadPrivateImportDocumentFile(params: {
  userId: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
}): Promise<File> {
  if (!storage || !auth?.currentUser || auth.currentUser.uid !== params.userId) {
    throw new Error('Autenticação do titular obrigatória para reprocessar o documento original.');
  }
  if (!isValidUserStoragePath(params.userId, params.storagePath)) {
    throw new Error('Caminho de documento inválido para este usuário.');
  }
  const storageRef = ref(storage, params.storagePath);
  const blob = await getBlob(storageRef);
  return new File([blob], params.fileName || 'documento', {
    type: params.mimeType || blob.type || 'application/octet-stream',
  });
}

/**
 * Exclui definitivamente o documento original da pasta privada do usuário no Firebase Storage.
 */
export async function deletePrivateImportDocument(
  userId: string,
  storagePath?: string
): Promise<void> {
  assertCanWriteData('Excluir documento original privado');
  if (!storagePath || !storage || !auth?.currentUser || auth.currentUser.uid !== userId) {
    return;
  }
  if (!isValidUserStoragePath(userId, storagePath)) {
    return;
  }
  try {
    const storageRef = ref(storage, storagePath);
    await deleteObject(storageRef);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    // Se já não existir no bucket, considera excluído com sucesso
    if (code === 'storage/object-not-found') return;
    console.warn('[IPCA-Casa Storage] Aviso ao excluir documento no Storage:', code || err);
  }
}
