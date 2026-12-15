export type ReadKind = 'chapter' | 'setting' | 'planning' | 'memory' | 'preset' | 'variables' | 'guidance';

export interface ReadItem {
  kind: ReadKind;
  entityId: string;
  title: string;
  revision?: number;
  chars: number;
  truncated: boolean;
}

export interface ReadRound {
  id: string;
  novelId: string;
  source: string;
  startedAt: number;
  updatedAt: number;
  items: ReadItem[];
}

export interface ReadTrace {
  rounds: (ReadRound & {settingsRead: number; unreadSettings: {id: string; name: string}[]})[];
  activeSettings: number;
}
