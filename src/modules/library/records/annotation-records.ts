import {isDeepStrictEqual} from 'node:util';
import {annotationSummary,validNotes,type ChapterNotes} from '../../workspace/annotations/model.ts';
import {corrupt,isRecord,type BookRecordChanges,type BookRecordSource} from './book-files.ts';
import {fileId} from './file-names.ts';
import type {Row} from './project-layout.ts';

type Index=Record<string,ReturnType<typeof annotationSummary>>;
const indexPath='annotations/index.json';
const pathFor=(id:string)=>'annotations/chapters/'+fileId(id)+'.json';
export function splitAnnotations(notes:Record<string,ChapterNotes>,put:(path:string,value:unknown)=>void){
  put(indexPath,Object.fromEntries(Object.entries(notes).map(([id,group])=>[id,annotationSummary(group)])));
  for(const [id,group] of Object.entries(notes))put(pathFor(id),group);
}

/** Keep unloaded rows out of the novel. Staging a single chapter must preserve all other shards. */
export class AnnotationRecords {
  private index?:Index;
  private readonly loaded=new Set<string>();
  private readonly files:BookRecordSource;
  private readonly present:boolean;
  constructor(files:BookRecordSource,present:boolean){this.files=files;this.present=present;}
  async readIndex(novel:Row){
    if(!this.index){
      const data=this.present?await this.files.read(indexPath):{};
      if(!isRecord(data)||Object.entries(data).some(([key,row])=>!Object.hasOwn(novel.chapters,key)||
        !isRecord(row)||!Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.count)||
        !Number.isSafeInteger(row.open)||row.open<0||row.open>row.count))corrupt('正文批注索引无效');
      this.index=data as Index;
      if(this.present)novel.annotations=Object.create(null);
    }
    return this.index;
  }
  async read(novel:Row,chapterId?:string){
    const index=await this.readIndex(novel);
    for(const key of chapterId===undefined?Object.keys(index):[chapterId]){
      if(this.loaded.has(key)||!Object.hasOwn(index,key))continue;
      const notes=await this.files.read(pathFor(key));
      if(!validNotes(notes)||!isDeepStrictEqual(annotationSummary(notes),index[key]))corrupt('正文批注和索引不一致');
      novel.annotations[key]=notes;
      this.loaded.add(key);
    }
  }
  async stage(novel:Row,changes:BookRecordChanges){
    if(!this.index)return;
    const next={...this.index};
    for(const key of this.loaded)if(!Object.hasOwn(novel.annotations??{},key)){
      changes.remove(pathFor(key));delete next[key];
    }
    for(const [id,group] of Object.entries<ChapterNotes>(novel.annotations??{})){
      await changes.put(pathFor(id),group);
      Object.defineProperty(next,id,{value:annotationSummary(group),enumerable:true,configurable:true});
    }
    if(novel.annotations)await changes.put(indexPath,next);
    else if(this.present)changes.remove(indexPath);
  }
}
