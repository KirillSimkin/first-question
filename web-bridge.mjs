import {readFile,writeFile,rename} from 'node:fs/promises';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {telegramUsername} from './telegram.mjs';
const file = new URL('.web-outbox.json',import.meta.url);
const keyfile = new URL('.web-bridge-key',import.meta.url);
export class WebBridge {
  async init() {
    try { this.key = await readFile(keyfile,'utf8'); } catch(e) { if(e.code !== 'ENOENT') throw e; this.key=randomBytes(32).toString('hex'); await writeFile(keyfile,this.key,{mode:0o600}); }
    try { this.jobs=JSON.parse(await readFile(file,'utf8')); } catch(e) { if(e.code !== 'ENOENT') throw e; this.jobs=[]; }
    for(const job of this.jobs) if(job.state==='Отправляется') {job.state='Не подтверждено';job.error='Соединение прервано. Проверь чат вручную; повторной отправки не будет.';}
    this.running=false; this.lastSeen=0; this.nextAt=0; this.storage=Promise.resolve(); this.message='Подключи расширение и открой Telegram Web A.';
    await this.persist(); return this;
  }
  persist() {const data=JSON.stringify(this.jobs); const op=this.storage.then(async()=>{const tmp=new URL('.web-outbox-'+randomUUID()+'.tmp',import.meta.url);await writeFile(tmp,data,{mode:0o600});await rename(tmp,file);});this.storage=op.catch(()=>{});return op;}
  authorized(value='') {const a=Buffer.from(value),b=Buffer.from(this.key);return a.length===b.length && timingSafeEqual(a,b);}
  summary() {
    const runId=this.jobs.findLast(j=>j.runId)?.runId;
    const jobs=runId ? this.jobs.filter(j=>j.runId===runId) : this.jobs;
    const count=state=>jobs.filter(j=>j.state===state).length;
    return {total:jobs.length,sent:count('Отправлено'),drafts:count('Черновик подготовлен'),failed:count('Ошибка'),skipped:count('Пропущено'),uncertain:count('Не подтверждено'),pending:count('В очереди')+count('Отправляется')};
  }
  status() {const connected=Date.now()-this.lastSeen<15000 && this.ready; const inFlight=this.jobs.find(j=>j.state==='Отправляется'); const waiting=this.running && !connected && !inFlight; return {summary:this.summary(),waiting,reason:waiting?'Нет связи с выбранной вкладкой Telegram Web. Открой её; очередь продолжится после восстановления связи.':'',nextAt:this.nextAt,mode:'web',jobs:this.jobs,connected:Date.now()-this.lastSeen<15000 && this.ready,running:this.running,account:this.ready?{name:'аккаунт в выбранной вкладке Telegram Web'}:null,message:this.message};}
  async action(data,items) {
    if(data.action==='restart-failed') {
      if(this.running)throw Error('Очередь уже запущена.');
      const runId=randomUUID();let count=0;
      for(const job of this.jobs){
        if(job.target==='saved' || !['Ошибка','В очереди'].includes(job.state))continue;
        if(this.jobs.some(other=>other!==job && other.username===job.username && ['Отправлено','Не подтверждено','Отправляется'].includes(other.state)))continue;
        job.runId=runId;job.state='В очереди';job.error='';job.message='Здравствуйте, давайте раскрутим вас через рилс? Могу сделать для вас 1 пробный рилс, чтобы вы посмотрели, что по конверсии и монтажу в целом.';count++;
      }
      if(!count)throw Error('Нет неотправленных контактов для повторного запуска.');
      await this.persist();this.running=true;this.message='Повторная рассылка запущена: '+count+' контактов.';
    } else if(data.action==='retry-failed') {
      if(!this.status().connected || this.running)throw Error('Подключи вкладку и останови очередь.');
      const job=this.jobs.find(j=>j.id===data.id && j.state==='Ошибка');
      if(!job)throw Error('Можно повторить только задание, остановленное до нажатия отправки.');
      job.state='В очереди';job.error='';await this.persist();this.running=true;
    } else if(data.action==='test-saved') {
      if(!this.status().connected || this.running)throw Error('Открой подключённую вкладку и останови очередь.');
      const uncertain=this.jobs.findLast(j=>j.target==='saved' && j.state==='Не подтверждено');
      if(uncertain){uncertain.verifyOnly=true;uncertain.state='В очереди';await this.persist();this.running=true;return this.status();}
      const failed=this.jobs.findLast(j=>j.target==='saved' && j.state==='Ошибка' && j.error==='Кнопка отправки не определена. Вопрос оставлен в черновике.');
      if(failed){failed.state='В очереди';failed.error='';await this.persist();this.running=true;return this.status();}
      const id=randomUUID();
      this.jobs.push({id,name:'Избранное — тест расширения',username:'saved_messages',target:'saved',message:'Тест приложения «Первый вопрос». Отправка через Telegram Web. Проверка '+id.slice(0,8)+'.',state:'В очереди'});
      await this.persist();this.running=true;this.message='Тест в Избранное поставлен в очередь.';
    } else if(data.action==='enqueue') {
      if(!this.status().connected) throw Error('Открой подключённую вкладку Telegram Web.');
      for(const item of items) {
        const username=telegramUsername(item.contact);
        if(!username || typeof item.question!=='string' || !item.question.trim() || item.question.length>4000) throw Error('Проверь личный контакт и текст вопроса.');
      }
      let added=0;const runId=randomUUID();
      for(const item of items) {
        const username=telegramUsername(item.contact);
        const previous=this.jobs.findLast(j=>j.username===username);
        // A fresh campaign never retries an existing contact, including old errors.
        // Retrying an error stays an explicit single-contact action.
        if(previous) continue;
        added++;
        this.jobs.push({runId,id:randomUUID(),sourceId:item.id,name:item.name,username,message:item.question.trim(),publication:item.publication,state:'В очереди'});
      }
      if(!added)throw Error('Новых сообщений нет: выбранные контакты уже отправлены, ожидают или требуют ручной проверки.');
      await this.persist();this.running=true;this.message='Очередь Telegram Web запущена. Добавлено: '+added+'.';
    } else if(data.action==='pause') {this.running=false;this.message='Очередь остановлена. Уже начатое действие может завершиться.';}
    else if(data.action==='resume') {if(!this.status().connected) throw Error('Подключи вкладку Telegram Web.');this.running=true;}
    else if(data.action!=='check') throw Error('В режиме Web используй кнопки расширения.');
    return this.status();
  }
  async tick(data) {
    this.lastSeen=Date.now();this.ready=data.ready===true;
    this.message=this.ready?'Связь с Telegram Web установлена.':'Расширение на связи, но интерфейс Telegram ещё не готов. Дождись загрузки списка чатов.';
    const inFlight=this.jobs.find(j=>j.state==='Отправляется');
    if(inFlight && Date.now()-inFlight.startedAt>90000) {inFlight.state='Не подтверждено';inFlight.error='Нет подтверждения от вкладки. Это сообщение не повторяю; проверь чат вручную.';await this.persist();}
    if(!this.ready || !this.running || this.jobs.some(j=>j.state==='Отправляется') || Date.now()<this.nextAt) return {};
    const job=this.jobs.find(j=>j.state==='В очереди');
    if(!job) {this.running=false;this.message='Очередь завершена.';return {};}
    job.state='Отправляется';job.startedAt=Date.now();await this.persist();
    return {task:{id:job.id,username:job.username,message:job.message,target:job.target,verifyOnly:job.verifyOnly}};
  }
  async result(data) {
    const job=this.jobs.find(j=>j.id===data.id && j.state==='Отправляется');
    if(!job) return {};
    job.state=['Черновик подготовлен','Отправлено','Пропущено','Не подтверждено','Ошибка'].includes(data.state)?data.state:'Не подтверждено';
    job.error=String(data.error||'').slice(0,500);if(job.state==='Отправлено')job.sentAt=new Date().toISOString();
    if(job.state==='Черновик подготовлен'){job.preparedAt=new Date().toISOString();this.running=false;this.message='Черновик открыт в Telegram. Проверь текст, отправь вручную при желании и отметь результат в CRM; затем продолжи очередь.';}
    else if(!this.jobs.some(item=>item.state==='В очереди')){this.running=false;this.message='Очередь черновиков завершена. Проверь результаты в журнале.';}
    if(['Не подтверждено','Ошибка'].includes(job.state)) {
      const remaining=this.jobs.some(item=>item.state==='В очереди');
      if(remaining)this.message=job.state==='Не подтверждено' ?
        'Одно сообщение не подтверждено; проверь его вручную. Этот контакт не повторяю, перехожу к следующему.' :
        'Контакт пропущен без отправки. Перехожу к следующему.';
      else {this.running=false;this.message=job.state==='Не подтверждено' ?
        'Очередь завершена. Последнее сообщение не подтверждено; проверь чат вручную.' :
        'Очередь завершена. Последний контакт пропущен без отправки.';}
    }
    this.nextAt=Date.now()+15000;await this.persist();return {};
  }
}
