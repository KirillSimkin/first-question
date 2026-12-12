import {readFile,writeFile,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {identity} from './search-memory.mjs';
import {instagramCandidate,verifyQueuedProspect} from './search.mjs';
import {extractTelegramLinks} from './instagram-contact-extractor.mjs';
export class ProspectPool {
 async init(file=new URL('.prospect-pool.json',import.meta.url)){this.file=file;try{this.data=JSON.parse(await readFile(this.file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;this.data={records:[],jobs:[]};}this.writes=Promise.resolve();for(const job of this.data.jobs)if(job.state==='active')job.state='pending';return this;}
 persist(){const value=JSON.stringify(this.data);const op=this.writes.then(async()=>{await writeFile(new URL(this.file.href+'.tmp'),value,{mode:0o600});await rename(new URL(this.file.href+'.tmp'),this.file);});this.writes=op.catch(()=>{});return op;}
 status(){const count=state=>this.data.records.filter(r=>r.state===state).length;return {pending:count('pending'),verified:count('verified'),issued:count('issued'),rejected:count('rejected'),jobs:this.data.jobs.map(({id,query,state,error,count})=>({id,query,state,error,count})),candidates:this.data.records.filter(r=>r.state==='pending').slice(0,100),telegramContacts:this.data.records.filter(r=>r.state==='verified'&&r.item.source==='Instagram'&&r.item.instagramTelegramLinks?.length).map(r=>({name:r.item.name,profile:r.item.profile,links:r.item.instagramTelegramLinks}))};}
 async add(items,excluded=[]){const old=new Set(excluded.map(identity));for(const item of items){const keys=[item.profile,item.contact].filter(Boolean).map(identity);if(keys.some(k=>old.has(k)))continue;const existing=this.data.records.find(r=>[r.item.profile,r.item.contact].some(v=>keys.includes(identity(v))));if(existing){if(existing.state==='pending'&&!item.reviewRequired&&!(item.source==='Instagram'&&!item.serviceEvidence)){existing.item=item;existing.state='verified';}continue;}const needsReview=Boolean(item.reviewRequired||(item.source==='Instagram'&&!item.serviceEvidence));this.data.records.push({id:randomUUID(),state:needsReview?'pending':'verified',addedAt:new Date().toISOString(),item:{...item,reviewRequired:needsReview}});}await this.persist();}
 async verify(){
  if(this.verifying)throw Error('Проверка уже выполняется.');this.verifying=true;
  try {const pending=this.data.records.filter(r=>r.state==='pending').slice(0,50);let cursor=0;
   await Promise.all(Array.from({length:3},async()=>{while(cursor<pending.length){const r=pending[cursor++];try{if(r.item.source==='Instagram'&&!r.item.serviceEvidence){r.error='Сначала вручную подтвердите услугу по снимку профиля.';r.checkedAt=new Date().toISOString();continue;}const item=await verifyQueuedProspect(r.item);if(r.state==='pending'){r.item={...r.item,...item};r.state='verified';r.error='';}}catch(error){r.error=error.message;if(r.state==='pending'&&/Больше лимита подписчиков/.test(error.message)){r.state='rejected';r.reason=error.message;}}r.checkedAt=new Date().toISOString();}}));await this.persist();return this.status();
  }finally{this.verifying=false;}
 }
 async take(){const selected=this.data.records.filter(r=>r.state==='verified').slice(0,50);for(const r of selected){r.state='issued';r.issuedAt=new Date().toISOString();}await this.persist();return selected.map(r=>({...r.item,id:r.id}));}
 async review(data){const r=this.data.records.find(r=>r.id===data.id&&r.state==='pending');if(!r)throw Error('Кандидат уже обработан.');if(data.reject){r.state='rejected';r.reason=String(data.reason||'Отклонён вручную').slice(0,200);}else{const cap=r.item.channel==='Instagram'?30000:5000;if(!Number.isInteger(data.followers)||data.followers<0||data.followers>cap||data.nicheAndService!==true)throw Error('Подтверди нишу, услугу и число подписчиков в пределах '+cap+'.');if(r.item.source==='Instagram'&&!data.serviceEvidence)throw Error('Для Instagram нужно подтверждение услуги из снимка профиля.');if(data.serviceEvidence){if(![r.audit?.text,...(r.audit?.publications||[]).map(p=>p.text)].filter(Boolean).join('\n').includes(data.serviceEvidence))throw Error('Подтверждение услуги не найдено в снимке профиля.');r.item.service=data.serviceEvidence;r.item.serviceEvidence={text:data.serviceEvidence,url:(data.evidenceUrl===r.item.profile || r.audit?.publications?.some(p=>p.url===data.evidenceUrl)) ? data.evidenceUrl : r.item.profile,checkedAt:new Date().toISOString()};}
  r.item={...r.item,niche:data.niche||r.item.niche,followers:data.followers,approximate:Boolean(data.approximate),reviewRequired:false,audienceManuallyVerified:true};r.state='verified';r.error='';}await this.persist();return this.status();}
 async startAudit(){
  if(this.data.jobs.some(j=>['pending','active'].includes(j.state)))throw Error('Сначала останови поиск.');
  const records=this.data.records.filter(r=>r.item.source==='Instagram'&&['verified','pending'].includes(r.state)&&!r.item.serviceEvidence);
  for(const r of records){r.state='pending';r.item.reviewRequired=true;}
  this.data.jobs=records.map(r=>({id:randomUUID(),kind:'audit',recordId:r.id,profile:r.item.profile,query:r.item.searchQuery||r.item.niche,state:'pending'}));await this.persist();return this.status();
 }
 async start(queries){if(this.data.jobs.some(j=>['pending','active'].includes(j.state)))throw Error('Поиск Instagram уже в очереди.');this.data.jobs=queries.map(query=>({id:randomUUID(),query,state:'pending'}));await this.persist();return this.status();}
 async tick(){if(this.data.jobs.some(j=>j.state==='paused'))return {};const active=this.data.jobs.find(j=>j.state==='active');if(active){if(Date.now()-active.startedAt>90000){active.state='paused';active.error='Вкладка не вернула результат. Проверь Instagram и запусти поиск заново.';await this.persist();}return {}; }const job=this.data.jobs.find(j=>j.state==='pending');if(!job)return {};job.state='active';job.startedAt=Date.now();await this.persist();return {task:{id:job.id,kind:job.kind,profile:job.profile,query:job.query}};}
 async result(data,excluded){const job=this.data.jobs.find(j=>j.id===data.id&&j.state==='active');if(!job)return {};
  if(job.kind==='audit'){
   const record=this.data.records.find(r=>r.id===job.recordId);
   if(data.error){job.state=/вход|проверку Instagram|ограничил|ограничение/i.test(data.error)?'paused':'done';job.error=String(data.error).slice(0,300);if(record)record.error=job.error;}
   else if(record && data.snapshot && identity(data.snapshot.profile)===identity(record.item.profile)){
    record.audit={...data.snapshot,text:String(data.snapshot.text||'').slice(0,18000),checkedAt:new Date().toISOString()};record.item.instagramTelegramLinks=extractTelegramLinks(record.audit);record.error='Нужно подтвердить услугу по снимку профиля';job.state='done';job.count=1;
   }else{job.state='done';job.error='Не совпал адрес проверяемого профиля.';}
   await this.persist();return {};
  }
  if(data.error){job.state='paused';job.error=String(data.error).slice(0,300);}else{const links=Array.isArray(data.links)?data.links.slice(0,100):[];const items=links.map(link=>{const item=instagramCandidate(link,'Ниша требует проверки','Найден в поиске Instagram по запросу «'+job.query+'». Проверь профиль и аудиторию до 30 000.');if(item)item.searchQuery=job.query;return item;}).filter(Boolean);await this.add(items,excluded);job.count=items.length;job.state='done';}await this.persist();return {};}
 async stop(){for(const j of this.data.jobs)if(['pending','active','paused'].includes(j.state))j.state='cancelled';await this.persist();return this.status();}
}
