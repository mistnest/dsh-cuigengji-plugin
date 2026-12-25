export interface Point { x: number; y: number }
export interface PlanningNode {
  id: string; revision: number; title: string; summary: string; content: string;
  scope: 'long' | 'phase' | 'near' | 'unspecified';
  status: 'idea' | 'selected' | 'written' | 'dropped';
  parentId: string | null; groupId?: string | null; pageId?: string | null; position?: Point | null;
  threads: string[]; chapterRefs: { chapterId: string; revision: number }[]; memoryRefs: string[];
  deleted: boolean; updatedAt: string; lastSequence?: number;
  actor?: { kind: string; sessionId?: string | null };
}
export interface PlanningEdge { id: string; revision: number; from: string; to: string; type: 'next' | 'requires' | 'alternative'; label: string; deleted: boolean }
export interface PlanningGroup { width?:number|null; height?:number|null; id: string; revision: number; name: string; summary: string; parentId?:string|null; pageId?:string|null; position?:Point|null; deleted?: boolean }
export interface PlanningPage extends PlanningGroup {}
export interface Decoration {
  id:string; revision:number; pageId:string|null; groupId?:string|null; kind:'note'|'frame'; title:string; content:string;
  position:Point; width:number; height:number; color:'neutral'|'sand'|'sage'|'sky'|'rose';
  fontSize:number; fontFamily:'sans'|'serif'; moveContents?:boolean; members?:string[]; layoutPending?:boolean; deleted:boolean;
}
export type NodeIndex = Omit<PlanningNode, 'content'>;
export type PlanningEntity = PlanningNode | PlanningEdge | PlanningGroup | PlanningPage | Decoration;
export type Collection = 'nodes' | 'edges' | 'groups' | 'pages' | 'decorations';
export interface PrunedPlanningSnapshot {id:string;revision:number;pruned:true}
export interface Change { collection: Collection; id: string; before: PlanningEntity | PrunedPlanningSnapshot | null; after: PlanningEntity | PrunedPlanningSnapshot }
export interface Transaction { id: string; sequence: number; lastSequence: number; updatedAt: string; actor: {kind: string; sessionId: string | null}; reason: string; changes: Change[] }
export interface Board {
  formatVersion: number; nodes: Record<string, PlanningNode>; edges: Record<string, PlanningEdge>;
  groups: Record<string, PlanningGroup>; sequence: number; transactions: Transaction[];
  pages:Record<string,PlanningPage>; decorations:Record<string,Decoration>;
  legacy?: LegacyPlan;
}
export interface LegacyPlan { id: string; revision: number; content: string; updatedAt?: string; approved: boolean }
export interface PlanningNovel {
  cardImages?:import('../cards/image-types.ts').CardImages;
  id?:string;
  directoryOrder?:Record<string,string[]>;
  planning?: Board; plan?: LegacyPlan | null;
  chapters: Record<string, {versions: {revision: number}[]}>; nodes: Record<string, unknown>;
}
export const PLANNING_OPERATIONS = [
  'page.create','page.update','page.delete',
  'decoration.create','decoration.update','decoration.delete',
  'node.create','node.update','node.delete',
  'edge.create','edge.update','edge.delete',
  'group.create','group.update','group.delete',
] as const;
export type Operation =
  | {op:'page.create';ref?:string;value:Pick<PlanningPage,'name'> & Partial<PlanningPage>}
  | {op:'page.update';id:string;expectedRevision:number;value:Partial<PlanningPage>}
  | {op:'page.delete';id:string;expectedRevision:number;confirm?:boolean}
  | {op:'decoration.create';ref?:string;value:Partial<Decoration>}
  | {op:'decoration.update';id:string;expectedRevision:number;value:Partial<Decoration>}
  | {op:'decoration.delete';id:string;expectedRevision:number;confirm?:boolean}
  | {op:'node.create';ref?:string;value?:Partial<PlanningNode>}
  | {op:'node.update';id:string;expectedRevision:number;value:Partial<PlanningNode>}
  | {op:'node.delete';id:string;expectedRevision:number;confirm?:boolean;childPolicy?:'detach'|'subtree'}
  | {op:'edge.create';value:Pick<PlanningEdge,'from'|'to'> & Partial<PlanningEdge>}
  | {op:'edge.update';id:string;expectedRevision:number;value:Partial<PlanningEdge>}
  | {op:'edge.delete';id:string;expectedRevision:number;confirm?:boolean}
  | {op:'group.create';ref?:string;value:Pick<PlanningGroup,'name'> & Partial<PlanningGroup>}
  | {op:'group.update';id:string;expectedRevision:number;value:Partial<PlanningGroup>}
  | {op:'group.delete';id:string;expectedRevision:number;confirm?:boolean};
export interface PlanningArgs {
  value?: Partial<PlanningNode>;
  requestId?:string; expectedSequence?:number; transactionId?:string; operations?:Operation[]; reason?:string;
  width?:number|null;height?:number|null;position?:Point|null;
  nodeId?:string;groupId?:string|null;pageId?:string|null;name?:string;summary?:string;expectedRevision?:number;confirm?:boolean;
  query?:string;includeDeleted?:boolean;parentId?:string|null;status?:string;thread?:string;
  after?:number;offset?:number;limit?:number;resourceOffset?:number;side?:'in'|'out';
  revision?:number;includeContent?:boolean;targetRevision?:number;
}
