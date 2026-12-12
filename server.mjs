import {ProspectPool} from './prospect-pool.mjs';
import {loadMemory,saveMemory,identity} from './search-memory.mjs';
import {createServer} from 'node:http';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {search} from './search.mjs';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {status,save,check} from './settings.mjs';
import {TelegramService,telegramError} from './telegram.mjs';
import {WebBridge} from './web-bridge.mjs';
const webBridge = await new WebBridge().init();
const telegram = await new TelegramService().init();
const pool=await new ProspectPool().init();
const searchBatches = new Map();
let searchRunning=false;
const reportFile=new URL('.last-report.json',import.meta.url);
const profileFile=new URL('.user-profile.json',import.meta.url);
const crmFile=new URL('.crm.json',import.meta.url);
let lastReport=null;
let userProfile={profession:'Начинающий Reels-продюсер',service:'Стратегия Reels, подбор форматов и написание сценариев для экспертов. Первый заказ — пакет из пяти сценариев; съёмка и монтаж согласуются отдельно.',target:'Практикующие специалисты и эксперты с платной услугой, профессиональным профилем и реальными работами.',outcome:'Помогаю превращать экспертные знания и проекты в понятные идеи и сценарии коротких видео.',proof:'Клиентский опыт пока не заявляю. Перед предложением изучаю профиль и конкретную публикацию, чтобы подготовить уместную идею.',region:'Россия, русскоязычные профили',niches:['дизайнер интерьеров','веб-дизайнер','бренд-дизайнер','дизайнер инфографики','монтажёр видео','услуги ремонта','риелтор','юрист','маркетолог','преподаватель','карьерный консультант'],signals:'Платная услуга; свежие профессиональные публикации; конкретная работа или материал для идеи Reels; профиль ведёт сам специалист.',exclusions:'Не делать вывод о потребности по одним просмотрам. Не включать йогу, фитнес и тренеров.'};
let crm={};
try {const saved=JSON.parse(await readFile(profileFile,'utf8'));if(saved&&typeof saved==='object')userProfile={...userProfile,...saved};}catch(e){if(e.code!=='ENOENT')console.error('Не удалось прочитать профиль:',e.message);}
try {crm=JSON.parse(await readFile(crmFile,'utf8'));if(!crm||typeof crm!=='object'||Array.isArray(crm))crm={};}catch(e){if(e.code!=='ENOENT')console.error('Не удалось прочитать CRM:',e.message);}
try {lastReport=JSON.parse(await readFile(reportFile,'utf8'));searchBatches.set(lastReport.batchId,lastReport.items);}catch(e){if(e.code!=='ENOENT')console.error('Не удалось восстановить отчёт:',e.message);}
const settingsToken = randomBytes(32).toString('hex');

