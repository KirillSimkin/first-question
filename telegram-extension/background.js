const base='http://127.0.0.1:4173';
async function request(path,data,key){const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},body:JSON.stringify(data)});if(!r.ok)throw Error('Приложение недоступно или подключение отозвано.');return r.json();}
chrome.runtime.onMessage.addListener((data,sender,reply)=>{
 (async()=>{
  const url=new URL(sender.url||'https://invalid.invalid');
  if(data.action==='pair' && url.origin===base && /^[a-f0-9]{64}$/.test(data.key||'')){await chrome.storage.local.set({key:data.key});return {ok:true};}
  if(url.origin===base && data.action==='ig-prepare-draft'){
    let profile;try{profile=new URL(data.profile);}catch{throw Error('Ссылка на Instagram-профиль некорректна.');}
    const username=profile.pathname.match(/^\/([\w.]{1,30})\/?$/)?.[1];
    if(profile.origin!=='https://www.instagram.com'||!username||typeof data.question!=='string'||!data.question.trim()||data.question.length>1200)throw Error('Проверь профиль и текст вопроса для Instagram.');
    const {key}=await chrome.storage.local.get(['key']);if(!key)throw Error('Сначала подключи расширение в приложении.');
    await chrome.storage.local.set({igDraft:{profile:'https://www.instagram.com/'+username+'/',username,question:data.question.trim(),createdAt:Date.now()}});
    return {ok:true};
  }
  if(url.origin==='https://www.instagram.com'){
    if(data.action==='ig-delay'){await new Promise(resolve=>setTimeout(resolve,Math.max(250,Math.min(15000,Number(data.ms)||1000))));return {ok:true};}
    if(data.action==='ig-resume'){const {igTabId,igHeld}=await chrome.storage.local.get(['igTabId','igHeld']);return {enabled:igTabId===sender.tab.id,task:igTabId===sender.tab.id?igHeld:null};}
    if(data.action==='ig-draft-claim'){
      const {igDraft}=await chrome.storage.local.get(['igDraft']);
      if(!igDraft)return {};
      const username=url.pathname.match(/^\/([\w.]{1,30})\/?$/)?.[1];
      if(username!==igDraft.username)return {};
      await chrome.storage.local.set({igTabId:sender.tab.id});
      return {draft:igDraft};
    }
    if(data.action==='ig-draft-clear'){
      const {igDraft}=await chrome.storage.local.get(['igDraft']);
      if(igDraft?.username===data.username)await chrome.storage.local.remove('igDraft');
      return {ok:true};
    }
    if(data.action==='ig-attach'){await chrome.storage.local.set({igTabId:sender.tab.id});return {ok:true};}
    const {key,igTabId}=await chrome.storage.local.get(['key','igTabId']);
    if(!key)throw Error('Сначала подключи расширение в локальном приложении.');
    if(igTabId!==sender.tab.id)return {detached:true};
    if(data.action==='ig-hold'){await chrome.storage.local.set({igHeld:data.task});return {ok:true};}
    if(data.action==='ig-tick')return request('/api/instagram-bridge/tick',{},key);
    if(data.action==='ig-result'){const result=await request('/api/instagram-bridge/result',{id:data.id,links:data.links,error:data.error,snapshot:data.snapshot},key);await chrome.storage.local.remove('igHeld');return result;}
    return {};
  }
  if(url.origin!=='https://web.telegram.org' || !/^\/(?:a|k)\//.test(url.pathname))throw Error('Неверная вкладка Telegram Web.');
  if(data.action==='attach'){await chrome.storage.local.set({tabId:sender.tab.id});return {ok:true};}
  const {key,tabId}=await chrome.storage.local.get(['key','tabId']);
  if(!key || tabId!==sender.tab.id)return {detached:true};
  if(data.action==='tick')return request('/api/web-bridge/tick',{ready:data.ready,active:data.active},key);
  if(data.action==='result')return request('/api/web-bridge/result',data,key);
  return {};
 })().then(reply).catch(e=>reply({error:e.message}));return true;
});
