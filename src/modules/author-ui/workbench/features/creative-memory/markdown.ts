import MarkdownIt from 'markdown-it';
import {Schema,type Node} from 'prosemirror-model';
import {MarkdownParser,MarkdownSerializer,defaultMarkdownParser,defaultMarkdownSerializer,schema} from 'prosemirror-markdown';

// Preserve soft line breaks. Never fetch remote images when opening a memory.
export const memorySchema=new Schema({
  nodes:schema.spec.nodes.update('image',{
    ...schema.nodes.image.spec,toDOM:node=>['span',{'aria-label':'图片'},node.attrs.alt||'图片']
  }).addBefore('hard_break','soft_break',{
    inline:true,group:'inline',selectable:false,toDOM:()=>['br',{'data-soft':''}],
    parseDOM:[{tag:'br[data-soft]'}]
  }),
  marks:schema.spec.marks.addBefore('code','strike',{
    parseDOM:[{tag:'s'},{tag:'del'},{style:'text-decoration=line-through'}],toDOM:()=>['s',0]
  })
});

const md=new MarkdownIt('commonmark',{html:false}).enable('strikethrough');
// Relax CommonMark flanking only between Han characters and punctuation.
// This runs on inline delimiters, leaving escapes and code untouched.
md.inline.ruler.before('text','memory-cjk',state=>{
  if(Object.hasOwn(state,'scanDelims'))return false;
  const scan=state.scanDelims.bind(state);
  state.scanDelims=(start,canSplitWord)=>{
    const result=scan(start,canSplitWord);
    if(canSplitWord){
      const before=state.src[start-1]??'',after=state.src[start+result.length]??'';
      if(/\p{Script=Han}/u.test(before)&&/\p{P}/u.test(after))result.can_open=true;
      if(/\p{P}/u.test(before)&&/\p{Script=Han}/u.test(after))result.can_close=true;
    }
    return result;
  };
  return false;
});
const parser=new MarkdownParser(memorySchema,md,{
  ...defaultMarkdownParser.tokens,s:{mark:'strike'},softbreak:{node:'soft_break'}
});
const serializer=new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  bullet_list(state,node){state.renderList(node,'  ',()=>'- ');},
  soft_break(state){state.write('\n');}
},{
  ...defaultMarkdownSerializer.marks,
  strike:{open:'~~',close:'~~',mixable:true,expelEnclosingWhitespace:true}
});

export const parseBody=(source:string)=>parser.parse(source);
export const writeBody=(doc:Node)=>serializer.serialize(doc);
export function plainBody(source:string){
  const doc=parseBody(source);
  return doc.textBetween(0,doc.content.size,'\n','\n');
}
