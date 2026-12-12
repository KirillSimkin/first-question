// Only public, explicitly linked pages on these portfolio hosts are fetched.
const hosts=['taplink.cc','taplink.ru','mssg.me','behance.net','dribbble.com','dprofile.ru','tilda.ws','teletype.in'];
export function linksIn(text='') {
  const decoded=text.replace(/&amp;/g,'&').replace(/\\\//g,'/').replace(/&#(?:x2f|47);/gi,'/');
  return [...new Set((decoded.match(/https:\/\/[^\s<>"'\\]+/gi)||[]).map(s=>s.replace(/[),.;]+$/,'')))];
}
export function instagramLinks(text){
 return [...new Set(linksIn(text).flatMap(value=>{
  try {const u=new URL(value);const name=u.pathname.match(/^\/([\w.]{1,30})\/?$/)?.[1];
   if(!['instagram.com','www.instagram.com'].includes(u.hostname)||u.port||u.username||u.password||!name||/^(p|reels?|tv|explore|accounts|stories|direct|about|developer|legal)$/i.test(name))return [];
   return ['https://www.instagram.com/'+name.toLowerCase()+'/'];
  }catch{return [];}
 }))];
}
export function portfolioUrl(value){
 try {const u=new URL(value);if(u.protocol!=='https:'||u.port||u.username||u.password)return null;
 if(!hosts.some(host=>u.hostname===host||u.hostname==='www.'+host||(host==='tilda.ws'&&u.hostname.endsWith('.tilda.ws'))))return null;
 if(u.pathname==='/'&&!u.hostname.endsWith('.tilda.ws'))return null;
 u.hash='';u.search='';return u.href;
 }catch{return null;}
}
export async function collectPublicInstagram({pages,queries,excluded,identity,fetchText}){
 const candidates=new Map(),portfolios=new Map();const failures={};let inspected=0;
 function harvest(text,origin,niche){
  for(const url of instagramLinks(text))if(!excluded.has(identity(url))&&!candidates.has(url))candidates.set(url,{url,origin,niche});
  for(const link of linksIn(text)){const url=portfolioUrl(link);if(url&&!portfolios.has(url))portfolios.set(url,{origin,niche});}
 }
 for(const page of pages){
  if(excluded.has(identity(page.origin)))continue;
  const text=page.text || '';
  const niche=queries.find(q=>q.split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>3).some(w=>text.toLowerCase().includes(w.toLowerCase().slice(0,-1))));
  if(niche)harvest(text,page.origin,niche);
 }
 const pending=[...portfolios].slice(0,40);
 let cursor=0;
 await Promise.all(Array.from({length:3},async()=>{
  while(cursor<pending.length){const [url,context]=pending[cursor++];inspected++;
   try {harvest(await fetchText(url),url,context.niche);}catch(error){const reason=error.message;failures[reason]=(failures[reason]||0)+1;}
  }
 }));
 return {candidates:[...candidates.values()].slice(0,100),diagnostics:{pages:pages.length,portfolios:inspected,instagramLinks:candidates.size,failures}};
}
