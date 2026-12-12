import {readFile,writeFile,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const ledgerFile = new URL('./.instagram-hashtags.json',import.meta.url);
const week = 7 * 86_400_000;
const appWeeklyLimit = 25; // Keep a margin under Meta's 30 unique hashtags / 7 days limit.
let ledger = [];
try { ledger = JSON.parse(await readFile(ledgerFile,'utf8')); if (!Array.isArray(ledger)) ledger=[]; }
catch (error) { if (error.code !== 'ENOENT') console.error('Instagram hashtag ledger is unreadable.'); }
let queue = Promise.resolve();
const knownIds = new Map();

function hashtag(query) {
  return String(query).normalize('NFC').replace(/^\s*#/,'').replace(/[^\p{L}\p{N}_]/gu,'').slice(0,30);
}
async function persistLedger() {
  const tmp = new URL('./.instagram-hashtags-'+randomUUID()+'.tmp',import.meta.url);
  await writeFile(tmp,JSON.stringify(ledger),{mode:0o600,flag:'wx'});
  await rename(tmp,ledgerFile);
}
async function consumeHashtag(tag) {
  const operation = queue.then(async () => {
    const now = Date.now();
    ledger = ledger.filter(entry => now-entry.at < week);
    const existing = ledger.some(entry => entry.tag === tag);
    if (!existing && new Set(ledger.map(entry => entry.tag)).size >= appWeeklyLimit) {
      throw new Error('Встроенный поиск Instagram исчерпал недельный лимит приложения: до 25 новых хэштегов за 7 дней. Остальные ниши проверены обычным поиском.');
    }
    if (!existing) { ledger.push({tag,at:now}); await persistLedger(); }
  });
  queue = operation.catch(() => {});
  return operation;
}
async function graph(path,params) {
  const url = new URL('https://graph.facebook.com/'+(process.env.META_GRAPH_VERSION || 'v27.0')+'/'+path);
  for (const [key,value] of Object.entries(params)) url.searchParams.set(key,String(value));
  const response = await fetch(url,{headers:{Authorization:'Bearer '+process.env.META_ACCESS_TOKEN},signal:AbortSignal.timeout(12000),redirect:'error'});
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const message = data?.error?.message || 'HTTP '+response.status;
    const error = new Error('Instagram Graph API: '+String(message).slice(0,180));
    error.status=response.status;
    throw error;
  }
  return data;
}
export async function searchInstagramHashtag(query) {
  if (!process.env.META_ACCESS_TOKEN || !/^\d+$/.test(process.env.META_IG_USER_ID || '')) return [];
  const tag = hashtag(query);
  if (tag.length < 2) return [];
  await consumeHashtag(tag);
  let hashtagId = knownIds.get(tag);
  if (!hashtagId) {
    const result = await graph('ig_hashtag_search',{user_id:process.env.META_IG_USER_ID,q:tag});
    hashtagId = result.data?.[0]?.id;
    if (!hashtagId) return [];
    knownIds.set(tag,hashtagId);
  }
  // Recent media is more likely to surface smaller, actively posting creators than top-ranked posts.
  const media = await graph(hashtagId+'/recent_media',{
    user_id:process.env.META_IG_USER_ID,
    fields:'id,caption,media_type,permalink,timestamp,username',
    limit:50
  });
  const users = [...new Set((media.data || []).map(item => item.username)
    .filter(value => typeof value === 'string' && /^[\w.]{1,30}$/.test(value)))];
  await delay(250);
  return users.map(username => new URL('https://www.instagram.com/'+username+'/'));
}
