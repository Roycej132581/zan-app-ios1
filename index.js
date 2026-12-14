// Silly Development's short startup entrypoint. Credentials belong in the host's environment, never Git.
async function main(){
  try {
    const {existsSync}=await import('node:fs');
    if(existsSync('.env'))process.loadEnvFile('.env');
    const {configuration,supervise}=await import('./qq-shop/bot-runtime.mjs');
    const config=configuration(process.env);
    const stop=new AbortController();
    for(const s of ['SIGINT','SIGTERM'])process.once(s,()=>stop.abort());
    await supervise({config,signal:stop.signal});
  }catch{
    console.error('Bot setup incomplete or runtime failed. Check the server environment variable names and Node.js 22.');
    process.exitCode=1;
  }
}
main();
