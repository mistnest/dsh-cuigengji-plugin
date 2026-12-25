import React, {useEffect, useState} from 'react';
import {
  defaultMemoryPolicy,
  maxMemoryTokens,
  memoryTokenPresets,
  minMemoryTokens,
  type MemoryPolicy,
} from '../../../../workspace/creative-memory/model.ts';
import {notifyLibraryChanged} from '../library-events.ts';
import {useResource} from '../state.ts';
import type {FeatureCall} from '../workspace-state.ts';
import {SettingsGroup, SettingsRow} from './SettingsRow.tsx';

const presetSet = new Set<number>(memoryTokenPresets);
const optionLabel = (value: number) =>
  value === 0
    ? '不限制'
    : `${value.toLocaleString()}${value === defaultMemoryPolicy.maxTokens ? '（默认）' : ''}`;

export function MemoryPolicySettings({call}: {call: FeatureCall}) {
  const resource = useResource(() => call('settings.get', {}), [call]);
  const [saved, setSaved] = useState<MemoryPolicy>();
  const [customOpen, setCustomOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const policy = saved ?? resource.value?.memoryPolicy ?? defaultMemoryPolicy;
  const isPreset = presetSet.has(policy.maxTokens);
  const showCustom = customOpen || !isPreset;

  useEffect(() => {
    if (!isPreset) setCustomInput(String(policy.maxTokens));
  }, [isPreset, policy.maxTokens]);

  const apply = async (maxTokens: number, keepCustom = false) => {
    setBusy(true);
    setError('');
    try {
      const next = await call('memoryPolicy.set', {maxTokens});
      setSaved(next);
      setCustomOpen(keepCustom);
      notifyLibraryChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const applyCustom = () => {
    const parsed = Number(customInput.trim());
    if (!Number.isSafeInteger(parsed) || parsed < minMemoryTokens || parsed > maxMemoryTokens) {
      setError(`请输入 ${minMemoryTokens.toLocaleString()}–${maxMemoryTokens.toLocaleString()} 之间的整数`);
      return;
    }
    void apply(parsed, !presetSet.has(parsed));
  };

  return (
    <SettingsGroup title="创作记忆预算">
      <SettingsRow
        title="创作记忆 Token 上限"
        description="控制自动提供给 AI 的创作记忆估算上限，默认 4,000 Tokens；有长篇细则需求时可调高或设为不限制。"
        disabled={busy || resource.loading}
        reset={
          policy.maxTokens !== defaultMemoryPolicy.maxTokens || customOpen
            ? () => {
                setCustomInput('');
                void apply(defaultMemoryPolicy.maxTokens, false);
              }
            : undefined
        }
      >
        <select
          aria-label="创作记忆 Token 上限"
          disabled={busy || resource.loading}
          value={showCustom ? 'custom' : String(policy.maxTokens)}
          onChange={event => {
            const value = event.target.value;
            if (value === 'custom') {
              setError('');
              setCustomOpen(true);
              setCustomInput(policy.maxTokens > 0 ? String(policy.maxTokens) : '8000');
              return;
            }
            setCustomOpen(false);
            void apply(Number(value), false);
          }}
        >
          {memoryTokenPresets.map(value => (
            <option key={value} value={String(value)}>
              {optionLabel(value)}
            </option>
          ))}
          <option value="custom">自定义…</option>
        </select>
      </SettingsRow>
      {showCustom && (
        <SettingsRow
          title="自定义上限（Tokens）"
          description={`输入 ${minMemoryTokens.toLocaleString()}–${maxMemoryTokens.toLocaleString()} 之间的整数，应用后立即对保存、导入与 AI 对话生效。`}
        >
          <input
            type="number"
            className="settings-number-input"
            aria-label="自定义创作记忆 Token 上限"
            min={minMemoryTokens}
            max={maxMemoryTokens}
            step={500}
            disabled={busy || resource.loading}
            value={customInput}
            onChange={event => {
              setError('');
              setCustomInput(event.target.value);
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                applyCustom();
              }
            }}
          />
          <button type="button" className="primary" disabled={busy || resource.loading} onClick={applyCustom}>
            应用
          </button>
        </SettingsRow>
      )}
      {(error || resource.error) && (
        <p role="alert" className="error-text settings-inline-alert">
          {error || resource.error}
        </p>
      )}
    </SettingsGroup>
  );
}
