import React, { useEffect, useState } from 'react';
import {
  BasketItem,
  ConsumptionGroup,
  EstudanteQuestionnaireAnswers,
  FamilyProfile,
  ImportedDocumentRecord,
  IncomeRecord,
  NegocioQuestionnaireAnswers,
  PessoalQuestionnaireAnswers,
  PriceRecord,
  ProfileMode,
  QuestionnaireDataPayload,
} from '../types';
import {
  QUESTIONNAIRE_VERSION,
  buildItemEntriesFromSelection,
  createDefaultEstudanteAnswers,
  createDefaultNegocioAnswers,
  createDefaultPessoalAnswers,
} from '../config/questionnaires';
import {
  PrefillBundleResult,
  buildPrefillBundleFromQuestionnaire,
  validateQuestionnaireStep,
} from '../services/questionnairePrefill';
import type { ConfirmedSmartImportBundle } from '../services/smartImport/commitPipeline';
import { StorageService, getDefaultGroupsForMode } from '../services/storage';
import { ModalitySelectorStep } from './onboarding/ModalitySelectorStep';
import { PessoalQuestionnaireForm } from './onboarding/PessoalQuestionnaireForm';
import { NegocioQuestionnaireForm } from './onboarding/NegocioQuestionnaireForm';
import { EstudanteQuestionnaireForm } from './onboarding/EstudanteQuestionnaireForm';
import { SmartDataCollectionHub } from './onboarding/SmartDataCollectionHub';

export interface OnboardingBundle {
  initialIncome: number;
  currentIncome: number;
  items: BasketItem[];
  prefillBundle?: PrefillBundleResult;
  smartImportBundle?: ConfirmedSmartImportBundle;
}