const index = new URL('./index.html',import.meta.url);
const port = Number(process.env.PORT || 4173);
const campaignOffer='Здравствуйте! Подскажите, вы сейчас сами планируете темы и сценарии для Reels или вам помогает специалист?';
const sources = ['Instagram','Threads','Telegram','YouTube'];
const channels = ['Instagram','Telegram'];
function json(res, status, value) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
function selected(query, key, options) {
  return [...new Set(query.getAll(key))].filter(value => options.includes(value));
}
const server = createServer(async (req,res) => {
  const local = new URL('http://127.0.0.1:'+port);
  if (![local.host,'localhost:'+port].includes(req.headers.host)) return json(res,403,{error:'Открой приложение по локальному адресу.'});
  let url;
  try { url = new URL(req.url,local); }
  catch { return json(res,400,{error:'Некорректный адрес запроса.'}); }
  if(url.pathname==='/api/pool' || url.pathname.startsWith('/api/instagram-bridge/')){
    const bridge=url.pathname.startsWith('/api/instagram-bridge/');
    if(req.method==='GET'&&!bridge)return json(res,200,pool.status());
    if(req.method!=='POST')return json(res,405,{error:'Нужен POST.'});
    if(bridge ? !webBridge.authorized((req.headers.authorization||'').replace(/^Bearer /,'')) : req.headers['x-settings-token']!==settingsToken)return json(res,403,{error:'Обнови страницу или подключи расширение.'});
    try{
      let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>131072)return json(res,413,{error:'Слишком большой запрос.'});}
      const data=JSON.parse(body);
      if(bridge){
        if(url.pathname.endsWith('/tick'))return json(res,200,await pool.tick());
        if(url.pathname.endsWith('/result')){const audit=pool.data.jobs.find(j=>j.id===data.id)?.kind==='audit';const result=await pool.result(data,(await loadMemory()).delivered);if(!audit)pool.verify().catch(()=>{});return json(res,200,result);}
      }else{
        if(data.action==='audit')return json(res,200,await pool.startAudit());
        if(data.action==='verify')return json(res,200,await pool.verify());
        if(data.action==='review')return json(res,200,await pool.review(data));
        if(data.action==='stop')return json(res,200,await pool.stop());
        if(data.action==='start'){
          if(!Array.isArray(data.queries)||!data.queries.length||data.queries.length>800||data.queries.some(q=>typeof q!=='string'||q.length>120))throw Error('Укажи от 1 до 800 запросов.');
          return json(res,200,await pool.start(data.queries));
        }
        if(data.action==='take'){
          const items=await pool.take();const batchId=randomUUID();
          const memory=await loadMemory();memory.delivered=[...new Set([...memory.delivered,...items.flatMap(i=>[identity(i.profile),identity(i.contact)])])];await saveMemory(memory);
          const report={items,batchId,verified:items.length,manualReview:0,sources:[],pool:pool.status(),savedAt:new Date().toISOString()};
          searchBatches.set(batchId,items);await writeFile(reportFile,JSON.stringify(report),{mode:0o600});lastReport=report;return json(res,200,report);
        }
      }
      return json(res,400,{error:'Неизвестное действие.'});
    }catch(error){return json(res,409,{error:error.message});}
  }
  if(url.pathname==='/api/profile' || url.pathname==='/api/crm'){
    const token=Buffer.from(req.headers['x-settings-token']||'');
    if(token.length!==settingsToken.length||!timingSafeEqual(token,Buffer.from(settingsToken)))return json(res,403,{error:'Обнови страницу приложения и повтори.'});
    if(req.method==='GET')return json(res,200,url.pathname==='/api/profile'?userProfile:crm);
    if(req.method!=='POST')return json(res,405,{error:'Запрос не поддерживается.'});
    try{
      let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>131072)return json(res,413,{error:'Слишком большой запрос.'});}
      const data=JSON.parse(body);
      if(url.pathname==='/api/profile'){
        const fields=['profession','service','target','outcome','proof','region','signals','exclusions'];
        if(fields.some(key=>typeof data[key]!=='string'||data[key].length>3000)||!Array.isArray(data.niches)||data.niches.length>50||data.niches.some(n=>typeof n!=='string'||n.length>120))return json(res,400,{error:'Проверь поля профиля и список ниш.'});
        userProfile={...Object.fromEntries(fields.map(key=>[key,data[key].trim()])),niches:[...new Set(data.niches.map(n=>n.trim()).filter(Boolean))]};
        await writeFile(new URL('.user-profile.tmp',import.meta.url),JSON.stringify(userProfile),{mode:0o600});await rename(new URL('.user-profile.tmp',import.meta.url),profileFile);
        return json(res,200,userProfile);
      }
      const urlKey=String(data.profile||'').trim();
      if(!/^https:\/\//i.test(urlKey)||urlKey.length>1000||!['Новый','Вопрос подготовлен','Отправлено','Ответил','Интересуется','Отказался','Вернуться позже'].includes(data.stage)||typeof data.notes!=='string'||data.notes.length>4000||typeof data.nextStep!=='string'||data.nextStep.length>1000)return json(res,400,{error:'Проверь этап диалога и заметки.'});
      if(typeof data.source!=='string'||data.source.length>40||typeof data.niche!=='string'||data.niche.length>120)return json(res,400,{error:'Проверь площадку и нишу.'});
      crm[urlKey]={stage:data.stage,notes:data.notes.trim(),nextStep:data.nextStep.trim(),source:data.source,niche:data.niche,updatedAt:new Date().toISOString()};
      await writeFile(new URL('.crm.tmp',import.meta.url),JSON.stringify(crm),{mode:0o600});await rename(new URL('.crm.tmp',import.meta.url),crmFile);
      return json(res,200,crm[urlKey]);
    }catch(error){return json(res,400,{error:error instanceof SyntaxError?'Не удалось прочитать данные.':'Не удалось сохранить данные.'});}
  }
  if (url.pathname.startsWith('/api/web-bridge/')) {
    if(req.method!=='POST' || !webBridge.authorized((req.headers.authorization||'').replace(/^Bearer /,''))) return json(res,403,{error:'Нет доступа.'});
    try {
      let body=''; for await(const chunk of req) {body+=chunk;if(Buffer.byteLength(body)>16000)return json(res,413,{error:'Слишком большой запрос.'});}
      const data=JSON.parse(body);
      if(url.pathname==='/api/web-bridge/tick')return json(res,200,await webBridge.tick(data));
      if(url.pathname==='/api/web-bridge/result')return json(res,200,await webBridge.result(data));
      return json(res,404,{error:'Нет такого действия.'});
    } catch {return json(res,409,{error:'Не удалось сохранить состояние. Очередь остановлена.'});}
  }
  if (url.pathname === '/api/telegram') {
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (origin && ![local.origin,'http://localhost:'+port].includes(origin))) {
      return json(res,403,{error:'Открой Telegram из приложения.'});
    }
    if (req.method === 'GET') return json(res,200,url.searchParams.get('mode')==='web'?webBridge.status():telegram.status());
    if (req.method !== 'POST') return json(res,405,{error:'Запрос не поддерживается.'});
    const token = Buffer.from(req.headers['x-settings-token'] || '');
    if (token.length !== settingsToken.length || !timingSafeEqual(token,Buffer.from(settingsToken))) {
      return json(res,403,{error:'Обнови страницу приложения и повтори.'});
    }
    if (!req.headers['content-type']?.startsWith('application/json')) return json(res,415,{error:'Нужен JSON-запрос.'});
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 65536) return json(res,413,{error:'Слишком большой запрос.'});
      }
      const data = JSON.parse(body);
      if(data.action==='web-pair')return json(res,200,{key:webBridge.key});
      if(data.mode==='web') {
        let items=[];
        if(data.action==='enqueue') {
          const batch=searchBatches.get(data.batchId);
          if(!batch || !Array.isArray(data.items) || !data.items.length || data.items.length>100)throw Error('Выполни поиск и выбери карточки.');
          items=data.items.map(item=>{const candidate=batch.find(c=>c.id===item.id && c.channel==='Telegram');if(!candidate)throw Error('Контакт не подтверждён поиском.');return {...candidate,question:item.question};});
        }
        try{return json(res,200,await webBridge.action(data,items));}catch(e){return json(res,409,{error:e.message});}
      }
      if (data.action === 'config') {
        if (typeof data.phone !== 'string' || (data.apiHash !== undefined && typeof data.apiHash !== 'string')) {
          return json(res,400,{error:'Проверь данные Telegram.'});
        }
        await telegram.configure(data);
      } else if (data.action === 'code') await telegram.requestCode();
      else if (data.action === 'sign-in') {
        if (typeof data.code !== 'string') return json(res,400,{error:'Введи код входа.'});
        await telegram.signIn(data.code);
      } else if (data.action === 'password') {
        if (typeof data.password !== 'string' || data.password.length > 1024) return json(res,400,{error:'Проверь пароль.'});
        await telegram.password(data.password);
      } else if (data.action === 'check') await telegram.check();
      else if (data.action === 'disconnect') await telegram.disconnect();
      else if (data.action === 'pause') telegram.pause();
      else if (data.action === 'resume') {
        if(data.mode!=='web')return json(res,409,{error:'Автоматическая отправка отключена. Используй Telegram Web, подготовь черновик, проверь его и отправь вручную.'});
        await telegram.resume();
      }
      else if (data.action === 'enqueue') {
        if(data.mode!=='web')return json(res,409,{error:'Автоматическая отправка отключена. Выбери Telegram Web: приложение откроет чат и вставит черновик для ручной проверки.'});
        const batch = searchBatches.get(data.batchId);
        if (!batch || !Array.isArray(data.items) || !data.items.length || data.items.length > 100) {
          return json(res,400,{error:'Выполни поиск и выбери карточки для отправки.'});
        }
        const items = data.items.map(item => {
          const candidate = batch.find(candidate => candidate.id === item.id);
          if (!candidate || candidate.channel !== 'Telegram' || typeof item.question !== 'string') return null;
          return {...candidate,batchId:data.batchId,question:item.question};
        });
        if (items.some(item => !item)) return json(res,400,{error:'В подборке есть неподтверждённый контакт.'});
        await telegram.enqueue(items);
      } else return json(res,400,{error:'Неизвестное действие Telegram.'});
      return json(res,200,telegram.status());
    } catch (error) {
      return json(res,error instanceof SyntaxError ? 400 : 409,{error:
        error instanceof SyntaxError ? 'Не удалось прочитать запрос.' : telegramError(error)});
    }
  }
  if (url.pathname === '/api/settings') {
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (origin && ![local.origin,'http://localhost:'+port].includes(origin))) {
      return json(res,403,{error:'Открой настройки из приложения.'});
    }
    if (req.method === 'GET') return json(res,200,{configured:status(),token:settingsToken});
    if (req.method !== 'POST') return json(res,405,{error:'Запрос не поддерживается.'});
    const token = Buffer.from(req.headers['x-settings-token'] || '');
    if (token.length !== settingsToken.length || !timingSafeEqual(token,Buffer.from(settingsToken))) {
      return json(res,403,{error:'Обнови страницу приложения и повтори.'});
    }
    if (!req.headers['content-type']?.startsWith('application/json')) return json(res,415,{error:'Нужен JSON-запрос.'});
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 4096) return json(res,413,{error:'Слишком длинный запрос.'});
      }
      const data = JSON.parse(body);
      if (!['yandex','youtube','instagram'].includes(data.service) || !['save','check','remove'].includes(data.action) ||
          (data.key !== undefined && (typeof data.key !== 'string' || data.key.length > 1024 || /[\r\n\x00]/.test(data.key)))) {
        return json(res,400,{error:'Проверь поля настроек.'});
      }
      if (data.folderId !== undefined && (typeof data.folderId !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,50}$/.test(data.folderId))) return json(res,400,{error:'Проверь ID каталога Яндекса.'});
      if (data.instagramUserId !== undefined && (typeof data.instagramUserId !== 'string' || !/^\d{1,30}$/.test(data.instagramUserId))) return json(res,400,{error:'Проверь ID Instagram Professional аккаунта.'});
      const key = data.key?.trim() || '';
      if (data.action === 'check') return json(res,200,await check(data.service,key,data.service==='instagram'?data.instagramUserId:data.folderId));
      if (data.action === 'save' && !key) return json(res,400,{error:'Вставь ключ для сохранения.'});
      if (data.service === 'yandex' && data.action === 'save' && !data.folderId) {
        return json(res,400,{error:'Вставь ID каталога Яндекса.'});
      }
      if (data.service === 'instagram' && data.action === 'save' && !data.instagramUserId) return json(res,400,{error:'Вставь ID Instagram Professional аккаунта.'});
      await save(data.service,data.action === 'remove' ? '' : key,data.action === 'remove' ? '' : data.folderId,
        {instagramUserId:data.action==='remove'?'':data.instagramUserId});
      return json(res,200,{configured:status()});
    } catch (error) {
      return json(res,error instanceof SyntaxError ? 400 : 500,{error:error instanceof SyntaxError ?
        'Не удалось прочитать запрос.' : 'Не удалось сохранить настройки. Повтори попытку.'});
    }
  }
  if (req.method !== 'GET') return json(res,405,{error:'Запрос не поддерживается.'});
  if (url.pathname === '/') {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(await readFile(index));
  }
  if(url.pathname==='/api/last-report')return json(res,200,lastReport);
  if (url.pathname !== '/api/search') return json(res,404,{error:'Страница не найдена.'});
  if (req.headers['sec-fetch-site'] === 'cross-site') return json(res,403,{error:'Открой запрос из приложения.'});
  const q = url.searchParams;
  const queries = [...new Set(q.getAll('q').map(value => value.trim()).filter(Boolean))];
  const instagramProfiles = [...new Set(q.getAll('ig').map(value => value.trim()).filter(Boolean))];
  const chosenSources = selected(q,'source',sources);
  const chosenChannels = selected(q,'channel',channels);
  const days = Number(q.get('days') || 90);
  if (!queries.length || queries.length > 50 || queries.some(value => value.length > 120) ||
      instagramProfiles.length > 50 || instagramProfiles.some(value => value.length > 120) ||
      !chosenSources.length || !chosenChannels.length || !Number.isInteger(days) || days < 1 || days > 365) {
    return json(res,400,{error:'Проверь запросы, площадки и период YouTube.'});
  }
  if(searchRunning)return json(res,409,{error:'Поиск уже выполняется. Дождись завершения.'});
  searchRunning=true;
  try {
    const memory=await loadMemory();
    for(const item of lastReport?.items || [])memory.delivered.push(identity(item.profile),identity(item.contact));
    const result = await search({keyless:q.get('keyless')!=='0',memory,queries,sources:chosenSources,channels:chosenChannels,days,instagramProfiles});
    await pool.add(result.items,memory.delivered);
    if(q.get('reserve')==='1'){
      await saveMemory(memory);
      return json(res,200,{...result,reserve:true,pool:pool.status()});
    }
    result.items=(await pool.take()).map(item=>({...item,question:campaignOffer}));
    result.sources=result.sources.map(source=>({...source,matched:result.items.filter(i=>i.source===source.source).length,manualReview:0}));
    result.verified=result.items.length;result.manualReview=0;result.pool=pool.status();
    result.stopReason='Выдано проверенных: '+result.items.length+'. В запасе: '+result.pool.verified+', ожидают проверки: '+result.pool.pending+'.';
    const batchId = randomUUID();
    result.items = result.items.map(item => ({...item,id:randomUUID()}));
    searchBatches.set(batchId,result.items);
    if (searchBatches.size > 20) searchBatches.delete(searchBatches.keys().next().value);
    const report={...result,batchId,savedAt:new Date().toISOString()};
    await writeFile(new URL('.last-report.tmp',import.meta.url),JSON.stringify(report),{mode:0o600});
    await rename(new URL('.last-report.tmp',import.meta.url),reportFile);
    lastReport=report;
    memory.delivered=[...new Set([...memory.delivered,...report.items.flatMap(item=>[identity(item.profile),identity(item.contact)])].filter(Boolean))];
    await saveMemory(memory);
    json(res,200,report);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Неизвестная ошибка поиска.';
    console.error('Search failed:',reason);
    json(res,502,{error:'Поиск не завершился. Причина: '+reason});
  } finally {searchRunning=false;}
});
server.listen(port,'127.0.0.1',() => console.log('Первый вопрос — http://127.0.0.1:'+port));
