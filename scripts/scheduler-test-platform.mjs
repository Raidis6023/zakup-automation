import {rename} from 'node:fs/promises';
// Test processes only. Windows terminates a child immediately on kill(),
// so route the stop request through the real scheduler's SIGTERM listener.
export const testStdio=process.platform==="win32"?["ignore","pipe","pipe","ipc"]:["ignore","pipe","pipe"];
export function stopRunner(child){
 if(process.platform==="win32")child.send("stop");
 else child.kill("SIGTERM");
}
// A simultaneous read can temporarily block renaming a test journal on Windows.
function withRetry(original){
 return async(...args)=>{
  for(let attempt=0;;attempt++){
   try{return await original(...args);}
   catch(error){
    if(!["EPERM","EBUSY"].includes(error.code)||attempt>=8)throw error;
    await new Promise(resolve=>setTimeout(resolve,12));
   }
  }
 };
}
export const replaceClock=process.platform==="win32"?withRetry(rename):rename;
export const windowsFixture=process.platform!=="win32"?"":`
  import fs from "node:fs/promises";
  import {syncBuiltinESMExports} from "node:module";
  fs.rename=(${withRetry.toString()})(fs.rename);
  syncBuiltinESMExports();
  process.once('message',m=>{if(m==='stop'){process.disconnect();process.emit('SIGTERM');}});
`;
