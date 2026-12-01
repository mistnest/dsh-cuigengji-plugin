import {once} from 'node:events';
import {registerUsage} from '../../src/modules/access/dsh/usage.ts';
import {UsageService} from '../../src/modules/usage/reports/service.ts';

const [root,profile]=process.argv.slice(2),count=1750;
const service=new UsageService(root,{}, {fetch:async()=>{throw Error('offline fixture');}});
const done=Promise.withResolvers(),go=once(process,'message');
let completed=0,dispose;
const ingest=service.ingestHistory.bind(service);
service.ingestHistory=async(...args)=>{
  const consumed=await ingest(...args);completed+=consumed.size;
  if(completed===count)done.resolve();return consumed;
};
registerUsage({
  on(){},effect:fn=>{dispose=fn();},logger:{warn:message=>done.reject(Error(message))},
  get:key=>key==='sessionPersistence'?{
    root:profile,
    async list(){process.send({ready:true});await go;return Array.from({length:count},(_,i)=>({header:{id:'history-'+i}}));},
    async open(){return {inheritedEventCount:0,close:async()=>{},read:async offset=>({events:offset?[]:[{
      seq:0,time:Date.now(),type:'assistant/message',data:{turn:1,step:1,source:{provider:'fixture',model:'offline'},usage:{inputTokens:2,outputTokens:1,totalTokens:3}}
    }]})};}
  }:undefined
},service);
try{await done.promise;}finally{await dispose();}
process.send({completed});process.disconnect();
