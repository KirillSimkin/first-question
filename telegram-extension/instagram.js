(()=>{
 const panel=document.createElement('div');panel.style.cssText='position:fixed;bottom:15px;right:15px;z-index:2147483647;background:white;color:#222;border:2px solid #8658c7;border-radius:12px;padding:12px;max-width:320px;font:14px sans-serif';
 const label=document.createElement('div');label.textContent='Первый вопрос — поиск Instagram';
 const button=document.createElement('button');button.textContent='Подключить эту вкладку';button.style.marginTop='8px';
 const draftButton=document.createElement('button');draftButton.textContent='Вставить вопрос в Direct';draftButton.style.cssText='display:block;margin-top:8px';draftButton.disabled=true;
 panel.append(label,button,draftButton);document.documentElement.append(panel);
 let enabled=false,busy=false,resumedTask=null,draftTask=null;
 const sleep=ms=>chrome.runtime.sendMessage({action:'ig-delay',ms});
 const visible=element=>Boolean(element.getClientRects().length);
 const send=data=>chrome.runtime.sendMessage(data);
 const findComposer=()=>{
  if(!/^\/direct\//.test(location.pathname))return null;
  const editors=[...document.querySelectorAll('[contenteditable="true"][role="textbox"],textarea')].filter(visible);
  return editors.length===1?editors[0]:null;
 };
 async function claimDraft(){
  const result=await send({action:'ig-draft-claim'});
  if(result?.draft){draftTask=result.draft;draftButton.disabled=!findComposer();label.textContent='Черновик для @'+draftTask.username+'. Открой Direct из профиля и нажми «Вставить вопрос в Direct».';}
  else draftButton.disabled=!draftTask||!findComposer();
 }
 draftButton.onclick=async()=>{
  if(!draftTask)return;
  const editor=findComposer();if(!editor){label.textContent='Открой переписку через кнопку «Сообщение» в профиле @'+draftTask.username+'.';return;}
  if((editor.value||editor.innerText||'').trim()){label.textContent='Поле сообщения уже заполнено. Очисти его вручную, если хочешь вставить подготовленный вопрос.';return;}
  editor.focus();
  if(editor instanceof HTMLTextAreaElement||editor instanceof HTMLInputElement){const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor),'value')?.set;setter?.call(editor,draftTask.question);editor.dispatchEvent(new Event('input',{bubbles:true}));editor.dispatchEvent(new Event('change',{bubbles:true}));}
  else document.execCommand('insertText',false,draftTask.question);
  if((editor.value||editor.innerText||'').trim()!==draftTask.question){label.textContent='Не удалось проверить вставленный текст. Проверь поле вручную; ничего не отправлено.';return;}
  await send({action:'ig-draft-clear',username:draftTask.username});
  label.textContent='Вопрос подготовлен для @'+draftTask.username+'. Проверь текст и нажми «Отправить» в Instagram вручную.';
  draftTask=null;draftButton.disabled=true;
 };
 button.onclick=async()=>{const result=await send({action:'ig-attach'});if(result?.error){label.textContent=result.error;return;}enabled=true;button.disabled=true;label.textContent='Подключено. Запусти поиск в локальном приложении.';};
 async function run(task){
  if(/\/accounts\/login|challenge|checkpoint/.test(location.pathname)||document.querySelector('input[type="password"]'))throw Error('Нужен вход или проверка Instagram. Заверши её вручную.');
  const blocked=()=>/попробуйте позже|try again later|подозрительн|unusual activity|captcha/i.test(document.body.innerText);
  if(blocked())throw Error('Instagram показал ограничение или проверку. Поиск остановлен.');
  const findInput=()=>[...document.querySelectorAll('input')].find(e=>visible(e)&&/search|поиск/i.test((e.placeholder||'')+' '+(e.getAttribute('aria-label')||'')));
  let input=findInput();
  if(!input){const control=[...document.querySelectorAll('a,button,[role="button"]')].find(e=>visible(e)&&(/^(search|поиск|поисковый запрос)$/i.test((e.innerText||e.getAttribute('aria-label')||'').trim()) || (e.tagName==='A' && e.getAttribute('href')==='/explore/')));if(!control)throw Error('Кнопка поиска Instagram не найдена. Открой раздел «Поиск» и запусти снова.');control.click();await sleep(1500);input=findInput();}
  if(!input)throw Error('Поле поиска Instagram не найдено. Открой поиск вручную.');
  const setValue=(element,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));};
  input.focus();setValue(input,'');await sleep(350);input=findInput()||input;setValue(input,task.query);
  label.textContent='Ищу: '+task.query;
  const collect=()=>{
   const current=findInput();if(!current || current.value!==task.query)return [];
   let container=current.parentElement;
   while(container && container!==document.body){
    const links=[...container.querySelectorAll('a[href]')].filter(a=>visible(a)&&a.innerText.trim()&&!a.closest('nav,footer,[role="navigation"]')).flatMap(a=>{
     try{const u=new URL(a.href);if(u.origin!==location.origin||!/^\/[\w.]{1,30}\/$/.test(u.pathname)||/^\/(explore|accounts|reels?|direct|stories|p)\//i.test(u.pathname))return [];return [u.href];}catch{return [];}
    });
    if(links.length)return [...new Set(links)].slice(0,100);
    container=container.parentElement;
   }
   return [];
  };
  let previous='',stable=0,links=[];
  for(let attempt=0;attempt<15;attempt++){
   await sleep(1000);if(blocked())throw Error('Instagram ограничил поиск. Продолжи позже вручную.');
   links=collect();const signature=links.join('|');stable=signature&&signature===previous ? stable+1 : 0;previous=signature;
   if(attempt>=4 && stable>=2)return links;
  }
  if(!findInput() || findInput().value!==task.query)throw Error('Не удалось подтвердить ввод поискового запроса.');
  return links;
 }
 async function audit(task){
  if(new URL(task.profile).pathname.replace(/\/$/,'')!==location.pathname.replace(/\/$/,'')){
    await send({action:'ig-hold',task});location.assign(task.profile);return null;
  }
  label.textContent='Проверяю услугу: '+new URL(task.profile).pathname;
  for(let n=0;n<15;n++){
   await sleep(1000);
   if(/login|challenge|checkpoint/.test(location.pathname)||document.querySelector('input[type="password"]'))throw Error('Нужен вход или проверка Instagram.');
   const main=document.querySelector('main')||document.querySelector('[role="main"]');
   if(!main)continue;
   const text=main.innerText.trim();
   if(/попробуйте позже|try again later/i.test(text))throw Error('Instagram ограничил проверку.');
   if(text.length<70)continue;
   // Expand only the biography control in the profile header.
   const header=main.querySelector('header');
   const more=header&&[...header.querySelectorAll('button,[role="button"]')].find(e=>/^(ещё|еще|more)$/i.test(e.innerText.trim()));
   if(more){more.click();await sleep(600);}
   const body=main.innerText.trim();
   const followerLink=[...main.querySelectorAll('a')].find(a=>/подписчик|followers/i.test(a.innerText));
   const publications=[...main.querySelectorAll('a[href]')].filter(a=>/\/(?:p|reel)\//.test(a.pathname)).slice(0,6).map(a=>({url:a.href,text:(a.innerText||a.querySelector('img')?.alt||'').slice(0,800)}));
   return {profile:task.profile,title:document.title,text:body.slice(0,18000),followersText:followerLink?.innerText||'',publications};
  }
  throw Error('Описание профиля не загрузилось; требуется ручная проверка.');
 }
 async function cycle(){
  if(!enabled||busy)return;
  busy=true;let task;
  try{const response=resumedTask?{task:resumedTask}:await send({action:'ig-tick'});resumedTask=null;if(response?.error)throw Error(response.error);task=response?.task;if(!task)return;
   if(task.kind==='audit'){const snapshot=await audit(task);if(!snapshot)return;const response=await send({action:'ig-result',id:task.id,snapshot});if(response?.error)throw Error(response.error);label.textContent='Снимок профиля сохранён';await sleep(3500);return;}
   const links=await run(task);const result=await send({action:'ig-result',id:task.id,links});if(result?.error)throw Error(result.error);
   label.textContent='Запрос: '+task.query+'. Ссылок: '+links.length+'. Следующий запрос через 15 секунд.';await sleep(15000);
  }catch(error){label.textContent=error.message;enabled=false;button.disabled=false;if(task)await send({action:'ig-result',id:task.id,error:error.message});}
  finally{busy=false;}
 }
 async function loop(){try{await claimDraft();await cycle();}finally{try{await sleep(2500);loop();}catch{label.textContent='Расширение обновлено. Перезагрузи вкладку и подключи её заново.';}}}
 send({action:'ig-resume'}).then(response=>{if(response?.enabled){enabled=true;button.disabled=true;resumedTask=response.task;}loop();}).catch(()=>loop());
})();
