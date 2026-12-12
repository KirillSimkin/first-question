// DOM-only adapter: never reads Telegram's internal stores, auth keys, or network API.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const shown=e=>e && e.getClientRects().length && getComputedStyle(e).visibility!=='hidden';
const visible=s=>[...document.querySelectorAll(s)].filter(shown);
const main=()=>document.querySelector('#MiddleColumn');
const chatSearch=()=>visible('#LeftColumn input, #LeftColumn textarea, #LeftColumn [role="combobox"], input[placeholder="Search"], input[aria-label="Search"], input[placeholder="Поиск"], input[aria-label="Поиск"]').find(e=>e.type!=='password');
const normalized=s=>(s||'').replace(/\r\n/g,'\n').trim();
let busy=false;
const panel=document.createElement('div');panel.style='position:fixed;bottom:16px;left:16px;z-index:2147483647;background:#fff;color:#161616;padding:12px;border:1px solid #888;border-radius:12px;max-width:290px;font:13px system-ui;box-shadow:0 4px 20px #0003';
const button=document.createElement('button');button.textContent='Подключить эту вкладку';const status=document.createElement('p');status.textContent='Первый вопрос · Telegram Web · версия 11';panel.append(button,status);document.documentElement.append(panel);
button.onclick=async()=>{const r=await chrome.runtime.sendMessage({action:'attach'});status.textContent=r?.ok?'Вкладка выбрана. Открой приложение и проверь связь.':r?.error||'Не удалось подключить.';};
async function until(fn,ms=12000){const end=Date.now()+ms;while(Date.now()<end){const v=fn();if(v)return v;await wait(250);}throw Error('Не найден элемент Telegram. main='+!!main()+', editor='+visible('[contenteditable="true"]').length+'. Контакт пропущен до отправки.');}
function isNonPersonalProfile(heading,subtitle) {
  if (/^(?:channel info|group info|информация о канале|информация о группе)$/iu.test(heading.trim())) return true;
  return /^(?:bot|бот|\d[\d\s.,]*(?:[kmкм]|тыс\.?)?\s*(?:subscribers|members|подписчик[а-я]*|участник[а-я]*))(?:\s*,.*)?$/iu.test(subtitle.trim());
}
async function execute(task,attempt=0){
 let clicked=task.verifyOnly===true;let phase='начало';let searchDiagnostic='';
 try {
  if(task.target==='saved') {
    const saved=visible('a').find(e=>/Saved Messages|Избранное/.test(e.innerText));
    if(!saved)throw Error('Открой Избранное в списке чатов.');
    saved.click();
    await until(()=>main() && /Saved Messages|Избранное/.test(main().innerText));
  } else {
  if(!/^[a-z][a-z0-9_]{4,31}$/i.test(task.username)||/bot$/i.test(task.username))throw Error('Нужен личный контакт.');
  phase='поле поиска';
  const search=chatSearch();
  if(!search)throw Error('Не найден поиск Telegram.');
  search.focus();await wait(400);
  const activeSearch=chatSearch();
  if(!activeSearch)throw Error('Поле поиска было заменено.');
  activeSearch.focus();activeSearch.select();
  if(!document.execCommand('insertText',false,'@'+task.username))throw Error('Не удалось ввести username. Оставь вкладку Telegram активной.');
  phase='введённый username';
  await until(()=>chatSearch()?.value.toLowerCase()==='@'+task.username.toLowerCase());
  phase='точный результат поиска';
  const match=await until(()=>{
    const globalResults=visible('#LeftColumn a[href]').filter(a=>[...normalized(a.innerText).matchAll(/@([a-z0-9_]{5,32})/gi)].some(([,name])=>name.toLowerCase()===task.username.toLowerCase()));
    if(globalResults.length===1){searchDiagnostic='Точных username: 1; результатов Global search: 1';return globalResults[0];}
    if(globalResults.length>1){searchDiagnostic='Неоднозначных результатов Global search: '+globalResults.length;return null;}
    const handles=visible('#LeftColumn .handle').filter(e=>normalized(e.textContent).replace(/^@/,'').toLowerCase()===task.username.toLowerCase());
    const rows=[...new Set(handles.map(e=>e.closest('.ListItem-button, [role="button"], .ListItem')).filter(Boolean))];
    searchDiagnostic='Точных username: '+Math.max(handles.length,globalResults.length)+'; строк пользователей: '+rows.length;
    if(rows.length===1)return rows[0];
    if(!rows.length&&!location.pathname.startsWith('/k/')){
      const contacts=visible('#LeftColumn .ListItem-button').filter(row=>!row.querySelector('.handle') && !row.querySelector('.message-text, .message-preview'));
      if(contacts.length===1)return contacts[0];
    }
    return null;
  });
  const clickable=match.closest('.ListItem-button, [role="button"], .ListItem') || match;
  const rect=clickable.getBoundingClientRect();const opts={bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,button:0};
  clickable.dispatchEvent(new MouseEvent('mousedown',opts));
  clickable.dispatchEvent(new MouseEvent('mouseup',opts));clickable.click();
  if(location.pathname.startsWith('/k/')){
   phase='открытие профиля';
   await until(()=>location.hash.toLowerCase()==='#@'+task.username.toLowerCase() && main());
   const chatText=main().innerText;
   if(/bot manages this chat|этим чатом управляет бот|чатом управляет бот/i.test(chatText))throw Error('Чатом управляет бот; контакт пропущен.');
   if(!/no messages here yet|здесь пока нет сообщений|пока нет сообщений|нет сообщений/i.test(chatText))return {state:'Пропущено',error:'Пустой чат не подтверждён; не отправляю сообщение.'};
  } else {
  phase='заголовок чата ('+clickable.tagName+'.'+clickable.className+')';
  const header=await until(()=>main()?.querySelector('.middle-column-header .chat-info, .MiddleHeader .chat-info, .chat-info, .MiddleHeader .info, .middle-column-header .info'));
  const closeSearch=visible('#RightColumn button[title="Close"], #RightColumn button[aria-label="Close"], #RightColumn button[title="Закрыть"], #RightColumn button[aria-label="Закрыть"]')[0];
  if(closeSearch){closeSearch.click();await wait(300);}
  await until(()=>!/(?:Updating|Connecting|Обновление|Соединение)\s*\.{0,3}/i.test(header.innerText));
  await wait(1000);
  // Opening the same profile toggles it, so close any existing panel first.
  const openProfile=visible('#RightColumn')[0];
  if(!openProfile || !openProfile.innerText.split(/\s+/).some(t=>t.replace(/^@/,'').toLowerCase()===task.username.toLowerCase())){const r=header.getBoundingClientRect();const o={bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0};header.dispatchEvent(new MouseEvent('mousedown',o));header.dispatchEvent(new MouseEvent('mouseup',o));header.click();}
  phase='открытие профиля';
  const profile=await until(()=>visible('#RightColumn').find(e=>e.innerText.split(/\s+/).some(t=>t.replace(/^@/,'').toLowerCase()===task.username.toLowerCase())));
  phase='username в профиле';
  await until(()=>profile.innerText.split(/\s+/).some(t=>t.replace(/^@/,'').toLowerCase()===task.username.toLowerCase()));
  const profileHeading=profile.querySelector('h3, h2')?.textContent || '';
  const headerStatus=header.querySelector('.user-status, .status')?.textContent || ''; 
  if(isNonPersonalProfile(profileHeading,headerStatus))throw Error('В заголовке Telegram указан канал, группа или бот; личное сообщение не отправляю.');
  // Fail closed on any existing visible message, including incoming messages.
  if(main().querySelector('.message-list .message, .MessageList .message, .message-list-item, .Message'))return {state:'Пропущено',error:'В чате уже есть сообщения.'};
  }
  }
  if(task.verifyOnly) {
    await until(()=>[...main().querySelectorAll('.Message, .message')].some(e=>e.querySelector('.text-content')?.innerText.includes(task.message) && e.querySelector('.icon-message-succeeded, .icon-message-read, .icon-check, .icon-checks')));
    return {state:'Отправлено'};
  }
  const editors=visible('#MiddleColumn [contenteditable="true"][role="textbox"], #MiddleColumn .input-message-input[contenteditable="true"], #MiddleColumn [contenteditable="true"]');
  if(editors.length!==1)throw Error('Не удалось однозначно определить поле сообщения.');
  const editor=editors[0];if(normalized(editor.innerText) && !(normalized(editor.innerText)===normalized(task.message)))throw Error('В чате есть черновик. Отправка остановлена.');
  editor.focus();if(!normalized(editor.innerText))document.execCommand('insertText',false,task.message);
  if(normalized(editor.innerText)!==normalized(task.message))throw Error('Текст в поле отличается от проверенного вопроса.');
  phase='черновик подготовлен';
  return {state:'Черновик подготовлен'};
 }catch(e){
   if(!clicked && attempt===0 && /поле поиска|введённый username|точный результат поиска|заголовок чата|открытие профиля/.test(phase)){
     status.textContent='Повторяю открытие @'+task.username+' после ошибки: '+phase;
     const close=visible('#RightColumn button[title="Close"], #RightColumn button[aria-label="Close"]')[0];
     if(close)close.click();
     await wait(1000);
     return execute(task,1);
   }
   return {state:clicked?'Не подтверждено':'Ошибка',error:phase+': '+(phase==='точный результат поиска' ? searchDiagnostic : e.message)+(attempt ? ' Повторная попытка тоже не удалась.' : '')};
 }

}
let pendingResult=null;
setInterval(async()=>{
 if(busy)return;busy=true;
 try{
  if(pendingResult){const ack=await chrome.runtime.sendMessage(pendingResult);if(ack?.error)throw Error(ack.error);pendingResult=null;}
  const r=await chrome.runtime.sendMessage({action:'tick',active:document.visibilityState==='visible',ready:!!main() || !!chatSearch()});
  if(r?.error)status.textContent=r.error;
  else if(r?.detached)status.textContent='Подключи приложение, затем выбери эту вкладку.';
  else {status.textContent='Связь с приложением есть. Не переключай чаты во время отправки.';if(r?.task){status.textContent='Проверяю @'+r.task.username;const result=await execute(r.task);pendingResult={action:'result',id:r.task.id,...result};const ack=await chrome.runtime.sendMessage(pendingResult);if(!ack?.error)pendingResult=null;status.textContent=result.state+(result.error?': '+result.error:'');}}
 }catch{status.textContent='Расширение отключено. Обнови вкладку после установки.';}finally{busy=false;}
},3000);
