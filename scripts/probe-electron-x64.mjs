import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
const options = {
  default: [],
  gl: ['--use-gl=angle', '--use-angle=gl'],
  swiftshader: ['--use-gl=angle', '--use-angle=swiftshader'],
  swiftshaderWebgl: ['--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'],
  desktop: ['--use-gl=desktop'],
};
for (const [name, flags] of Object.entries(options)) {
  const profile = await mkdtemp('/tmp/merocosm-graphics-');
  const child = spawn(process.argv[2], ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, ...flags, process.argv[3]], { env: { ...process.env, MEROCOSM_DATA_DIR: profile + '/data' }, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '', socket;
  child.stderr.on('data', chunk => { log += chunk; });
  try {
    let url;
    for (let attempt = 0; attempt < 50 && !url && child.exitCode === null; attempt++) {
      const origin = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
      if (origin) { try { url = (await (await fetch('http://127.0.0.1:' + origin + '/json/list', { signal: AbortSignal.timeout(1000) })).json()).find(t => t.type === 'page')?.webSocketDebuggerUrl; } catch {} }
      if (!url) await setTimeout(200);
    }
    if (!url) throw new Error('No desktop page');
    socket = new WebSocket(url);
    await once(socket,'open',{signal:AbortSignal.timeout(5000)});
    const reply = new Promise((resolve,reject) => {
      const timer = globalThis.setTimeout(() => reject(new Error('CDP timed out')), 6000);
      socket.onmessage = ({data}) => { globalThis.clearTimeout(timer); resolve(JSON.parse(data)); };
    });
    socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{returnByValue:true,expression:`(() => {const gl=document.createElement('canvas').getContext('webgl2'); if (!gl) return false; const ext=gl.getExtension('WEBGL_debug_renderer_info'); return ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);})()`}}));
    console.log(name, (await reply).result?.result?.value, log.match(/.*(?:Vulkan error|EGL_NOT_INITIALIZED|WebGL2 blocklisted).*/)?.[0]);
  } catch (cause) { console.log(name, cause.message, log.slice(0,800)); }
  finally {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) { const exited=once(child,'exit');process.kill(-child.pid, 'SIGKILL');await exited; }
    await rm(profile,{recursive:true,force:true});
  }
}
