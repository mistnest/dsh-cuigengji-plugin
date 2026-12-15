import React, {useState} from 'react';
import type {HistoryMetadata} from '../../../workspace/cleanup/policy.ts';

type Version = Pick<HistoryMetadata, 'pinned' | 'milestone'> & {revision: number; timestamp?: string; actor?: {kind?: string}; reason?: string};
const timestampFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function historyVersionLabel(version: Version) {
  return [
    'v' + version.revision, version.actor?.kind === 'agent' ? 'AI' : '作者',
    version.reason || (version.milestone && '里程碑'),
    version.pinned && '已固定',
  ].filter(Boolean).join(' · ');
}

export function HistoryVersionControl({version, pin, showTimestamp}: {version?: Version; pin?: (pinned: boolean) => Promise<unknown>; showTimestamp?: boolean}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!version) return null;
  const label = version.pinned ? '取消固定此版本' : '固定此版本';
  const time = showTimestamp && version.timestamp ? Date.parse(version.timestamp) : NaN;
  return <span className="history-version-control">
    {pin && <button type="button" disabled={busy} aria-label={label} title={label} aria-pressed={Boolean(version.pinned)}
      onClick={async () => {
        setBusy(true);
        setError('');
        try {await pin(!version.pinned);}
        catch (error) {setError(error instanceof Error ? error.message : String(error));}
        finally {setBusy(false);}
      }}><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="m16 3 5 5-3 2-2 5-2 1-6-6 1-2 5-2 2-3ZM11 13l-7 7"/>
    </svg></button>}
    {Number.isFinite(time) && <small>{timestampFormat.format(time)}</small>}
    {error && <small role="alert">{error}</small>}
  </span>;
}
