import React, {useState} from 'react';
import {historyLimits, defaultHistoryPolicy, type HistoryPolicy} from '../../../../workspace/cleanup/policy-options.ts';
import {useResource} from '../state.ts';
import type {FeatureCall} from '../workspace-state.ts';
import {SettingsGroup, SettingsRow} from './SettingsRow.tsx';

export function HistoryPolicySettings({call}: {call: FeatureCall}) {
  const resource = useResource(() => call('settings.get', {}), [call]);
  const [saved, setSaved] = useState<HistoryPolicy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const policy = saved ?? resource.value?.historyPolicy ?? defaultHistoryPolicy;
  const update = async (maxVersions: number) => {
    setBusy(true);
    setError('');
    try {setSaved(await call('historyPolicy.set', {maxVersions}));}
    catch (error) {setError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  };
  return <SettingsGroup title="历史版本管理">
    <SettingsRow title="自动保留上限" description="每章或每张卡片保存时清理最旧的可删除版本，固定版本与被引用的版本会保留。">
      <select aria-label="自动保留上限" disabled={busy || resource.loading} value={policy.maxVersions}
        onChange={event => void update(Number(event.target.value))}>
        {historyLimits.map(value => <option key={value} value={value}>{value ? value + ' 版' : '不限制'}</option>)}
      </select>
    </SettingsRow>
    {(error || resource.error) && <p role="alert" className="error-text">{error || resource.error}</p>}
  </SettingsGroup>;
}
