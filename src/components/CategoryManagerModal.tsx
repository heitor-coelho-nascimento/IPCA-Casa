import React, { useEffect, useState } from 'react';
import { ConsumptionGroup, ProfileMode } from '../types';
import { StorageService, getDefaultGroupsForMode } from '../services/storage';
import { getProfileModeCopy } from '../utils/profileMode';
import { canWriteData } from '../services/demoPermissions';

interface CategoryManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCategoriesUpdated: () => void;
  groups?: ConsumptionGroup[];
  profileMode?: ProfileMode;
  onSaveGroup?: (group: ConsumptionGroup) => void | Promise<void>;
  onDeleteGroup?: (
    groupId: string
  ) => { success: boolean; message: string } | Promise<{ success: boolean; message: string }>;
  onRestoreDefaults?: () => void | Promise<void>;
}

export const CategoryManagerModal: React.FC<CategoryManagerModalProps> = ({
  isOpen,
  onClose,
  onCategoriesUpdated,
  groups: propGroups,
  profileMode = 'pessoal',
  onSaveGroup,
  onDeleteGroup,
  onRestoreDefaults,
}) => {
  const modeCopy = getProfileModeCopy(profileMode);
  const [groups, setGroups] = useState<ConsumptionGroup[]>(
    () => propGroups ?? StorageService.getGroups(modeCopy.mode)
  );
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#006a61');
  const [icon, setIcon] = useState('category');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (propGroups) {
      setGroups(propGroups);
    } else if (isOpen) {
      setGroups(StorageService.getGroups(modeCopy.mode));
    }
  }, [propGroups, isOpen, modeCopy.mode]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, saving, onClose]);

  if (!isOpen || !canWriteData()) return null;

  const handleStartEdit = (group: ConsumptionGroup) => {
    setEditingGroupId(group.id);
    setName(group.name);
    setDescription(group.description || '');
    setColor(group.color || '#006a61');
    setIcon(group.icon || 'category');
  };

  const handleCancelEdit = () => {
    setEditingGroupId(null);
    setName('');
    setDescription('');
    setColor('#006a61');
    setIcon('category');
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWriteData() || !name.trim() || saving) return;

    setSaving(true);
    try {
      let targetGroup: ConsumptionGroup | null = null;
      if (editingGroupId) {
        const existing = groups.find((g) => g.id === editingGroupId);
        if (existing) {
          targetGroup = {
            ...existing,
            profileMode: existing.profileMode || modeCopy.mode,
            name: name.trim(),
            description: description.trim(),
            color,
            icon,
          };
        }
      } else {
        targetGroup = {
          id: `grp-custom-${modeCopy.mode}-${Date.now()}`,
          name: name.trim(),
          description: description.trim(),
          color,
          icon,
          profileMode: modeCopy.mode,
          isCustom: true,
          active: true,
        };
      }

      if (targetGroup) {
        if (onSaveGroup) {
          await onSaveGroup(targetGroup);
          if (!propGroups) {
            setGroups(StorageService.getGroups(modeCopy.mode));
          }
        } else {
          StorageService.saveGroup(targetGroup);
          setGroups(StorageService.getGroups(modeCopy.mode));
        }
        setFeedback(
          editingGroupId
            ? `Categoria "${targetGroup.name}" atualizada com sucesso!`
            : `Nova categoria "${targetGroup.name}" criada no ${modeCopy.badgeLabel}!`
        );
      }

      handleCancelEdit();
      onCategoriesUpdated();
    } catch {
      setFeedback('Não foi possível salvar a categoria. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (!canWriteData()) return;
    try {
      if (onDeleteGroup) {
        const res = await onDeleteGroup(groupId);
        setFeedback(res.message);
      } else {
        const res = StorageService.deleteGroup(groupId);
        setGroups(StorageService.getGroups(modeCopy.mode));
        setFeedback(res.message);
      }
      onCategoriesUpdated();
    } catch {
      setFeedback('Não foi possível excluir a categoria.');
    }
  };

  const handleRestoreDefaultsClick = async () => {
    if (!canWriteData()) return;
    setSaving(true);
    try {
      if (onRestoreDefaults) {
        await onRestoreDefaults();
      } else {
        const defaults = getDefaultGroupsForMode(modeCopy.mode);
        for (const def of defaults) {
          StorageService.saveGroup({ ...def, profileMode: modeCopy.mode });
        }
        setGroups(StorageService.getGroups(modeCopy.mode));
      }
      setFeedback(`Categorias padrão do ${modeCopy.badgeLabel} restauradas!`);
      onCategoriesUpdated();
    } catch {
      setFeedback('Não foi possível restaurar as categorias padrão.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="category-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-xs"
    >
      <div className="bg-[#ffffff] rounded-2xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl border border-[#eff4ff] flex flex-col gap-5 sm:gap-6 max-h-[90dvh] overflow-y-auto">
        <div className="flex items-start sm:items-center justify-between gap-2 pb-3 border-b border-[#eff4ff]">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <span className="material-symbols-outlined text-[24px] text-[#006a61] shrink-0">category</span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 id="category-modal-title" className="text-base font-bold text-[#0b1c30]">
                  Gerenciador de Grupos e Categorias
                </h3>
                <span className="px-2 py-0.5 rounded bg-[#eff4ff] text-[10px] font-mono font-semibold text-[#006a61]">
                  {modeCopy.badgeLabel}
                </span>
              </div>
              <p className="text-xs text-[#76777d]">Crie, renomeie ou personalize categorias exclusivas desta modalidade</p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Fechar gerenciador de categorias"
            className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#76777d] hover:bg-[#eff4ff] cursor-pointer shrink-0 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        {feedback && (
          <div className="p-3 bg-[#86f2e4]/20 border border-[#006a61]/30 rounded-xl text-xs font-mono text-[#005049] flex items-center justify-between">
            <span>{feedback}</span>
            <button onClick={() => setFeedback(null)} className="text-[#005049] hover:text-black">
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
        )}

        {/* Form: Add or Edit */}
        <form onSubmit={handleSaveGroup} className="bg-[#eff4ff] rounded-xl p-4 flex flex-col gap-3 border border-[#e5eeff]">
          <span className="font-mono text-xs text-[#45464d] uppercase font-semibold">
            {editingGroupId ? 'Editar Categoria' : 'Adicionar Nova Categoria Personalizada'}
          </span>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-[#45464d] font-medium">Nome da Categoria *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Cuidados com Pets, Streaming & Lazer..."
                className="h-9 px-3 bg-[#ffffff] rounded-lg border border-[#c6c6cd] text-xs focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-[#45464d] font-medium">Cor de Identificação</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="w-9 h-9 rounded-lg border border-[#c6c6cd] cursor-pointer p-0.5 bg-white"
                />
                <input
                  type="text"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-9 px-3 flex-1 bg-[#ffffff] rounded-lg border border-[#c6c6cd] text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-[#45464d] font-medium">Descrição</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Breve descrição dos tipos de produtos e despesas inclusos..."
              className="h-9 px-3 bg-[#ffffff] rounded-lg border border-[#c6c6cd] text-xs focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            {editingGroupId && (
              <button
                type="button"
                onClick={handleCancelEdit}
                className="h-8 px-3 rounded-lg text-xs font-mono text-[#76777d] hover:bg-[#ffffff] cursor-pointer"
              >
                Cancelar
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="h-8 px-4 rounded-lg bg-[#000000] hover:bg-[#213145] text-white text-xs font-mono font-semibold transition-all cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Salvando...' : editingGroupId ? 'Salvar Alteração' : 'Criar Categoria'}
            </button>
          </div>
        </form>

        {/* Existing Categories List */}
        <div className="flex flex-col gap-2">
          <span className="font-mono text-xs text-[#45464d] uppercase font-semibold">
            Categorias Cadastradas ({groups.length})
          </span>
          <div className="divide-y divide-[#eff4ff] border border-[#eff4ff] rounded-xl overflow-hidden max-h-64 overflow-y-auto">
            {groups.map((grp) => (
              <div key={grp.id} className="p-3 flex items-center justify-between gap-2 hover:bg-[#eff4ff]/40 transition-colors">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="w-4 h-4 rounded-full shrink-0" style={{ backgroundColor: grp.color || '#565e74' }} />
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="text-xs font-semibold text-[#0b1c30] break-words">
                      {grp.name} {grp.isCustom && <span className="font-mono text-[10px] text-[#006a61] bg-[#86f2e4]/30 px-1.5 py-0.2 rounded font-normal">Personalizada</span>}
                    </span>
                    <span className="text-[11px] text-[#76777d] truncate">{grp.description}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleStartEdit(grp)}
                    aria-label={`Editar categoria ${grp.name}`}
                    className="w-9 h-9 sm:w-7 sm:h-7 rounded flex items-center justify-center text-[#76777d] hover:bg-[#eff4ff] hover:text-[#0b1c30] cursor-pointer"
                    title="Editar nome ou descrição"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit</span>
                  </button>
                  {grp.isCustom && (
                    <button
                      type="button"
                      onClick={() => handleDeleteGroup(grp.id)}
                      aria-label={`Excluir categoria ${grp.name}`}
                      className="w-9 h-9 sm:w-7 sm:h-7 rounded flex items-center justify-center text-[#ba1a1a] hover:bg-[#ffdad6] cursor-pointer"
                      title="Excluir categoria"
                    >
                      <span className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[#eff4ff]">
          <button
            type="button"
            disabled={saving}
            onClick={handleRestoreDefaultsClick}
            className="min-h-[42px] sm:h-9 px-3 rounded-lg bg-[#eff4ff] hover:bg-[#dce9ff] text-[#45464d] text-xs font-mono font-medium cursor-pointer disabled:opacity-50"
          >
            Restaurar Categorias Padrão ({modeCopy.shortTitle})
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] sm:h-9 px-5 rounded-lg bg-[#eff4ff] hover:bg-[#e5eeff] text-[#0b1c30] text-xs font-mono font-semibold cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
