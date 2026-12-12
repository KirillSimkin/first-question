#!/bin/zsh
set -e
cd -- "${0:A:h}"
if ! command -v node >/dev/null; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "/Applications/ChatGPT.app/Contents/Resources/node"; do
    if [[ -x "$candidate" ]]; then
      export PATH="${candidate:h}:$PATH"
      break
    fi
  done
fi
if ! command -v node >/dev/null; then
  print 'Для запуска нужен Node.js 22 или новее.'
  exit 1
fi
port="${PORT:-4173}"
address="http://127.0.0.1:$port"
if curl --silent --fail --max-time 1 "$address" | /usr/bin/grep -q '<title>Первый вопрос</title>'; then
  open "$address"
  exit
fi
node --env-file-if-exists=.env server.mjs &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for attempt in {1..30}; do
  kill -0 "$server_pid" 2>/dev/null || break
  if curl --silent --fail --max-time 1 "$address" | /usr/bin/grep -q '<title>Первый вопрос</title>'; then
    open "$address"
    break
  fi
  sleep 0.1
done
wait "$server_pid"
