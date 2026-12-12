import {collectPublicInstagram,linksIn} from './public-discovery.mjs';
import {identity} from './search-memory.mjs';
import {searchInstagramHashtag} from './instagram-search.mjs';
const platforms = {
  Telegram: ['t.me'],
  Instagram: ['instagram.com'],
  Threads: ['threads.com', 'threads.net'],
  YouTube: ['youtube.com']
};
const day = 86_400_000;
const providerState = {bingUnavailable:null,instagramMetaUnavailable:null};
const telegramDirectories = [
  {topic:/интерьер|ремонт/iu, names:['job_design']},
  {topic:/веб|сайт|tilda/iu, names:['webfrl','uiux_jobs_resumes'], known:['lizaindesign']},
  {topic:/бренд|айдентик/iu, names:['Designs_job']},
  {topic:/инфографик/iu, names:['postavshikitovar','MPdesigns','infografikamptop']}
];
const directoryPattern = /вакансии|биржа|заказы для дизайнеров|каталог дизайнеров|база творческих фрилансеров|база резюме|jobseekers/iu;
const offerPattern = /заказ|услуг|сотрудничеств|прайс|портфолио|консультаци|под ключ|₽|booking|commission/iu;
const normalize = text => text.toLowerCase().replaceAll('ё', 'е');
function decode(text = '') {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (whole, code) => {
    if (code[0] !== '#') return {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '}[code.toLowerCase()];
    const value = /^#x/i.test(code) ? parseInt(code.slice(2),16) : Number(code.slice(1));
    return value <= 0x10ffff ? String.fromCodePoint(value) : whole;
  });
}
const plain = text => decode((text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
const tag = (text, name) => text.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+name+'>','i'))?.[1];
function meta(html, key) {
  for (const [entry] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = Object.fromEntries([...entry.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([,name,a,b]) => [name.toLowerCase(),decode(a ?? b)]));
    if ((attrs.property || attrs.name) === key) return attrs.content || '';
  }
  return '';
}
export function followers(text) {
  const match = text.trim().match(/^(\d[\d ,.\u00a0\u202f]*?)\s*(k|m|тыс\.?|млн\.?)?$/iu);
  if (!match) return null;
  const raw = match[1].replace(/\s/g,'');
  const unit = match[2]?.toLowerCase();
  const value = unit ? Number(raw.replace(',','.')) * (/^m$|млн/i.test(unit) ? 1e6 : 1e3) : Number(raw.replace(/,(?=\d{3}(?:,|$))/g,''));
  return Number.isFinite(value) ? {value, approximate: Boolean(unit)} : null;
}
function countIn(text) {
  const match = text.match(/(\d[\d ,.\u00a0\u202f]*?\s*(?:k|m|тыс\.?|млн\.?)?)\s+(?:followers|subscribers|подписчик[а-я]*)\b/iu)
    || text.match(/(\d[\d ,.]*?\s*(?:тыс\.?|млн\.?)?)\s+подписчик/iu);
  return match ? followers(match[1]) : null;
}
export function withinCap(count, cap=5000) {
  return Boolean(count && (count.approximate ? count.value < cap : count.value <= cap));
}
async function request(url, options = {}) {
  let target = new URL(url);
  for (let redirects=0; redirects<=3; redirects++) {
    const response = await fetch(target, {signal:AbortSignal.timeout(7000),redirect:'manual', ...options});
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Публичный источник вернул перенаправление без адреса.');
      if (redirects===3) throw new Error('Слишком много перенаправлений публичного источника.');
      const next = new URL(location,target);
      if (next.protocol!=='https:' || next.hostname!==target.hostname || next.port) {
        throw new Error('Публичный источник перенаправил на другой домен; переход заблокирован.');
      }
      target=next;
      continue;
    }
    if (!response.ok) throw new Error('Публичный источник вернул HTTP ' + response.status);
    return response.text();
  }
  throw new Error('Не удалось открыть публичную страницу.');
}
function publicUrl(input, source) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!platforms[source].some(domain => url.hostname === domain || url.hostname === 'www.'+domain)) return null;
    url.search = '';
    url.hash = '';
    return url;
  } catch { return null; }
}
async function discover(query, source, allowInstagramApi=false, discovery={}) {
  let instagramProfiles = [];
  if (source === 'Instagram' && allowInstagramApi && !providerState.instagramMetaUnavailable && process.env.META_ACCESS_TOKEN && process.env.META_IG_USER_ID) {
    try { instagramProfiles = await searchInstagramHashtag(query); }
    catch (error) { providerState.instagramMetaUnavailable = error.message; }
  }
  const groups = await Promise.allSettled(platforms[source].map(async domain => {
    const bing = async () => {
      if (providerState.bingUnavailable) throw new Error('Резервный поиск временно отключён после ошибки: '+providerState.bingUnavailable);
      const url = new URL('https://www.bing.com/search');
      url.search = new URLSearchParams({format:'rss',q:'site:'+domain+' '+query});
      try {
        const xml = await request(url);
        if (!/<rss[\s>]/i.test(xml)) throw new Error('Поисковый индекс недоступен');
        return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(([,item]) => publicUrl(plain(tag(item,'link')),source)).filter(Boolean);
      } catch (error) {
        providerState.bingUnavailable = error.message;
        throw error;
      }
    };
    return bing();
  }));
  const indexed = [...instagramProfiles,...groups.flatMap(group => group.status === 'fulfilled' ? group.value : [])];
  if (source !== 'Telegram') {
    if (groups.every(group => group.status === 'rejected') && !instagramProfiles.length) throw groups.find(group => group.status === 'rejected').reason;
    return indexed;
  }
  const configs = telegramDirectories.filter(config => config.topic.test(query));
  const names = configs.flatMap(config => config.names);
  const pages = await Promise.allSettled(names.map(name => {
    const key=name.toLowerCase()+':'+discovery.round;
    if (!discovery.pages.has(key)) discovery.pages.set(key,(async()=>{
      const before=discovery.cursors[name];
      const html=await request('https://t.me/s/'+name+(before ? '?before='+before : ''));
      const ids=[...html.matchAll(/data-post="[\w]+\/(\d+)"/g)].map(match=>Number(match[1]));
      if(ids.length) discovery.cursors[name]=Math.min(...ids);
      discovery.publicPages.set('https://t.me/s/'+name+(before ? '?before='+before : ''),html);
      return html;
    })());
    return discovery.pages.get(key);
  }));
  const linked = pages.flatMap(result => result.status === 'fulfilled'
    ? [...result.value.matchAll(/href="(https:\/\/t\.me\/(?:s\/)?[a-z][\w]{3,31}(?:\/\d+)?)(?=["?])/gi)].map(([,url]) => url)
    : []);
  const known = configs.flatMap(config => config.known || []).map(handle => 'https://t.me/'+handle);
  if (!known.length && !linked.length && groups.every(group => group.status === 'rejected')) {
    throw new Error('Поисковый индекс недоступен');
  }
  return [...indexed,...known,...linked].map(value => publicUrl(value,source)).filter(url =>
    url && !names.some(name => name.toLowerCase() === telegramHandle(url)?.toLowerCase()));

}
function telegramHandle(url) {
  return url.pathname.match(/^\/(?:s\/)?([a-z][\w]{4,31})(?:\/\d+)?\/?$/i)?.[1];
}
async function telegram(url) {
  const handle = telegramHandle(url);
  if (!handle) return null;
  const profile = 'https://t.me/'+handle;
  const postId = url.pathname.match(/\/(\d+)\/?$/)?.[1];
  const html = await request('https://t.me/s/'+handle+(postId ? '?around='+postId : ''));
  const title = meta(html,'og:title');
  const description = meta(html,'og:description') || meta(html,'description');
  const bio = plain(html.match(/class="tgme_channel_info_description[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]) || description;
  const counter = plain(html.match(/class="counter_value"[^>]*>([^<]+)<\/span>\s*<span class="counter_type"[^>]*>subscribers/i)?.[1]);
  const count = followers(counter) || countIn(description);
  const posts = [];
  for (const [,key,block] of html.matchAll(/data-post="([\w]+\/\d+)"([\s\S]*?)(?=data-post="|$)/gi)) {
    if (!key.toLowerCase().startsWith(handle.toLowerCase()+'/') || block.includes('tgme_widget_message_forwarded_from')) continue;
    const post = plain(block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    if (post) posts.push({post, publication:'https://t.me/'+key});
  }
  if (!posts.length && bio) posts.push({post:bio,publication:profile});
  const route = bio.match(/(?:для (?:заказов|связи|сотрудничества)|(?:по )?(?:вопросам|записи|рекламе|сотрудничеству|заказу|связи)|записаться|пишите|пиши|контакт|заказ)\s*[^@\n]{0,50}(?<![\w.])@([a-z][\w]{4,31})(?![\w.]|\.[a-z])/iu)?.[1];
  const ig=(bio+' '+posts.map(item=>item.post).join(' ')).match(/https:\/\/(?:www\.)?instagram\.com\/[\w.]+/i)?.[0];
  return {name:title,profile,bio,count,publicLinks:linksIn(html).filter(link=>!link.includes('t.me/')).slice(0,100),posts:postId ? posts.filter(item => item.publication.endsWith('/'+postId)) : posts.reverse(),channels:{...(route && route.toLowerCase() !== handle.toLowerCase() ? {Telegram:'https://t.me/'+route} : {}),...(ig ? {Instagram:ig} : {})}};
}
function threadsTarget(url) {
  return url.pathname.match(/^\/@([\w.]{1,30})\/post\/([\w-]+)\/?$/i);
}
async function threads(url) {
  const target = threadsTarget(url);
  if (!target) return null;
  const [,handle,id] = target;
  const profile = 'https://www.threads.com/@'+handle;
  const publication = profile+'/post/'+id;
  const html = await request(publication);
  const post = meta(html,'og:description');
  if (!post || /^(?:threads|log in)[.!]?$/i.test(post)) throw new Error('Текст публикации скрыт');
  let bio = '';
  try { bio = meta(await request(profile),'og:description'); } catch { /* Публикация может содержать услугу. */ }
  const instagram = (bio+' '+post).match(/https:\/\/(?:www\.)?instagram\.com\/[\w.]+/i)?.[0];
  return {name:handle,profile,bio,posts:[{post,publication}],channels:instagram ? {Instagram:instagram} : {}};
}
function instagramTarget(url) {
  return url.pathname.match(/^\/(?:([\w.]{1,30})\/)?(p|reel|tv)\/([\w-]+)\/?$/i) ||
    url.pathname.match(/^\/([\w.]{1,30})\/?$/i);
}
function instagramProfileUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let url;
  if (/^@?[\w.]{1,30}$/.test(raw)) url = new URL('https://www.instagram.com/'+raw.replace(/^@/,'')+'/');
  else url = publicUrl(raw,'Instagram');
  if (!url || !/^\/[\w.]{1,30}\/?$/.test(url.pathname) ||
      /^(?:p|reel|reels|tv|explore|accounts|stories)$/i.test(url.pathname.split('/')[1])) return null;
  url.pathname = '/'+url.pathname.split('/')[1]+'/';
  return url;
}
async function instagram(url, {keyless=false}={}) {
  const target = instagramTarget(url);
  if (!target) return null;
  let [,handle,type,id] = target;
  if (!type && /^(?:p|reel|reels|tv|explore|accounts|stories)$/i.test(handle)) return null;
  const origin = 'https://www.instagram.com';
  const posts = [];
  if (id) {
    const publication = origin+'/'+type+'/'+id+'/';
    const html = await request(publication);
    const description = meta(html,'og:description');
    const author = meta(html,'og:title').match(/\(@([\w.]+)\)/)?.[1] ||
      description.match(/\b([\w.]+) on [^:]+:/i)?.[1];
    if (!author || (handle && handle.toLowerCase() !== author.toLowerCase())) return null;
    handle = author;
    const post = description.match(/:\s*["“]([\s\S]+)["”]\s*\.?$/)?.[1];
    if (post) posts.push({post,publication});
  }
  const profile = origin+'/'+handle+'/';
  let bio = '';
  let count;
  if (!keyless && process.env.META_ACCESS_TOKEN && /^\d+$/.test(process.env.META_IG_USER_ID || '')) {
    const api = new URL('https://graph.facebook.com/'+(process.env.META_GRAPH_VERSION || 'v27.0')+'/'+process.env.META_IG_USER_ID);
    api.searchParams.set('fields','business_discovery.username('+handle+'){name,biography,followers_count,media.limit(12){caption,permalink}}');
    const data = JSON.parse(await request(api,{headers:{Authorization:'Bearer '+process.env.META_ACCESS_TOKEN}})).business_discovery;
    if (data) {
      bio = data.biography || '';
      count = followers(String(data.followers_count ?? ''));
      for (const media of data.media?.data || []) {
        const link = publicUrl(media.permalink,'Instagram');
        if (link && instagramTarget(link)?.[3] && media.caption) posts.push({post:media.caption,publication:link.href});
      }
      if (!posts.length && bio) posts.push({post:bio,publication:profile});
      return {name:data.name || handle,profile,count,bio,posts,channels:{Instagram:profile}};
    }
  }
  const html = await request(profile);
  const description = meta(html,'og:description');
  if (!description) throw new Error('Instagram скрыл данные профиля');
  count = countIn(description);
  bio = description.split(/photos and videos from[^:]*:/i)[1] || description;
  if (!posts.length && bio) posts.push({post:bio,publication:profile});
  return {name:handle,profile,bio,count,posts,channels:{Instagram:profile}};
}
async function youtubeApi(resource, params) {
  const url = new URL('https://www.googleapis.com/youtube/v3/'+resource);
  url.search = new URLSearchParams({...params,key:process.env.YOUTUBE_API_KEY});
  return JSON.parse(await request(url));
}
async function youtube(query, cutoff) {
  const recent = await youtubeApi('search',{part:'snippet',type:'video',maxResults:'8',q:query,publishedAfter:new Date(cutoff).toISOString()});
  const ids = [...new Set((recent.items || []).map(x => x.snippet.channelId))].filter(Boolean);
  if (!ids.length) return [];
  const channels = await youtubeApi('channels',{part:'snippet,contentDetails',id:ids.join(',')});
  return await Promise.allSettled((channels.items || []).map(async channel => {
    const playlistId = channel.contentDetails?.relatedPlaylists?.uploads;
    if (!playlistId) return null;
    let token = '';
    let oldest = Infinity;
    let uploads = 0;
    for (let page = 0; page < 4; page++) {
      const feed = await youtubeApi('playlistItems',{part:'contentDetails',playlistId,maxResults:'50',...(token ? {pageToken:token} : {})});
      for (const item of feed.items || []) {
        const stamp = Date.parse(item.contentDetails?.videoPublishedAt);
        if (!Number.isFinite(stamp) || stamp < cutoff) return null;
        oldest = Math.min(oldest,stamp);
        uploads++;
      }
      token = feed.nextPageToken || '';
      if (!token) break;
    }
    if (token || !uploads || oldest > Date.now()) return null;
    const profile = 'https://www.youtube.com/channel/'+channel.id;
    const posts = recent.items.filter(item => item.snippet.channelId === channel.id && /^[\w-]{11}$/.test(item.id.videoId)).map(item => ({
      post:decode(item.snippet.title)+'. '+decode(item.snippet.description),
      publication:'https://www.youtube.com/watch?v='+item.id.videoId
    }));
    const bio = channel.snippet.description || '';
    const contact = bio.match(/https:\/\/t\.me\/[a-z][\w]{3,31}/i)?.[0];
    const ig = bio.match(/https:\/\/(?:www\.)?instagram\.com\/[\w.]+/i)?.[0];
    return {name:channel.snippet.title,profile,bio,posts,oldest:new Date(oldest).toISOString(),channels:{...(contact ? {Telegram:contact} : {}),...(ig ? {Instagram:ig} : {})}};
  }));
}
function matches(query, text) {
  const value = normalize(text);
  return normalize(query).split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2)
    .some(word => value.includes(word.length > 5 ? word.slice(0,-2) : word));
}
function makeCard(profile, source, query, channels, rejected={}) {
  const reject = reason => { rejected[reason]=(rejected[reason] || 0)+1; return null; };
  if (!profile?.name || !profile.posts.length) return reject('Нет открытого описания или публикаций');
  if (directoryPattern.test(profile.name)) return reject('Каталог или биржа вместо специалиста');
  if (['Instagram','Telegram'].includes(source) && profile.count && !withinCap(profile.count,source === 'Instagram' ? 30000 : 5000)) return reject('Больше лимита подписчиков');
  const matched = /^https:/i.test(query) ? profile.posts[0] : profile.posts.find(item => matches(query,item.post));
  const publication = matched || (matches(query,profile.bio+' '+profile.name) ? profile.posts[0] : null);
  const service = [profile.bio,...profile.posts.map(item => item.post)].find(value => offerPattern.test(value));
  // Search results are already scoped to the user's niche. Requiring a literal
  // sales keyword here discarded most real experts who describe their work
  // without saying "услуги", "заказ" or "прайс" in every public post.
  if (!publication) return reject('Не соответствует теме запроса');
  const contacts = {};
  for (const value of channels) {
    const address = profile.channels[value];
    if (!address) continue;
    if (value === 'Instagram') {
      if (profile.count && !withinCap(profile.count,source === 'Instagram' ? 30000 : 5000)) continue;
      try {
        const url = new URL(address);
        if (url.protocol !== 'https:' || !['instagram.com','www.instagram.com'].includes(url.hostname) ||
            !/^\/[\w.]{1,30}\/?$/.test(url.pathname)) continue;
      } catch { continue; }
    }
    if (value === 'Telegram') {
      const username = address.match(/^https:\/\/t\.me\/([a-z][\w]{4,31})\/?$/i)?.[1];
      if (!username || /bot$/i.test(username)) continue;
    }
    contacts[value] = address;
  }
  if (!Object.keys(contacts).length) return reject('Нет подходящего контакта');
  const channel = contacts.Telegram ? 'Telegram' : 'Instagram';
  const text = publication.post.replace(/https?:\/\/\S+/g,'').replace(/\s+/g,' ').trim();
  const first = text.split(/(?<=[.!?])\s/)[0];
  const detail = first.length > 110 ? first.slice(0,111).replace(/\s+\S*$/,'')+'…' : first;
  if (!detail) return reject('Публикация без текста');
  const directInstagramProfile = source === 'Instagram' && instagramProfileUrl(query)?.href === new URL(profile.profile).href;
  const reference = directInstagramProfile ? 'ваш профиль' : /\/reels?\//i.test(publication.publication)
    ? 'ваш Reels про «'+detail+'»' : 'вашу публикацию про «'+detail+'»';
  const question = 'Здравствуйте, давайте раскрутим вас через рилс? Могу сделать для вас 1 пробный рилс, чтобы вы посмотрели, что по конверсии и монтажу в целом.';
  const reviewRequired = source !== channel || !profile.count || !service;
  return {name:profile.name,niche:directInstagramProfile ? 'Instagram-профиль' : /^https:/i.test(query) ? 'Проверка ссылки' : query,source,profile:profile.profile,post:publication.post.slice(0,300),
    publication:publication.publication,service:service
      ? service.replace(/\s+/g,' ').trim().slice(0,220)
      : 'Публикация соответствует запросу «'+query+'»; предложение услуги в профиле не подтверждено.',
    followers:profile.count?.value,approximate:profile.count?.approximate,oldest:profile.oldest,reviewRequired,
    channel,contact:contacts[channel],contacts,question};
}
export function instagramCandidate(value, query, reason) {
  const url = instagramProfileUrl(value);
  if (!url) return null;
  return {name:url.pathname.split('/')[1],niche:query,source:'Instagram',profile:url.href,
    post:'Профиль найден по поисковому запросу. Содержание и услуга пока не проверены.',
    publication:url.href,service:'Проверь нишу, платную услугу и аудиторию до 30 000 подписчиков.',
    reviewRequired:true,reviewReason:reason,channel:'Instagram',contact:url.href,
    contacts:{Instagram:url.href},question:'Здравствуйте, давайте раскрутим вас через рилс? Могу сделать для вас 1 пробный рилс, чтобы вы посмотрели, что по конверсии и монтажу в целом.'};
}
async function searchRound({queries,sources,channels,days,instagramProfiles=[],instagramApi=false,inspections=new Map(),discovery,excluded=new Set()}) {
  const limit = Date.now()-days*day;
  const linkedInstagram = new Map();
  const output = await Promise.all(sources.map(async source => {
    if (source === 'YouTube' && (discovery.keyless || !process.env.YOUTUBE_API_KEY)) {
      return {source,items:[],found:0,unavailable:true,note:discovery.keyless ? 'В режиме без ключей YouTube отключён: дату первого видео подтвердить нельзя.' : 'Для проверки даты первого видео нужен YOUTUBE_API_KEY.'};
    }
    let found = 0;
    let previouslySeen=0;
    let failures = 0;
    const errors = new Set();
    const failureReasons = {};
    const recordFailure = reason => {
      const message=String(reason instanceof Error ? reason.message : reason || 'Неизвестная ошибка');
      const cause=reason instanceof Error ? (reason.cause?.code || reason.cause?.message) : '';
      const label = String(message+(cause && !message.includes(String(cause)) ? ' ('+cause+')' : ''))
        .replace(/\s+/g,' ').trim().slice(0,180) || 'Неизвестная ошибка';
      failureReasons[label]=(failureReasons[label] || 0)+1;
      errors.add(label);
    };
    const items = [];
    const rejected = {};
    for (const query of queries) {
      try {
        let checked;
        const isLink = /^https?:/i.test(query);
        if (source === 'YouTube') {
          if (isLink) continue;
          checked = await youtube(query,limit);
        } else {
          const direct = isLink ? publicUrl(query,source) : null;
          if (isLink && !direct) continue;
          const links = direct ? [direct] : await discover(query,source,instagramApi && !discovery.keyless,discovery);
          const adapter = {Telegram:telegram,Instagram:url=>instagram(url,{keyless:discovery.keyless}),Threads:threads}[source];
          const identified = links.filter(source === 'Telegram' ? telegramHandle : source === 'Threads' ? threadsTarget : instagramTarget);
          const keyFor = url => source === 'Telegram' ? telegramHandle(url).toLowerCase() : url.pathname.toLowerCase();
          const fresh = identified.filter(url=>{
            const canonical=source==='Telegram' ? 'https://t.me/'+telegramHandle(url) : url.href;
            if(!direct && excluded.has(identity(canonical))) {previouslySeen++;return false;}
            return true;
          });
          const unique = [...new Map(fresh.map(url => [keyFor(url),url])).entries()]
            .sort(([a],[b])=>Number(inspections.has(source+':'+a))-Number(inspections.has(source+':'+b)))
            .slice(0,source === 'Telegram' ? 40 : 20);
          checked = await Promise.allSettled(unique.map(([key,url]) => {
            const id = source+':'+key;
            if (!inspections.has(id)) inspections.set(id,discovery.inspect(id,()=>adapter(url)));
            return inspections.get(id).catch(error => {
              if (source !== 'Instagram' || !channels.includes('Instagram')) throw error;
              const candidate=instagramCandidate(url.href,query,error.message);
              if (candidate) items.push(candidate);
              throw error;
            });
          }));
        }
        found += checked.length;
        for (const result of checked) if (result.status === 'rejected') {
          failures++;
          recordFailure(result.reason);
        }
        for (const result of checked) {
          if (result.status !== 'fulfilled') continue;
          const linked=result.value?.channels?.Instagram;
          if (linked && source !== 'Instagram') linkedInstagram.set(linked,{query,origin:result.value.profile});
          const item = makeCard(result.value,source,query,channels,rejected);
          if (item) items.push(item);
        }
      } catch (error) {
        failures++;
        recordFailure(error);
      }
    }
    if (source === 'Instagram' && instagramProfiles.length) {
      const parsedProfiles = instagramProfiles.map(value => instagramProfileUrl(value)).filter(Boolean);
      const uniqueProfiles = [...new Map(parsedProfiles.map(url => [url.pathname.toLowerCase(),url])).values()].slice(0,50);
      const invalidProfiles = instagramProfiles.length - parsedProfiles.length;
      if (invalidProfiles) errors.add(invalidProfiles+' строк не распознаны как Instagram-профили.');
      const checkedProfiles = await Promise.allSettled(uniqueProfiles.map(url => {
        const id = source+':'+url.pathname.toLowerCase();
        if (!inspections.has(id)) inspections.set(id,discovery.inspect(id,()=>instagram(url,{keyless:discovery.keyless})));
        return inspections.get(id);
      }));
      found += checkedProfiles.length;
      for (const result of checkedProfiles) if (result.status === 'rejected') {
        failures++;
        recordFailure(result.reason);
      }
      for (let index = 0; index < checkedProfiles.length; index++) {
        const result = checkedProfiles[index];
        if (result.status !== 'fulfilled') {
          if (channels.includes('Instagram')) {
            const candidate=instagramCandidate(uniqueProfiles[index].href,'Добавлен вручную',result.reason?.message);
            if(candidate) items.push(candidate);
          }
          continue;
        }
        const item = makeCard(result.value,source,uniqueProfiles[index].href,channels,rejected);
        if (item) items.push(item);
      }
    }
    const note = failures ? [...errors,'Часть запросов или публичных страниц недоступна.'].join(' ') :
      found ? '' : source === 'Instagram'
        ? 'Публичный поисковый индекс не выдал ссылки Instagram. Попробуй другие запросы или ручной поиск в Instagram.'
        : 'Подходящих ссылок нет.';
    const unique = [...new Map(items.reverse().map(item => [item.profile.toLowerCase(),item])).values()].reverse();
    const topFailureReasons=Object.entries(failureReasons).sort((a,b)=>b[1]-a[1]).slice(0,5)
      .map(([reason,count])=>({reason,count}));
    const sourceNote = source === 'Instagram' && providerState.instagramMetaUnavailable
      ? [note,providerState.instagramMetaUnavailable].filter(Boolean).join(' ') : note;
    return {source,found,previouslySeen,items:unique,note:sourceNote,failureReasons:topFailureReasons,unavailable:found===0 && failures>=queries.length,rejected:{...rejected, ...(failures ? {"Источник недоступен":failures} : {})}};
  }));
  if (sources.includes('Instagram') && channels.includes('Instagram')) {
    const group=output.find(result=>result.source==='Instagram');
    for (const [link,context] of [...linkedInstagram].slice(0,50)) {
      const candidate=instagramCandidate(link,context.query,'Ссылка из публичного профиля '+context.origin+'. Проверь нишу и число подписчиков.');
      if(candidate && !group.items.some(item=>item.profile.toLowerCase()===candidate.profile.toLowerCase())) { group.items.push(candidate); group.found++; }
    }
  }
  const candidates = [...new Map(output.flatMap(result => result.items).map(item => [item.profile.toLowerCase(),item])).values()]
    .sort((a,b)=>Number(Boolean(a.reviewRequired))-Number(Boolean(b.reviewRequired)));
  const items = candidates.slice(0,50);
  return {items, sources:output.map(({source,found,previouslySeen,note,rejected,failureReasons,unavailable}) => ({source,found,previouslySeen,note,rejected,failureReasons,unavailable,
    matched:items.filter(item => item.source === source && !item.reviewRequired).length,
    manualReview:items.filter(item => item.source === source && item.reviewRequired).length}))};
}

export async function search(options, runRound=searchRound) {
  providerState.bingUnavailable = null;
  providerState.instagramMetaUnavailable = null;
  const items=[]; const reviewItems=[]; const identities=new Set(); const sources=new Map();
  const suffixes=['',' портфолио заказать',' Москва Санкт-Петербург',' онлайн консультация регион'];
  const excluded=new Set((options.memory?.delivered || []).map(identity));
  const discovery={keyless:options.keyless===true,cursors:options.memory?.cursors || {},pages:new Map(),publicPages:new Map(),round:0};
  const unavailable = new Set();
  const inspections=new Map();
  const profileCache=options.memory ? (options.memory.profiles ||= {}) : {};
  discovery.inspect=async(id,fetchProfile)=>{
    const cached=profileCache[id];
    const ttl=cached?.error ? 10*60*1000 : day;
    if(cached && Date.now()-cached.at<ttl){
      if(cached.error)throw new Error(cached.error);
      return cached.value;
    }
    try {const value=await fetchProfile();profileCache[id]={at:Date.now(),value};return value;}
    catch(error){profileCache[id]={at:Date.now(),error:error.message};throw error;}
    finally {
      const entries=Object.entries(profileCache);
      if(entries.length>5000) for(const [key] of entries.sort((a,b)=>a[1].at-b[1].at).slice(0,entries.length-5000))delete profileCache[key];
    }
  };
  let duplicates=0, rounds=0;
  for (const suffix of suffixes) {
    const queries=options.queries.filter(q=>!suffix || !/^https?:/i.test(q)).map(q=>q+suffix);
    if(!queries.length) break;
    const activeSources=options.sources.filter(source=>!unavailable.has(source));
    if(!activeSources.length) break;
    const result=await runRound({...options,inspections,excluded,discovery,sources:activeSources,queries,instagramProfiles:rounds ? [] : options.instagramProfiles,instagramApi:rounds===0});
    rounds++; discovery.round=rounds;
    for(const entry of result.sources){
      const previous=sources.get(entry.source) || {source:entry.source,found:0,rejected:{},notes:[],unavailable:false,failureReasons:{},manualReview:0};
      previous.found+=entry.found;
      previous.previouslySeen=(previous.previouslySeen || 0)+(entry.previouslySeen || 0);
      if(entry.note && !previous.notes.includes(entry.note)) previous.notes.push(entry.note);
      previous.unavailable ||= Boolean(entry.unavailable);
      previous.manualReview+=entry.manualReview || 0;
      for(const {reason,count} of entry.failureReasons || []) previous.failureReasons[reason]=(previous.failureReasons[reason] || 0)+count;
      for(const [reason,count] of Object.entries(entry.rejected || {}))previous.rejected[reason]=(previous.rejected[reason] || 0)+count;
      if(entry.unavailable) unavailable.add(entry.source);
      sources.set(entry.source,previous);
    }
    for(const item of result.items){
      const keys=[item.profile,item.contact].filter(Boolean).map(x=>x.toLowerCase().replace(/\/$/,''));
      if(keys.some(key=>identities.has(key) || excluded.has(identity(key)))){duplicates++;continue;}
      if(!item.reviewRequired && items.length>=50)continue;
      if(item.reviewRequired && reviewItems.length>=100)continue;
      keys.forEach(key=>identities.add(key));
      (item.reviewRequired ? reviewItems : items).push(item);
    }
    if(items.length>=50)break;
  }
  let publicDiscovery=null;
  if(options.sources.includes('Instagram') && options.channels.includes('Instagram')){
    const pages=[...Object.values(profileCache).filter(record=>record.value).map(record=>({origin:record.value.profile,text:JSON.stringify(record.value)})),
      ...[...discovery.publicPages].flatMap(([origin,text])=>{
        const blocks=[...text.matchAll(/data-post="([\w]+\/\d+)"([\s\S]*?)(?=data-post="|$)/g)];
        return blocks.length ? blocks.map(([,post,text])=>({origin:'https://t.me/'+post,text})) : [{origin,text}];
      })];
    const collected=await collectPublicInstagram({pages,queries:options.queries,excluded,identity,fetchText:request});
    publicDiscovery=collected.diagnostics;
    let cursor=0;
    await Promise.all(Array.from({length:3},async()=>{
      while(cursor<Math.min(50,collected.candidates.length)){
        const candidate=collected.candidates[cursor++];
        if(identities.has(identity(candidate.url))||excluded.has(identity(candidate.url)))continue;
        let card;
        try {
          const profile=await discovery.inspect('Instagram:'+new URL(candidate.url).pathname.toLowerCase(),()=>instagram(new URL(candidate.url),{keyless:discovery.keyless}));
          if(profile?.count && !withinCap(profile.count,30000)){publicDiscovery.overCap=(publicDiscovery.overCap||0)+1;continue;}
          card=makeCard(profile,'Instagram',candidate.niche,options.channels);
        }catch(error){publicDiscovery.profileErrors=(publicDiscovery.profileErrors||0)+1;}
        if(!card){card=instagramCandidate(candidate.url,'Ниша требует проверки','Ссылка опубликована на '+candidate.origin+'. Проверь нишу, услугу и число подписчиков.');}
        if(!card)continue;
        card.discoveryOrigin=candidate.origin;
        // A public backlink proves the address, but not the niche or audience.
        const key=identity(card.profile);
        if(excluded.has(key)||identities.has(key)||identities.has(card.profile.toLowerCase().replace(/\/$/,'')))continue;
        identities.add(key);
        (card.reviewRequired ? reviewItems : items).push(card);
      }
    }));
  }
  items.splice(50);
  const finalReviewItems=reviewItems.slice(0,Math.max(0,50-items.length));
  const allItems=[...items,...finalReviewItems];
  const reviewCount=finalReviewItems.length;
  const stopReason=items.length>=50?'Набрано 50 профилей с подтверждённым лимитом':allItems.length>=50
    ? 'Набрано '+allItems.length+' кандидатов: '+items.length+' подтверждены, '+reviewCount+' требуют ручной проверки аудитории'
    : 'Завершено раундов: '+rounds+'. Из доступных запросов подтверждено '+items.length+', для ручной проверки '+reviewCount+'.';
  return {items:allItems,publicDiscovery,rounds,duplicates,stopReason,verified:items.length,manualReview:reviewCount,
    sources:[...sources.values()].map(({notes,failureReasons,...s})=>({...s,note:notes.filter(note=>!(s.found && /Поисковый индекс не выдал публичные ссылки Instagram|Подходящих ссылок нет\./.test(note))).join(' '),failureReasons:Object.entries(failureReasons).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([reason,count])=>({reason,count})),matched:items.filter(i=>i.source===s.source).length,manualReview:finalReviewItems.filter(i=>i.source===s.source).length}))};
}

export async function verifyQueuedProspect(item){
  const query=item.searchQuery || item.niche;
  if(!query || /требует проверки|не подтверждена/i.test(query))throw Error('Нужно вручную подтвердить нишу.');
  const source=item.source;
  const url=publicUrl(item.profile,source);
  if(!url)throw Error('Некорректная ссылка.');
  const adapter={Instagram:url=>instagram(url,{keyless:true}),Telegram:telegram,Threads:threads}[source];
  if(!adapter)throw Error('Для этого источника нужна ручная проверка.');
  const profile=await adapter(url);
  const rejected={};const card=makeCard(profile,source,query,['Telegram','Instagram'],rejected);
  if(!card || card.reviewRequired)throw Error(Object.keys(rejected).join(', ') || 'Не удалось подтвердить аудиторию или контакт.');
  return card;
}
