import {delays} from './autosave.ts';
import React from 'react';
import {SettingsGroup, SettingsRow} from './SettingsRow.tsx';
import {defaults,useWorkbenchPreferences,type Preferences} from './preferences-state.tsx';
import type {SettingId} from './model.ts';

export function AutoSaveSettings({show}:{show:(id:SettingId)=>boolean}) {
  const {preferences:p,update}=useWorkbenchPreferences();
  return (
    <SettingsGroup title="自动保存">
      {(show('autosave-mode')||show('autosave-delay')&&p.autoSaveMode!=='delay')&&<SettingsRow title="正文自动保存"
        description="控制写作正文时何时自动落盘，电脑配置较弱时可改为仅切换时保存。" reset={()=>update({autoSaveMode:defaults.autoSaveMode})}>
        <select aria-label="正文自动保存" value={p.autoSaveMode} onChange={e=>update({autoSaveMode:e.target.value as Preferences['autoSaveMode']})}>
          <option value="delay">停顿后自动保存</option><option value="leave">仅切换或离开时保存</option><option value="manual">仅手动保存</option>
        </select>
      </SettingsRow>}
      {show('autosave-delay')&&p.autoSaveMode==='delay'&&<SettingsRow title="停顿保存延迟"
        description="停止输入后等待多久自动保存，调长可减少磁盘写入频率。" reset={()=>update({autoSaveDelayMs:defaults.autoSaveDelayMs})}>
        <select aria-label="停顿保存延迟" value={p.autoSaveDelayMs} onChange={e=>update({autoSaveDelayMs:Number(e.target.value) as Preferences['autoSaveDelayMs']})}>
          {delays.map(ms=><option key={ms} value={ms}>{ms/1000} 秒{ms===defaults.autoSaveDelayMs?'（默认）':''}</option>)}
        </select>
      </SettingsRow>}
    </SettingsGroup>
  );
}
