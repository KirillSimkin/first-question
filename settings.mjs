import {readFile,writeFile,rename,chmod} from 'node:fs/promises';
import {yandexSearch} from './yandex.mjs';
import {randomUUID} from 'node:crypto';

const file = new URL('./.keys.json',import.meta.url);
const fields = {yandex:'YANDEX_SEARCH_API_KEY',youtube:'YOUTUBE_API_KEY',folderId:'YANDEX_FOLDER_ID',instagramToken:'META_ACCESS_TOKEN',instagramUserId:'META_IG_USER_ID'};
let saved = {};
try {
  saved = JSON.parse(await readFile(file,'utf8'));
  await chmod(file,0o600);
} catch (error) {
  if (error.code !== 'ENOENT') throw new Error('Не удалось прочитать сохранённые ключи.');
}
for (const [service,name] of Object.entries(fields)) {
  if (typeof saved[service] === 'string') process.env[name] = saved[service];
}
let writes = Promise.resolve();
export function status() {
  return {yandex:Boolean(process.env.YANDEX_SEARCH_API_KEY),youtube:Boolean(process.env.YOUTUBE_API_KEY),folderId:process.env.YANDEX_FOLDER_ID || '',instagram:Boolean(process.env.META_ACCESS_TOKEN && process.env.META_IG_USER_ID),instagramUserId:process.env.META_IG_USER_ID || ''};
}
export function save(service,key,folderId,extra={}) {
  const operation = writes.then(async () => {
    const changes = service === 'instagram'
      ? {instagramToken:key,instagramUserId:extra.instagramUserId || ''}
      : {[service]:key,...(service === 'yandex' ? {folderId:folderId || ''} : {})};
    const next = {...saved,...changes};
    const temp = new URL('./.keys-'+randomUUID()+'.tmp',import.meta.url);
    await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});
    await rename(temp,file);
    saved = next;
    for (const [field,value] of Object.entries(changes)) process.env[fields[field]] = value;
  });
  writes = operation.catch(() => {});
  return operation;
}
export async function check(service,provided,folderId) {
  if (service === 'instagram') {
    const token = provided || process.env.META_ACCESS_TOKEN;
    const userId = folderId || process.env.META_IG_USER_ID;
    if (!token || !userId) return {ok:false,message:'Добавь токен Meta и ID Instagram Professional аккаунта.'};
    try {
      const url = new URL('https://graph.facebook.com/'+(process.env.META_GRAPH_VERSION || 'v27.0')+'/'+encodeURIComponent(userId));
      url.searchParams.set('fields','id,username');
      const response = await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000),redirect:'error'});
      const data = await response.json().catch(() => null);
      if (response.ok && data?.id) return {ok:true,message:'Подключение работает'+(data.username?' (@'+data.username+')':'')+'. Поиск по хэштегам доступен только при одобрении Meta Instagram Public Content Access.'};
      const error = data?.error?.message || 'HTTP '+response.status;
      return {ok:false,message:'Meta отклонила подключение: '+String(error).slice(0,200)};
    } catch { return {ok:false,message:'Не удалось связаться с Meta. Проверь интернет и повтори.'}; }
  }
  const key = provided || process.env[fields[service]];
  if (!key) return {ok:false,message:'Сначала вставь ключ.'};
  if (service === 'yandex') {
    try {
      await yandexSearch('дизайн',{key,folderId:folderId || process.env.YANDEX_FOLDER_ID});
      return {ok:true,message:'Подключение работает.'};
    } catch (error) { return {ok:false,message:error.message}; }
  }
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.search = new URLSearchParams({part:'id',id:'UC_x5XG1OV2P6uZZ5FSM9Ttw',key});
  const headers = {};
  try {
    const response = await fetch(url,{headers,signal:AbortSignal.timeout(10000),redirect:'error'});
    const data = await response.json().catch(() => null);
    if (response.ok && data && Array.isArray(data.items)) {
      return {ok:true,message:'Подключение работает.'};
    }
    const reason = data?.error?.errors?.[0]?.reason;
    let message = 'Сервис вернул ошибку HTTP '+response.status+'.';
    if (response.status === 401 || response.status === 422 || response.status === 400) message = 'Сервис отклонил ключ. Проверь, что он скопирован полностью.';
    if (response.status === 403) message = 'Доступ закрыт. Проверь включение YouTube Data API v3 и ограничения ключа.';
    if (response.status === 429 || reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') message = 'Лимит запросов исчерпан. Проверь квоту в кабинете сервиса.';
    return {ok:false,message};
  } catch {
    return {ok:false,message:'Не удалось связаться с сервисом. Проверь интернет и повтори.'};
  }
}
