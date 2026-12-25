import {orderedDirectory} from './order.ts';
import {chapterCounts, inSearchScope, volumeTitle} from './metadata.ts';
import {diffProse} from './diff.ts';
import type {Chapter, ChapterVersion, Volume} from '../novels/records.ts';
import {chapterMetadata,current,checkReadRevision,pagination,queryFail,type Row} from '../queries/common.ts';

export function chapterListItem(novel:Row, chapter:Pick<Chapter,'id'|'title'|'volumeId'|'order'|'revision'|'content'>, includeMeta:boolean) {
  const {id,title,volumeId,order,revision} = chapter;
  const metadata = includeMeta ? chapterMetadata(chapter) : {id,title,volumeId,order,revision,...chapterCounts(chapter)};
  return {...metadata,volumeTitle:volumeTitle(novel.volumes,volumeId)};
}

export function* chapterHits(novel:Row, chapters:Row[], args:Row) {
  for (const chapter of chapters) {
    if (!inSearchScope(chapter, args)) continue;
    const {id:chapterId,title,volumeId,revision,content} = chapter;
    const name = volumeTitle(novel.volumes,volumeId);
    let start = content.indexOf(args.query);
    while (start >= 0) {
      yield {chapterId,title,volumeId,volumeTitle:name,revision,start,excerpt:content.slice(Math.max(0,start-80),start+args.query.length+120)};
      start = content.indexOf(args.query,start+args.query.length);
    }
  }
}

export function chapterDiff(chapter:Pick<Chapter,'id'|'title'|'revision'> & {versions:Pick<ChapterVersion,'revision'|'timestamp'|'content'>[]}, args:Row) {
  const {fromRevision, toRevision = chapter.revision, maxChanges = 40} = args;
  for (const value of [fromRevision,toRevision]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) queryFail('INVALID_INPUT','版本号必须是正整数');
  }
  if (!Number.isSafeInteger(maxChanges) || maxChanges < 1 || maxChanges > 100) queryFail('INVALID_INPUT','maxChanges 必须在 1 到 100 之间');
  const retained = (revision:number) => chapter.versions.find(v => v.revision === revision)
    ?? queryFail('NOT_FOUND',`章节版本 v${revision} 不存在或已清理`);
  const to = retained(toRevision);
  // Versions are stored in ascending order. Cleanup and merged edits can leave gaps.
  const from = fromRevision !== undefined ? retained(fromRevision)
    : chapter.versions[chapter.versions.indexOf(to) - 1] ?? queryFail('NOT_FOUND',`章节 v${toRevision} 之前没有保留版本`);
  const hunks = [];
  let changedHunks = 0, addedLines = 0, removedLines = 0;
  for (const {kind,before,after,oldLine,newLine} of diffProse(from.content,to.content)) {
    if (kind === 'same') continue;
    if (changedHunks < maxChanges) hunks.push({index:changedHunks,oldLine,newLine,before,after});
    changedHunks++;
    addedLines += after.length;
    removedLines += before.length;
  }
  return {chapterId:chapter.id,title:chapter.title,fromRevision:from.revision,toRevision:to.revision,
    fromTimestamp:from.timestamp ?? null,toTimestamp:to.timestamp ?? null,changed:changedHunks > 0,
    summary:{changedHunks,addedLines,removedLines,truncated:changedHunks > hunks.length},hunks};
}
export function readChapter(novel:Row,args:Row,includeDeleted=false){
  const chapter=includeDeleted?(Object.hasOwn(novel.chapters,args.chapterId)?novel.chapters[args.chapterId]:queryFail('NOT_FOUND','章节不存在')):current(novel.chapters,args.chapterId,'章节');checkReadRevision(chapter,args);
  return {...chapterMetadata(chapter), ...contentWindow(chapter.content,args.start??0,args.maxChars??12000)};
}
export function contentWindow(content:string, offset=0, maxChars=12000) {
  let start=Math.min(offset,content.length),end=Math.min(content.length,start+maxChars);
  // Offsets use the same UTF-16 units as stored hashes and existing search.
  const split=(at:number)=>at>0&&at<content.length&&/^[\uDC00-\uDFFF]$/.test(content[at])&&/^[\uD800-\uDBFF]$/.test(content[at-1]);
  if(split(start))start--;if(split(end))end++;
  return {content:content.slice(start,end),start,end,nextStart:end<content.length?end:null,totalLength:content.length,offsetUnit:'utf16'};
}
export function manuscriptQuery(novel:Row,action:string,args:Row){
  if(action==='volume.list')return Object.values(novel.volumes).filter((v:any)=>!v.deleted).sort((a:any,b:any)=>a.order-b.order);
  if(action==='chapter.get')return readChapter(novel,args);
  if(action==='chapter.diff')return chapterDiff(current(novel.chapters,args.chapterId,'章节'),args);
  if(action==='chapter.history'){
    const chapter:Chapter=current(novel.chapters,args.chapterId,'章节');
    const page=pagination(chapter.versions,args);
    // Do not expose private DSH session IDs or arbitrary imported version fields.
    return {...page,items:page.items.map(({revision,timestamp,title,contentHash,actor,pinned,milestone,coalescedCount}:ChapterVersion)=>
      ({revision,timestamp,title,contentHash,actor:actor && {kind:actor.kind},pinned,milestone,coalescedCount}))};
  }
  const ordered=orderedDirectory(Object.values<Chapter>(novel.chapters),Object.values<Volume>(novel.volumes));
  if(action==='chapter.list'){
    const page=pagination(ordered.filter(chapter=>(args.volumeId===undefined||(chapter.volumeId??null)===args.volumeId)
      &&(!args.query||chapter.title.toLowerCase().includes(args.query.toLowerCase()))),args);
    return {...page,items:page.items.map(chapter=>chapterListItem(novel,chapter,args.includeMeta===true)),novelRevision:novel.revision};
  }
  if(action!=='chapter.search')return queryFail('UNKNOWN_ACTION','未知的正文查询');
  const items=[],offset=args.offset??0,limit=args.limit??50;
  let total=0;
  for(const hit of chapterHits(novel,ordered,args)){
    if(total>=offset && items.length<limit)items.push(hit);
    total++;
  }
  return {items,total,nextOffset:offset+limit<total?offset+limit:null,offsetUnit:'utf16'};
}
