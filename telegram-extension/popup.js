document.querySelector('#off').onclick=async()=>{await chrome.storage.local.clear();document.querySelector('#off').textContent='Отключено';};
