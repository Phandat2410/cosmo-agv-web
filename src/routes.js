// Explicit HTML routes; Wrangler assets.html_handling must be "none".
const VERSION = '2.2.8';
const REQUIRED = ['/index.html', '/app.js', '/style.css', '/joystick.html',
  '/core/plot.js', '/core/grid.js', '/core/tracker.js', '/core/tracking-client.js', '/core/tracking-worker.js', '/core/safety.js', '/core/serial.js', '/core/protocol.js'];

function json(data, status=200) {
  return Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
}
function assetRequest(request, path, method=request.method) {
  const url = new URL(request.url);
  url.pathname = path;
  return new Request(url, {method, headers:request.headers});
}
export async function handleRequest(request, env) {
  const u = new URL(request.url);
  if (u.pathname === '/camera.html' || u.pathname === '/camera' || u.pathname === '/camera/') {
    return new Response('Remote camera disabled', {status:410});
  }
  if (u.pathname === '/ws') {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required',{status:426});
    if (request.headers.get('Origin') !== u.origin) return new Response('Origin denied',{status:403});
    const session=u.searchParams.get('session')||'', role=u.searchParams.get('role');
    if (!/^cosmo-[a-f0-9]{32}$/.test(session)||!['pc','phone'].includes(role)) return new Response('Invalid session',{status:400});
    return env.SESSION_RELAY.get(env.SESSION_RELAY.idFromName(session)).fetch(request);
  }
  if (!['GET','HEAD'].includes(request.method)) return new Response('Method not allowed',{status:405,headers:{Allow:'GET, HEAD'}});
  if (u.pathname === '/healthz') {
    const missing=[];
    for (const path of REQUIRED) {
      try { if (!(await env.ASSETS.fetch(assetRequest(request,path,'HEAD'))).ok) missing.push(path); }
      catch { missing.push(path); }
    }
    return json({app:'COSMO AGV',version:VERSION,assets:missing.length?'incomplete':'ok',missing},missing.length?503:200);
  }
  if (!env.ASSETS?.fetch) return new Response('Static assets binding missing. Deploy with wrangler.jsonc.',{status:503});
  const path = u.pathname === '/' ? '/index.html' : ['/joystick','/joystick/'].includes(u.pathname) ? '/joystick.html' : u.pathname;
  const response = await env.ASSETS.fetch(assetRequest(request,path));
  // A missing home page indicates an incomplete deployment, not a missing user route.
  if (path === '/index.html' && response.status === 404) {
    return new Response('COSMO AGV: index.html missing from deployed assets. Check public/ and redeploy. See /healthz.',{status:503,headers:{'Cache-Control':'no-store'}});
  }
  return response;
}
