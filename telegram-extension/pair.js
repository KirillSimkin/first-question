window.addEventListener('message',async event=>{
 if(event.source!==window || event.origin!=='http://127.0.0.1:4173')return;
 if(event.data?.type==='FIRST_QUESTION_PAIR' && /^[a-f0-9]{64}$/.test(event.data.key||'')){
  const result=await chrome.runtime.sendMessage({action:'pair',key:event.data.key});
  window.postMessage({type:'FIRST_QUESTION_PAIRED',ok:result?.ok===true},event.origin);
 }
 if(event.data?.type==='FIRST_QUESTION_IG_DRAFT'){
  const result=await chrome.runtime.sendMessage({action:'ig-prepare-draft',profile:event.data.profile,question:event.data.question});
  window.postMessage({type:'FIRST_QUESTION_IG_DRAFT_RESULT',requestId:event.data.requestId,ok:result?.ok===true,error:result?.error||''},event.origin);
 }
});
