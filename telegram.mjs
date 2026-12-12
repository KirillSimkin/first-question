import {readFile,writeFile,rename,chmod} from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {TelegramClient,Api} from 'teleproto';
import {StringSession} from 'teleproto/sessions';
import {computeCheck} from 'teleproto/Password';
import {Logger} from 'teleproto/extensions/Logger';
import bigInt from 'big-integer';

export function telegramError(error) {
  const name = error.errorMessage || '';
  if (/FLOOD|PEER_FLOOD|FROZEN|RESTRICTED/.test(name)) {
    return 'Telegram ограничил действие. Очередь остановлена.'+
      (error.seconds ? ' Повтори после '+error.seconds+' сек.' : '');
  }
  const descriptions = {
    API_ID_INVALID:'Проверь api_id и api_hash.',
    API_ID_PUBLISHED_FLOOD:'Этот api_id заблокирован Telegram.',
    PHONE_NUMBER_INVALID:'Проверь номер телефона в международном формате.',
    PHONE_CODE_INVALID:'Неверный код входа.',
    PHONE_CODE_EXPIRED:'Код истёк. Запроси новый код.',
    PASSWORD_HASH_INVALID:'Неверный пароль двухэтапной проверки.',
    SESSION_PASSWORD_NEEDED:'Введи пароль двухэтапной проверки.',
    AUTH_KEY_UNREGISTERED:'Войди в Telegram заново.',
    SESSION_REVOKED:'Сессия отозвана. Войди в Telegram заново.',
    USER_PRIVACY_RESTRICTED:'Настройки пользователя запрещают сообщение.',
    USER_IS_BLOCKED:'Пользователь заблокирован.',
    USER_BANNED_IN_CHANNEL:'Отправка этому адресату запрещена.',
    CHAT_WRITE_FORBIDDEN:'Отправка этому адресату запрещена.',
    USERNAME_NOT_OCCUPIED:'Контакт Telegram больше не существует.',
    USERNAME_INVALID:'Неверный контакт Telegram.'
  };
  return descriptions[name] || (error.local ? error.message :
    'Telegram не подтвердил действие. Проверь подключение и журнал.');
}
function invalid(message) {
  return Object.assign(new Error(message),{local:true});
}
export function telegramUsername(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^https:\/\/t\.me\/([a-z][a-z0-9_]{4,31})\/?$/i);
  if (!match || /bot$/i.test(match[1])) return null;
  return match[1].toLowerCase();
}
async function load(file, fallback) {
  try {
    const data = JSON.parse(await readFile(file,'utf8'));
    await chmod(file,0o600);
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw invalid('Не удалось прочитать локальные данные Telegram.');
  }
}
async function atomic(file, data) {
  const temp = new URL('./.telegram-'+randomUUID()+'.tmp',file);
  await writeFile(temp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  await rename(temp,file);
}
export class TelegramService {
  constructor({directory = new URL('./',import.meta.url),clientFactory,interval = 15000} = {}) {
    this.configFile = new URL('.telegram.json',directory);
    this.outboxFile = new URL('.outbox.json',directory);
    this.clientFactory = clientFactory || ((config) => new TelegramClient(
      new StringSession(config.session || ''),config.apiId,config.apiHash,{
        connectionRetries:2,reconnectRetries:2,timeout:10,requestRetries:3,floodSleepThreshold:0,
        deviceModel:'First Question on Mac',appVersion:'0.1.0',
        baseLogger:new Logger('none')
      }));
    this.interval = interval;
    this.config = {};
    this.outbox = {jobs:[]};
    this.client = null;
    this.account = null;
    this.pending = null;
    this.authBusy = false;
    this.running = false;
    this.stopRequested = false;
    this.message = '';
    this.worker = null;
    this.storage = Promise.resolve();
  }
  async init() {
    this.config = await load(this.configFile,{});
    this.outbox = await load(this.outboxFile,{jobs:[]});
    for (const job of this.outbox.jobs) {
      if (job.state === 'Отправляется') {
        job.state = 'Не подтверждено';
        job.error = 'Приложение завершилось во время отправки. Проверь чат вручную.';
      }
      if (job.state === 'Проверяется') job.state = 'В очереди';
    }
    await this.persistOutbox();
    return this;
  }
  persistOutbox() {
    const snapshot = JSON.parse(JSON.stringify(this.outbox));
    const operation = this.storage.then(() => atomic(this.outboxFile,snapshot));
    this.storage = operation.catch(() => {});
    return operation;
  }
  status() {
    return {
      configured:Boolean(this.config.apiId && this.config.apiHash),
      apiId:this.config.apiId || '',phone:this.config.phone || '',
      connected:Boolean(this.account),savedSession:Boolean(this.config.session),
      account:this.account,pending:this.pending?.stage || null,
      running:this.running,message:this.message,jobs:this.outbox.jobs
    };
  }
  async authAction(action) {
    if (this.authBusy || this.running) throw invalid('Дождись завершения текущего действия Telegram.');
    this.authBusy = true;
    try { return await action(); } finally { this.authBusy = false; }
  }
  async configure({apiId,apiHash,phone}) {
    return this.authAction(async () => {
      const id = Number(apiId);
      const hash = apiHash || this.config.apiHash;
      if (!Number.isSafeInteger(id) || id < 1 || !/^[a-f0-9]{32}$/i.test(hash || '') ||
          !/^\+[1-9]\d{6,14}$/.test(phone || '')) throw invalid('Проверь api_id, api_hash и номер с кодом страны.');
      if (this.client) await this.client.disconnect();
      const session = id === this.config.apiId && hash === this.config.apiHash && phone === this.config.phone
        ? this.config.session : '';
      const next = {apiId:id,apiHash:hash,phone,session:session || ''};
      await atomic(this.configFile,next);
      this.config = next;
      this.client = null;
      this.account = null;
      this.pending = null;
      this.message = 'Данные Telegram сохранены.';
    });
  }
  async connect() {
    if (!this.config.apiId || !this.config.apiHash) throw invalid('Сначала сохрани api_id, api_hash и номер.');
    if (!this.client) this.client = this.clientFactory(this.config);
    if (!this.client.connected) await this.client.connect();
    return this.client;
  }
  async authorized() {
    const client = await this.connect();
    if (!await client.checkAuthorization()) {
      this.account = null;
      throw invalid('Сначала войди в Telegram по коду.');
    }
    const user = await client.getMe();
    this.account = {id:user.id.toString(),name:[user.firstName,user.lastName].filter(Boolean).join(' '),username:user.username || ''};
    return client;
  }
  async check() {
    return this.authAction(async () => {
      await this.authorized();
      this.message = 'Telegram подключён.';
    });
  }
  async requestCode() {
    return this.authAction(async () => {
      const client = await this.connect();
      if (await client.checkAuthorization()) {
        await this.finishLogin();
        return;
      }
      const result = await client.sendCode(
        {apiId:this.config.apiId,apiHash:this.config.apiHash},this.config.phone);
      if (result.emailRequired || result.emailCodeSent) {
        throw invalid('Telegram запросил подтверждение email. Этот способ входа пока не поддерживается.');
      }
      this.pending = {hash:result.phoneCodeHash,stage:'code'};
      this.message = result.isCodeViaApp ? 'Код отправлен в приложение Telegram.' : 'Telegram отправил код входа доступным способом.';
    });
  }
  async signIn(code) {
    return this.authAction(async () => {
      if (!this.pending || !/^\d{4,8}$/.test(code || '')) throw invalid('Запроси код и введи его целиком.');
      const client = await this.connect();
      try {
        const result = await client.invoke(new Api.auth.SignIn({
          phoneNumber:this.config.phone,phoneCodeHash:this.pending.hash,phoneCode:code
        }));
        if (result instanceof Api.auth.AuthorizationSignUpRequired) throw invalid('Для этого номера нужен существующий аккаунт Telegram.');
        await this.finishLogin();
      } catch (error) {
        if (error.errorMessage !== 'SESSION_PASSWORD_NEEDED') throw error;
        this.pending.stage = 'password';
        this.message = 'Нужен пароль двухэтапной проверки Telegram.';
      }
    });
  }
  async password(password) {
    return this.authAction(async () => {
      if (this.pending?.stage !== 'password' || !password) throw invalid('Сначала подтверди код входа.');
      const client = await this.connect();
      const settings = await client.invoke(new Api.account.GetPassword());
      await client.invoke(new Api.auth.CheckPassword({password:await computeCheck(settings,password)}));
      await this.finishLogin();
    });
  }
  async finishLogin() {
    await this.authorized();
    const next = {...this.config,session:this.client.session.save()};
    await atomic(this.configFile,next);
    this.config = next;
    this.pending = null;
    this.message = 'Telegram подключён. Сессия сохранена на этом Mac.';
  }
  async disconnect() {
    return this.authAction(async () => {
      if (this.client) {
        if (this.account) await this.client.invoke(new Api.auth.LogOut());
        await this.client.disconnect();
      } else if (this.config.session) {
        await this.authorized();
        await this.client.invoke(new Api.auth.LogOut());
        await this.client.disconnect();
      }
      const next = {...this.config,session:''};
      await atomic(this.configFile,next);
      this.config = next;
      this.account = null;
      this.client = null;
      this.pending = null;
      this.message = 'Telegram отключён.';
    });
  }
  async enqueue(items) {
    return this.authAction(async () => {
      await this.authorized();
      const owner = this.account.id;
      const usernames = new Set(this.outbox.jobs.filter(job => job.owner === owner &&
        ['В очереди','Проверяется','Отправляется','Отправлено','Не подтверждено'].includes(job.state)).map(job => job.username));
      const jobs = [];
      for (const item of items) {
        const username = telegramUsername(item.contact);
        if (!username || !item.question?.trim() || item.question.length > 4000) throw invalid('В очереди есть карточка без личного Telegram-контакта или текста.');
        if (usernames.has(username)) continue;
        usernames.add(username);
        jobs.push({
          id:randomUUID(),sourceId:item.id,batchId:item.batchId,name:item.name,profile:item.profile,
          publication:item.publication,username,owner,message:item.question.trim(),
          randomId:bigInt(randomBytes(8).toString('hex'),16).and(bigInt('7fffffffffffffff',16)).toString(),
          state:'В очереди',created:new Date().toISOString()
        });
      }
      if (!jobs.length) throw invalid('Эти контакты уже есть в журнале или очереди.');
      this.outbox.jobs.push(...jobs);
      await this.persistOutbox();
      this.start();
      return jobs.length;
    });
  }
  start() {
    if (this.running) throw invalid('Очередь уже запущена.');
    if (!this.account) throw invalid('Сначала проверь подключение Telegram.');
    this.running = true;
    this.stopRequested = false;
    this.message = 'Очередь запущена.';
    this.worker = this.run().catch(() => {
      this.message = 'Не удалось сохранить результат. Проверь журнал перед продолжением.';
    }).finally(() => { this.running = false; });
  }
  pause() {
    this.stopRequested = true;
    this.message = this.running ? 'Остановка после текущего действия.' : 'Очередь остановлена.';
  }
  async resume() {
    return this.authAction(async () => {
      await this.authorized();
      if (!this.outbox.jobs.some(job => job.owner === this.account.id && job.state === 'В очереди')) throw invalid('В очереди нет ожидающих сообщений.');
      this.start();
    });
  }
  async run() {
    const client = this.client;
    const owner = this.account.id;
    for (const job of this.outbox.jobs.filter(item => item.owner === owner && item.state === 'В очереди')) {
      if (this.stopRequested) break;
      try {
        job.state = 'Проверяется';
        await this.persistOutbox();
        const user = await client.getEntity(job.username);
        if (!(user instanceof Api.User) || user.bot || user.self || user.deleted) {
          job.state = 'Пропущено';
          job.error = 'Адресат не является личным аккаунтом эксперта.';
          await this.persistOutbox();
          continue;
        }
        job.userId = user.id.toString();
        const duplicate = this.outbox.jobs.some(other => other !== job && other.owner === owner &&
          other.userId === job.userId && ['Отправлено','Не подтверждено'].includes(other.state));
        const outgoing = duplicate ? [] : await client.getMessages(user,{limit:1,fromUser:'me'});
        if (duplicate || outgoing.length) {
          job.state = 'Пропущено';
          job.error = 'Этому человеку уже отправляли сообщение.';
          await this.persistOutbox();
          continue;
        }
        if (this.stopRequested) {
          job.state = 'В очереди';
          await this.persistOutbox();
          break;
        }
        job.state = 'Отправляется';
        await this.persistOutbox();
        const result = await client.invoke(new Api.messages.SendMessage({
          peer:await client.getInputEntity(user),message:job.message,
          randomId:bigInt(job.randomId),noWebpage:true
        }),undefined,{maxRetryCount:0,timeout:20000,floodSleepThreshold:0});
        if (!result) throw invalid('Telegram не подтвердил отправку.');
        job.state = 'Отправлено';
        job.sentAt = new Date().toISOString();
        await this.persistOutbox();
        this.message = 'Отправлено сообщение для '+job.name+'.';
      } catch (error) {
        if (job.state === 'Отправлено') {
          this.stopRequested = true;
          this.message = 'Сообщение отправлено, но запись на диск не подтверждена. Проверь журнал.';
          throw error;
        }
        const uncertain = job.state === 'Отправляется' &&
          (!error.errorMessage || error.code >= 500);
        job.state = uncertain ? 'Не подтверждено' : 'Ошибка';
        job.error = uncertain ? 'Проверь чат вручную. Telegram не подтвердил отправку.' : telegramError(error);
        const blocked = /FLOOD|FROZEN|RESTRICTED|AUTH|SESSION/.test(error.errorMessage || '');
        if (blocked) {
          this.stopRequested = true;
          this.message = job.error;
        }
        await this.persistOutbox();
      }
      if (!this.stopRequested && this.outbox.jobs.some(item => item.owner === owner && item.state === 'В очереди')) {
        const until = Date.now()+this.interval;
        while (!this.stopRequested && Date.now() < until) await delay(Math.min(500,until-Date.now()));
      }
    }
    if (!this.stopRequested) this.message = 'Очередь завершена.';
  }
}
