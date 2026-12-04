// Integration helpers; call from the existing V2.1 transport/UI, not directly from a robot.
export function renderComBadge(el,connected){el.textContent=connected?'CONNECT':'DISCONNECTED';el.classList.toggle('connected',!!connected);el.setAttribute('aria-label',connected?'Đã mở cổng Serial':'Chưa kết nối Serial');}
export function newJoystickSession(random=()=>crypto.getRandomValues(new Uint8Array(16))){const hex=()=>Array.from(random(),n=>n.toString(16).padStart(2,'0')).join('');return {session:'cosmo-'+hex(),owner:hex()};}
// Await a verified stopped state BEFORE calling this helper. Old reconnect handlers
// must also check their generation. Server must close old guest on owner disconnect.
export function retireRelay(socket){if(!socket)return;socket.onopen=socket.onmessage=socket.onerror=socket.onclose=null;try{socket.close(1000,'QR replaced');}catch{}}
