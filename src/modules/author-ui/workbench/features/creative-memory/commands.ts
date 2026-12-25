import {baseKeymap,chainCommands,lift,toggleMark,wrapIn} from 'prosemirror-commands';
import {history,undo,redo} from 'prosemirror-history';
import {inputRules,InputRule,textblockTypeInputRule,wrappingInputRule} from 'prosemirror-inputrules';
import {keymap} from 'prosemirror-keymap';
import {liftListItem,sinkListItem,splitListItem,wrapInList} from 'prosemirror-schema-list';
import type {Command,EditorState} from 'prosemirror-state';
import {memorySchema} from './markdown.ts';

const {nodes,marks}=memorySchema;
const {list_item,ordered_list,bullet_list,blockquote}=nodes;
function ancestor(state:EditorState,names:string[]){
  const {$from}=state.selection;
  for(let d=$from.depth;d>0;d--)if(names.includes($from.node(d).type.name))return d;
  return 0;
}

function list(kind:'ordered_list'|'bullet_list'):Command{
  const type=nodes[kind];
  return (state,dispatch)=>{
    const depth=ancestor(state,['ordered_list','bullet_list']);
    if(!depth)return wrapInList(type,{tight:true})(state,dispatch);
    const {$from}=state.selection;
    if($from.node(depth).type===type)return liftListItem(list_item)(state,dispatch);
    dispatch?.(state.tr.setNodeMarkup($from.before(depth),type,{tight:$from.node(depth).attrs.tight}));
    return true;
  };
}
const quote:Command=(state,dispatch)=>
  (ancestor(state,['blockquote'])?lift:wrapIn(blockquote))(state,dispatch);

export const formats=[
  ['strong','B','加粗',toggleMark(marks.strong)],
  ['em','I','斜体',toggleMark(marks.em)],
  ['strike','S','删除线',toggleMark(marks.strike)],
  ['code','</>','行内代码',toggleMark(marks.code)],
  ['ordered_list','1.','有序列表',list('ordered_list')],
  ['bullet_list','•','无序列表',list('bullet_list')],
  ['blockquote','❝','引用',quote]
] as const;
export function pressed(state:EditorState,name:string){
  const {from,to,$from}=state.selection;
  if(marks[name])return state.doc.rangeHasMark(from,to,marks[name]);
  const depth=ancestor(state,name==='blockquote'?[name]:['ordered_list','bullet_list']);
  return depth>0&&$from.node(depth).type.name===name;
}

function inline(pattern:RegExp,mark:string){
  return new InputRule(pattern,(state,match,start,end)=>{
    const from=start+match[1].length,text=match[2];
    return state.tr.insertText(text,from,end).addMark(from,from+text.length,marks[mark].create()).removeStoredMark(marks[mark]);
  });
}
const rules=inputRules({rules:[
  wrappingInputRule(/^\s*(\d+)\. $/,ordered_list,m=>({order:Number(m[1]),tight:true}),
    (m,node)=>node.childCount+node.attrs.order===Number(m[1])),
  wrappingInputRule(/^\s*[-+*] $/,bullet_list,{tight:true}),
  wrappingInputRule(/^\s*> $/,blockquote),
  textblockTypeInputRule(/^(#{4,6}) $/,nodes.heading,m=>({level:m[1].length})),
  textblockTypeInputRule(/^``` $/,nodes.code_block),
  inline(/()\*\*([^*\n]+)\*\*$/,'strong'),
  inline(/(^|[^*])\*([^*\n]+)\*$/,'em'),
  inline(/()~~([^~\n]+)~~$/,'strike'),
  inline(/()`([^`\n]+)`$/,'code')
]});
const exitEmptyItem:Command=(state,dispatch)=>
  state.selection.$from.parent.content.size===0&&liftListItem(list_item)(state,dispatch);
export const plugins=[history(),rules,keymap({
  'Mod-b':toggleMark(marks.strong),'Mod-i':toggleMark(marks.em),
  'Mod-z':undo,'Shift-Mod-z':redo,'Mod-y':redo,
  Enter:chainCommands(splitListItem(list_item),exitEmptyItem),
  Tab:sinkListItem(list_item),'Shift-Tab':liftListItem(list_item),
  'Shift-Enter':(state,dispatch)=>{
    if(state.selection.$from.parent.type.spec.code)return false;
    dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
    return true;
  }
}),keymap(baseKeymap)];