interface OnboardingModalProps {
  isOpen: boolean;
  userId?: string;
  userDisplayName: string;
  targetProfileId?: string;
  initialProfile?: FamilyProfile | null;
  initialMode?: ProfileMode;
  initialStep?: number;
  allowModalitySelection?: boolean;
  isEditingFromSettings?: boolean;
  existingGroups?: ConsumptionGroup[];
  existingItems?: BasketItem[];
  existingIncomeRecords?: IncomeRecord[];
  existingPriceRecords?: PriceRecord[];
  existingImportedDocuments?: ImportedDocumentRecord[];
  isCloudAuthenticated?: boolean;
  initialFlowMode?: 'smart_hub' | 'guided_questionnaire';
  skipLocalPersistence?: boolean;
  onFinish: (profile: FamilyProfile, bundle?: OnboardingBundle) => void | Promise<void>;
  onSaveDraft?: (draftProfile: FamilyProfile) => void | Promise<void>;
  onDeleteImportedDocument?: (docId: string, deleteLinkedRecords: boolean) => Promise<void> | void;
  onSkip: () => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  isOpen,
  userId = 'local',
  userDisplayName,
  targetProfileId,
  initialProfile,
  initialMode,
  initialStep,
  allowModalitySelection = true,
  isEditingFromSettings = false,
  existingGroups = [],
  existingItems = [],
  existingIncomeRecords = [],
  existingPriceRecords = [],
  existingImportedDocuments = [],
  isCloudAuthenticated = false,
  initialFlowMode = 'smart_hub',
  skipLocalPersistence = false,
  onFinish,
  onSaveDraft,
  onDeleteImportedDocument,
  onSkip,
}) => {
  const draftOwnerId = userId || 'local';
  const resolvedInitialMode: ProfileMode =
    initialMode || initialProfile?.profileMode || 'pessoal';

  const [selectingModality, setSelectingModality] = useState<boolean>(
    allowModalitySelection && !initialProfile?.profileMode && !isEditingFromSettings
  );
  const [flowMode, setFlowMode] = useState<'smart_hub' | 'guided_questionnaire'>(initialFlowMode);
  const [mode, setMode] = useState<ProfileMode>(resolvedInitialMode);
  const [step, setStep] = useState<number>(initialStep || initialProfile?.onboardingStep || 1);

  const [profileName, setProfileName] = useState<string>(
    initialProfile?.name || `Orçamento de ${userDisplayName}`
  );
  const [referenceRegion, setReferenceRegion] = useState<string>(
    initialProfile?.referenceRegion || 'Brasil'
  );

  const [pessoalAnswers, setPessoalAnswers] = useState<PessoalQuestionnaireAnswers>(() =>
    createDefaultPessoalAnswers(initialProfile?.membersCount || 3)
  );
  const [negocioAnswers, setNegocioAnswers] = useState<NegocioQuestionnaireAnswers>(() =>
    createDefaultNegocioAnswers(initialProfile?.name || '')
  );
  const [estudanteAnswers, setEstudanteAnswers] = useState<EstudanteQuestionnaireAnswers>(() =>
    createDefaultEstudanteAnswers()
  );

  const [saving, setSaving] = useState(false);
  const [errorList, setErrorList] = useState<string[]>([]);

  // Sincronizar quando modal abre com perfil existente / rascunho salvo
  useEffect(() => {
    if (!isOpen) return;

    const targetMode: ProfileMode =
      initialMode || initialProfile?.profileMode || 'pessoal';
    const resolvedProfileId = targetProfileId || initialProfile?.id || 'profile-clean-slate';
    const localDraft = StorageService.loadQuestionnaireDraftLocal(draftOwnerId, resolvedProfileId);
    const savedQd = initialProfile?.questionnaireData || localDraft;

    setMode(targetMode);
    setFlowMode(initialFlowMode);
    setSelectingModality(
      allowModalitySelection && !initialProfile?.profileMode && !isEditingFromSettings && !savedQd
    );
    setStep(
      Math.max(
        1,
        Math.min(
          5,
          initialStep || initialProfile?.onboardingStep || savedQd?.currentStep || 1
        )
      )
    );
    setProfileName(
      initialProfile?.name ||
        (targetMode === 'negocio'
          ? 'Meu Negócio'
          : targetMode === 'estudante'
            ? 'Perfil Estudante'
            : `Orçamento de ${userDisplayName}`)
    );
    setReferenceRegion(initialProfile?.referenceRegion || 'Brasil');

    if (savedQd?.pessoal) {
      setPessoalAnswers(savedQd.pessoal);
    } else {
      const defP = createDefaultPessoalAnswers(initialProfile?.membersCount || 3);
      defP.itemEntries = buildItemEntriesFromSelection(
        defP.selectedRegularProducts,
        [],
        'pessoal'
      );
      setPessoalAnswers(defP);
    }

    if (savedQd?.negocio) {
      setNegocioAnswers(savedQd.negocio);
    } else {
      setNegocioAnswers(
        createDefaultNegocioAnswers(
          targetMode === 'negocio' ? initialProfile?.name || '' : ''
        )
      );
    }

    if (savedQd?.estudante) {
      setEstudanteAnswers(savedQd.estudante);
    } else {
      const defE = createDefaultEstudanteAnswers();
      defE.itemEntries = buildItemEntriesFromSelection(
        defE.selectedConsumptionCategories,
        [],
        'estudante'
      );
      setEstudanteAnswers(defE);
    }

    setErrorList([]);
  }, [
    isOpen,
    draftOwnerId,
    initialMode,
    initialProfile,
    initialStep,
    allowModalitySelection,
    isEditingFromSettings,
    targetProfileId,
    userDisplayName,
    initialFlowMode,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        onSkip();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, saving, onSkip]);

  if (!isOpen) return null;

  const getCurrentAnswers = () => {
    if (mode === 'negocio') return negocioAnswers;
    if (mode === 'estudante') return estudanteAnswers;
    return pessoalAnswers;
  };

  const handleSelectMode = (nextMode: ProfileMode) => {
    setMode(nextMode);
    setErrorList([]);
    if (!initialProfile?.name || initialProfile.name === `Orçamento de ${userDisplayName}`) {
      if (nextMode === 'negocio') {
        setProfileName(negocioAnswers.businessName || 'Meu Negócio');
      } else if (nextMode === 'estudante') {
        setProfileName(`Perfil Estudante (${userDisplayName.split(' ')[0] || 'Estudos'})`);
      } else {
        setProfileName(`Orçamento de ${userDisplayName}`);
      }
    }
  };

  const handleProceedFromModality = () => {
    setSelectingModality(false);
    setStep(1);
    setErrorList([]);
  };

  const handleNextStep = () => {
    const validation = validateQuestionnaireStep(mode, step, getCurrentAnswers());
    if (!validation.valid) {
      setErrorList(validation.errors);
      return;
    }
    setErrorList([]);

    // Ao entrar na Etapa 4 pela primeira vez, garantir pré-preenchimento dos itens selecionados
    if (step === 3) {
      if (mode === 'pessoal' && pessoalAnswers.itemEntries.length === 0) {
        setPessoalAnswers({
          ...pessoalAnswers,
          itemEntries: buildItemEntriesFromSelection(
            pessoalAnswers.selectedRegularProducts,
            [],
            'pessoal'
          ),
        });
      } else if (mode === 'estudante' && estudanteAnswers.itemEntries.length === 0) {
        setEstudanteAnswers({
          ...estudanteAnswers,
          itemEntries: buildItemEntriesFromSelection(
            estudanteAnswers.selectedConsumptionCategories,
            [],
            'estudante'
          ),
        });
      }
    }

    setStep((s) => Math.min(5, s + 1));
  };

  const handleSaveDraft = async () => {
    if (saving) return;
    setSaving(true);
    setErrorList([]);
    try {
      const nowIso = new Date().toISOString();
      const profileId = targetProfileId || initialProfile?.id || `prof_user_${Date.now()}`;
      const qd: QuestionnaireDataPayload = {
        mode,
        version: QUESTIONNAIRE_VERSION,
        updatedAt: nowIso,
        currentStep: step,
        ...(mode === 'pessoal' ? { pessoal: pessoalAnswers } : {}),
        ...(mode === 'negocio' ? { negocio: negocioAnswers } : {}),
        ...(mode === 'estudante' ? { estudante: estudanteAnswers } : {}),
      };

      const draftProfile: FamilyProfile = {
        ...(initialProfile || {
          id: profileId,
          membersCount: 1,
          currency: 'BRL',
          isDemo: false,
          createdAt: nowIso,
        }),
        id: profileId,
        name:
          (mode === 'negocio' ? negocioAnswers.businessName.trim() : profileName.trim()) ||
          initialProfile?.name ||
          `Perfil ${mode}`,
        profileMode: mode,
        referenceRegion,
        onboardingStatus:
          initialProfile?.onboardingStatus === 'completed' ? 'completed' : 'in_progress',
        onboardingStep: step,
        questionnaireVersion: QUESTIONNAIRE_VERSION,
        questionnaireData: qd,
        updatedAt: nowIso,
      };

      StorageService.saveQuestionnaireDraftLocal(draftOwnerId, profileId, qd);
      if (onSaveDraft) {
        await onSaveDraft(draftProfile);
      } else {
        onSkip();
      }
    } catch (err) {
      setErrorList([
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível salvar o rascunho agora.',
      ]);
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async () => {
    if (saving) return;
    const validation = validateQuestionnaireStep(mode, 5, getCurrentAnswers());
    if (!validation.valid) {
      setErrorList(validation.errors);
      return;
    }

    setSaving(true);
    setErrorList([]);
    try {
      const nowIso = new Date().toISOString();
      const profileId = targetProfileId || initialProfile?.id || `prof_user_${Date.now()}`;
      const baseProfile: FamilyProfile = {
        ...(initialProfile || {
          id: profileId,
          membersCount: mode === 'pessoal' ? pessoalAnswers.membersCount : 1,
          currency: 'BRL',
          isDemo: false,
          createdAt: nowIso,
        }),
        id: profileId,
        name:
          (mode === 'negocio' ? negocioAnswers.businessName.trim() : profileName.trim()) ||
          initialProfile?.name ||
          `Orçamento de ${userDisplayName}`,
        profileMode: mode,
        referenceRegion,
        currency: initialProfile?.currency || 'BRL',
        priceAlertThresholdPercent: initialProfile?.priceAlertThresholdPercent ?? 10,
        isDemo: false,
        updatedAt: nowIso,
      };

      const bundle = buildPrefillBundleFromQuestionnaire({
        mode,
        baseProfile,
        answers: getCurrentAnswers(),
        existingGroups,
        existingItems,
        existingIncomeRecords,
        existingPriceRecords,
        defaultGroupsForMode: getDefaultGroupsForMode(mode),
        isUpdateFromSettings: isEditingFromSettings,
      });

      StorageService.clearQuestionnaireDraftLocal(draftOwnerId, profileId);

      if (!skipLocalPersistence) {
        StorageService.saveProfile(bundle.profile);
        StorageService.setActiveProfileId(bundle.profile.id);
        for (const grp of bundle.consumptionGroups) {
          if (grp.isCustom) {
            StorageService.saveGroup(grp);
          }
        }
        const profileIncomes = bundle.incomeRecords.filter(
          (rec) => rec.profileId === bundle.profile.id
        );
        StorageService.replaceIncomeRecordsForProfile(bundle.profile.id, profileIncomes);
        if (bundle.useDemoBasket) {
          StorageService.loadDemoBasket(mode);
        } else {
          if (bundle.items.length > 0) {
            StorageService.importItems(bundle.items, bundle.profile.id);
          }
          if (bundle.priceRecords.length > 0) {
            StorageService.mergePriceRecordsLocal(bundle.priceRecords);
          }
        }
      }

      const currIncome = bundle.incomeRecords[bundle.incomeRecords.length - 1]?.nominalIncome || 0;
      const initIncome = bundle.incomeRecords[0]?.nominalIncome || currIncome;

      await onFinish(bundle.profile, {
        initialIncome: initIncome,
        currentIncome: currIncome,
        items: bundle.items,
        prefillBundle: bundle,
      });
    } catch (err) {
      setErrorList([
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível concluir o questionário inicial. Tente novamente.',
      ]);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSmartImport = async (smartBundle: ConfirmedSmartImportBundle) => {
    if (saving) return;
    setSaving(true);
    setErrorList([]);
    try {
      const profileId = smartBundle.profile.id;
      StorageService.clearQuestionnaireDraftLocal(draftOwnerId, profileId);

      if (!skipLocalPersistence) {
        StorageService.saveProfile(smartBundle.profile);
        StorageService.setActiveProfileId(profileId);
        for (const grp of smartBundle.consumptionGroups) {
          if (grp.isCustom) {
            StorageService.saveGroup(grp);
          }
        }
        if (smartBundle.itemsToSave.length > 0) {
          StorageService.upsertItemsLocal(smartBundle.itemsToSave, profileId);
        }
        if (smartBundle.priceRecordsToSave.length > 0) {
          StorageService.mergePriceRecordsLocal(smartBundle.priceRecordsToSave);
        }
        if (smartBundle.incomeRecordsToSave.length > 0) {
          for (const inc of smartBundle.incomeRecordsToSave) {
            StorageService.addIncomeRecord(inc);
          }
        }
        for (const docRec of smartBundle.importedDocuments) {
          StorageService.saveImportedDocument(docRec);
        }
      }

      const sortedIncomes = [...smartBundle.incomeRecordsToSave].sort((a, b) =>
        a.referenceDate.localeCompare(b.referenceDate)
      );
      const initIncome = sortedIncomes[0]?.nominalIncome || 0;
      const currIncome = sortedIncomes[sortedIncomes.length - 1]?.nominalIncome || initIncome;

      await onFinish(smartBundle.profile, {
        initialIncome: initIncome,
        currentIncome: currIncome,
        items: smartBundle.itemsToSave,
        smartImportBundle: smartBundle,
      });
    } catch (err) {
      setErrorList([
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível salvar os dados importados. Tente novamente.',
      ]);
    } finally {
      setSaving(false);
    }
  };

  const modalityTitle =
    mode === 'negocio'
      ? 'Negócio / Pequena Empresa'
      : mode === 'estudante'
        ? 'Estudante'
        : 'Pessoal / Familiar';

  const resolvedBaseProfileForSmartHub: FamilyProfile = {
    ...(initialProfile || {
      id: targetProfileId || `prof_user_${Date.now()}`,
      name: profileName || `Orçamento de ${userDisplayName}`,
      membersCount: mode === 'pessoal' ? pessoalAnswers.membersCount : 1,
      referenceRegion,
      currency: 'BRL',
      priceAlertThresholdPercent: 10,
      isDemo: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    id: targetProfileId || initialProfile?.id || `prof_user_${Date.now()}`,
    profileMode: mode,
    isDemo: false,
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vamos organizar suas informações financeiras?"
      className="fixed inset-0 bg-[#213145]/60 backdrop-blur-sm z-50 flex items-center justify-center p-2.5 sm:p-4"
    >
      <div
        className={`bg-[#ffffff] rounded-2xl w-full max-h-[92dvh] shadow-2xl flex flex-col border border-[#eff4ff] overflow-hidden ${
          !selectingModality && flowMode === 'smart_hub' ? 'max-w-5xl' : 'max-w-3xl'
        }`}
      >
        {/* Top Header */}
        <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3 border-b border-[#eff4ff] flex flex-col gap-2.5 bg-[#ffffff]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono text-[#76777d]">
              {selectingModality ? (
                <span>Seleção de Modalidade</span>
              ) : flowMode === 'smart_hub' ? (
                <span>{modalityTitle} · Central Inteligente de Dados Reais</span>
              ) : (
                <span>
                  {modalityTitle} · Questionário Manual ({step} de 5)
                </span>
              )}
              {isEditingFromSettings && (
                <span className="text-[#006a61] font-semibold">· Atualizando dados</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {!selectingModality && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorList([]);
                    setFlowMode((prev) =>
                      prev === 'smart_hub' ? 'guided_questionnaire' : 'smart_hub'
                    );
                  }}
                  className="min-h-[32px] text-xs font-semibold text-[#006a61] hover:underline cursor-pointer"
                >
                  {flowMode === 'smart_hub'
                    ? 'Questionário manual passo a passo'
                    : 'Voltar à Central de Importação Real'}
                </button>
              )}
              {!selectingModality && allowModalitySelection && !isEditingFromSettings && (
                <button
                  type="button"
                  onClick={() => setSelectingModality(true)}
                  className="min-h-[32px] text-xs font-semibold text-[#497cff] hover:underline cursor-pointer"
                >
                  Trocar modalidade
                </button>
              )}
              {!selectingModality && flowMode === 'guided_questionnaire' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveDraft}
                  className="min-h-[32px] text-xs font-semibold text-[#0b1c30] hover:underline cursor-pointer disabled:opacity-50"
                >
                  Salvar e continuar depois
                </button>
              )}
              <button
                type="button"
                onClick={onSkip}
                className="min-h-[32px] text-xs text-[#76777d] hover:text-[#0b1c30] underline cursor-pointer"
              >
                {isEditingFromSettings ? 'Fechar' : 'Pular por agora'}
              </button>
            </div>
          </div>

          {!selectingModality && flowMode === 'guided_questionnaire' && (
            <div className="w-full bg-[#eff4ff] h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-[#006a61] h-full transition-all duration-300"
                style={{ width: `${(step / 5) * 100}%` }}
              />
            </div>
          )}

          {errorList.length > 0 && (
            <div className="p-2.5 rounded-lg bg-[#ffdad6]/60 border border-[#ba1a1a]/30 text-xs text-[#ba1a1a] flex flex-col gap-0.5">
              {errorList.map((err) => (
                <span key={err}>• {err}</span>
              ))}
            </div>
          )}
        </div>

        {/* Scrollable Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0">
          {selectingModality ? (
            <ModalitySelectorStep
              selectedMode={mode}
              onSelectMode={handleSelectMode}
            />
          ) : flowMode === 'smart_hub' ? (
            <SmartDataCollectionHub
              mode={mode}
              baseProfile={resolvedBaseProfileForSmartHub}
              profileName={profileName}
              referenceRegion={referenceRegion}
              onProfileNameChange={setProfileName}
              onReferenceRegionChange={setReferenceRegion}
              existingGroups={existingGroups}
              existingItems={existingItems}
              existingPriceRecords={existingPriceRecords}
              existingIncomeRecords={existingIncomeRecords}
              existingImportedDocuments={existingImportedDocuments}
              isCloudAuthenticated={isCloudAuthenticated}
              onDeleteImportedDocument={onDeleteImportedDocument}
              onConfirmSave={handleConfirmSmartImport}
              saving={saving}
            />
          ) : mode === 'pessoal' ? (
            <PessoalQuestionnaireForm
              step={step}
              answers={pessoalAnswers}
              onChange={setPessoalAnswers}
              profileName={profileName}
              onProfileNameChange={setProfileName}
              referenceRegion={referenceRegion}
              onReferenceRegionChange={setReferenceRegion}
            />
          ) : mode === 'negocio' ? (
            <NegocioQuestionnaireForm
              step={step}
              answers={negocioAnswers}
              onChange={setNegocioAnswers}
              referenceRegion={referenceRegion}
              onReferenceRegionChange={setReferenceRegion}
            />
          ) : (
            <EstudanteQuestionnaireForm
              step={step}
              answers={estudanteAnswers}
              onChange={setEstudanteAnswers}
              profileName={profileName}
              onProfileNameChange={setProfileName}
            />
          )}
        </div>

        {/* Footer Actions (exibido na seleção de modalidade e no questionário manual) */}
        {(selectingModality || flowMode === 'guided_questionnaire') && (
          <div className="px-4 sm:px-6 py-3.5 sm:py-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[#eff4ff] bg-[#f8f9ff] flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            {selectingModality ? (
              <>
                <button
                  type="button"
                  onClick={onSkip}
                  className="min-h-[40px] text-xs text-[#76777d] hover:text-[#0b1c30] cursor-pointer"
                >
                  Pular por agora
                </button>
                <button
                  type="button"
                  onClick={handleProceedFromModality}
                  className="min-h-[44px] sm:h-10 px-5 rounded-lg bg-[#0b1c30] text-[#ffffff] text-xs font-mono font-semibold hover:bg-[#213145] transition-all cursor-pointer flex items-center gap-1.5"
                >
                  <span>Organizar Meus Dados Reais</span>
                  <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                </button>
              </>
            ) : (
              <>
                {step > 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorList([]);
                      setStep((s) => Math.max(1, s - 1));
                    }}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] transition-colors cursor-pointer"
                  >
                    Voltar
                  </button>
                ) : allowModalitySelection && !isEditingFromSettings ? (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorList([]);
                      setSelectingModality(true);
                    }}
                    className="min-h-[44px] sm:h-9 px-4 rounded-lg bg-[#ffffff] border border-[#c6c6cd] text-[#0b1c30] text-xs font-semibold hover:bg-[#eff4ff] transition-colors cursor-pointer"
                  >
                    Mudar Modalidade
                  </button>
                ) : (
                  <span />
                )}

                {step < 5 ? (
                  <button
                    type="button"
                    onClick={handleNextStep}
                    className="min-h-[44px] sm:h-10 px-5 rounded-lg bg-[#0b1c30] text-[#ffffff] text-xs font-mono font-semibold hover:bg-[#213145] transition-all cursor-pointer shadow-sm flex items-center gap-1.5"
                  >
                    <span>Avançar</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleComplete}
                    className="min-h-[44px] sm:h-10 px-5 sm:px-6 rounded-lg bg-[#006a61] text-[#ffffff] text-xs font-mono font-semibold hover:bg-[#004e47] transition-all cursor-pointer shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <span>
                      {saving
                        ? 'Salvando...'
                        : isEditingFromSettings
                          ? 'Salvar Atualizações'
                          : 'Concluir e Ver Análise'}
                    </span>
                    <span className="material-symbols-outlined text-[16px]">
                      {saving ? 'sync' : 'check'}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
