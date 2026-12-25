export const delays=[1500,3000,5000,10000,30000,60000] as const;
export type AutoSaveMode='delay'|'leave'|'manual';
export interface AutoSavePreferences {
  autoSaveMode:AutoSaveMode;
  autoSaveDelayMs:typeof delays[number];
}
export const autoSaveDefaults:AutoSavePreferences={autoSaveMode:'delay',autoSaveDelayMs:1500};
export function autoSavePreferences(value:Partial<AutoSavePreferences>):AutoSavePreferences {
  const {autoSaveMode:mode,autoSaveDelayMs:ms}=value;
  return {
    autoSaveMode:mode==='manual'||mode==='leave'?mode:autoSaveDefaults.autoSaveMode,
    autoSaveDelayMs:ms&&delays.includes(ms)?ms:autoSaveDefaults.autoSaveDelayMs,
  };
}
