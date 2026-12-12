import {readFile,writeFile,rename} from 'node:fs/promises';
const file=new URL('.search-memory.json',import.meta.url);
export const identity=value=>String(value || '').toLowerCase().replace('://www.', '://').replace(/\/$/,'');
export async function loadMemory(){
  try {const data=JSON.parse(await readFile(file,'utf8'));return {delivered:data.delivered || [],cursors:data.cursors || {},profiles:data.profiles || {}};}
  catch(error){if(error.code!=='ENOENT')throw error;return {delivered:[],cursors:{},profiles:{}};}
}
export async function saveMemory(memory){
  const tmp=new URL('.search-memory.tmp',import.meta.url);
  await writeFile(tmp,JSON.stringify(memory),{mode:0o600});await rename(tmp,file);
}
