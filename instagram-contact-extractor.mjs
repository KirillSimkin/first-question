function bioFromSnapshot(snapshot) {
  return String(snapshot?.text || '').split(/\b(?:Подписаться|Follow)\b/i)[0];
}

export function extractTelegramLinks(snapshot) {
  const bio = bioFromSnapshot(snapshot);
  const found = [];
  const add = (value, evidence) => {
    const raw = String(value || '').replace(/^@/, '');
    const invite = raw.startsWith('+') || raw.startsWith('joinchat/');
    const handle = invite ? '' : raw;
    if (!invite && !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(handle)) return;
    const url = invite ? 'https://t.me/' + raw : 'https://t.me/' + handle;
    if (found.some(item => item.url.toLowerCase() === url.toLowerCase())) return;
    found.push({url, handle: handle || null, kind: invite ? 'invite' : 'username', evidence: evidence.trim()});
  };

  for (const match of bio.matchAll(/(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/((?:joinchat\/)?(?:\+[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9_]{4,31}))/gi)) {
    add(match[1], match[0]);
  }
  for (const match of bio.matchAll(/\b(?:tg|telegram|телеграм(?:м)?|телега)\s*[:：]?[\s\-→]*@([A-Za-z][A-Za-z0-9_]{4,31})/giu)) {
    add(match[1], match[0]);
  }
  return found;
}
