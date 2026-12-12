import {setTimeout as delay} from 'node:timers/promises';

let queue = Promise.resolve();
let nextRequestAt = 0;
export function yandexSearch(query, options) {
  const operation = queue.then(async () => {
    for (let attempt = 0; ; attempt++) {
      await delay(Math.max(0,nextRequestAt-Date.now()));
      nextRequestAt = Date.now()+1200;
      try { return await executeSearch(query,options); }
      catch (error) {
        if (error.status !== 429 || attempt >= 2) throw error;
        nextRequestAt = Date.now()+2000*(attempt+1);
      }
    }
  });
  queue = operation.catch(() => {});
  return operation;
}

async function executeSearch(query, {key = process.env.YANDEX_SEARCH_API_KEY, folderId = process.env.YANDEX_FOLDER_ID} = {}) {
  if (!key || !folderId) throw new Error('Добавь API-ключ Яндекса и ID каталога в настройках.');
  let response;
  try {
    response = await fetch('https://searchapi.api.cloud.yandex.net/v2/web/search', {
      method:'POST',
      headers:{Authorization:'Api-Key '+key,'Content-Type':'application/json'},
      body:JSON.stringify({
        query:{searchType:'SEARCH_TYPE_RU',queryText:query},
        folderId,responseFormat:'FORMAT_XML',
        // XML supports up to 100 groups per page. A larger first page helps
        // niche searches get past a handful of broad, high-ranking channels.
        groupSpec:{groupMode:'GROUP_MODE_FLAT',groupsOnPage:'50',docsInGroup:'1'}
      }),
      redirect:'error',signal:AbortSignal.timeout(20000)
    });
  } catch {
    throw new Error('Не удалось связаться с Яндексом. Проверь интернет и повтори.');
  }
  if (!response.ok) {
    const messages = {
      400:'Яндекс отклонил запрос. Проверь ID каталога и параметры подключения.',
      401:'Яндекс отклонил ключ. Проверь, что вставлен секретный API-ключ.',
      403:'Яндекс закрыл доступ. Проверь права ключа, роль search-api.webSearch.user и платёжный аккаунт.',
      429:'Достигнут лимит запросов Яндекса. Проверь квоту в кабинете.'
    };
    const error = new Error(messages[response.status] || 'Яндекс вернул HTTP '+response.status+'. Повтори позже.');
    error.status = response.status;
    throw error;
  }
  const data = await response.json().catch(() => null);
  if (!data || typeof data.rawData !== 'string' || !data.rawData) throw new Error('Яндекс вернул ответ без результатов поиска.');
  const xml = Buffer.from(data.rawData,'base64').toString('utf8');
  const error = xml.match(/<error\b[^>]*code=["'](\d+)["']/i);
  if (error && error[1] !== '15') throw new Error('Ошибка поиска Яндекса, код '+error[1]+'. Проверь квоту и настройки сервиса.');
  if (!/<yandexsearch[\s>]/i.test(xml)) throw new Error('Яндекс вернул неожиданный формат результатов.');
  return xml;
}
