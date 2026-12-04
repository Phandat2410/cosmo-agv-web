import { DurableObject } from "cloudflare:workers";
import {validate} from "./validation.js";
export default {async fetch(request,env){
 const u=new URL(request.url);
 if(u.pathname!=="/ws")return env.ASSETS.fetch(request);
 if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket")return new Response("WebSocket required",{status:426});
 if(request.headers.get("Origin")!==u.origin)return new Response("Origin denied",{status:403});
 const session=u.searchParams.get("session")||"",role=u.searchParams.get("role");
 if(!/^cosmo-[a-f0-9]{32}$/.test(session)||!["pc","phone"].includes(role))return new Response("Invalid session or role",{status:400});
 return env.SESSION_RELAY.get(env.SESSION_RELAY.idFromName(session)).fetch(request);
}};
export class SessionRelay extends DurableObject{
 live(role){return this.ctx.getWebSockets(role).filter(s=>s.readyState===1);}
 broadcast(role,m){for(const s of this.live(role))try{s.send(JSON.stringify(m));}catch{}}
 async fetch(request){
  const u=new URL(request.url),role=u.searchParams.get("role"),token=u.searchParams.get("owner")||"";
  return this.ctx.blockConcurrencyWhile(async()=>{
   if(await this.ctx.storage.get("revoked"))return new Response("Revoked",{status:410});
   const owner=await this.ctx.storage.get("owner");
   if(role==="pc"){if(!/^[a-f0-9]{32}$/.test(token)||(owner&&owner!==token))return new Response("Denied",{status:403});if(!owner)await this.ctx.storage.put("owner",token);}
   else if(!owner||!this.live("pc").length)return new Response("Owner offline",{status:403});
   if(this.live(role).length)return new Response("Role occupied",{status:409});
   const [client,server]=Object.values(new WebSocketPair());
   this.ctx.acceptWebSocket(server,[role]);
   server.serializeAttachment({role,count:0,window:0});
   if(role==="pc")server.send(JSON.stringify({type:"status",phoneConnected:!!this.live("phone").length}));
   else this.broadcast("pc",{type:"status",phoneConnected:true});
   return new Response(null,{status:101,webSocket:client});
  });
 }
 async webSocketMessage(ws,raw){
  const a=ws.deserializeAttachment();
  if(!a||a.closed||typeof raw!=="string"||raw.length>4096)return;
  let m;try{m=JSON.parse(raw);}catch{return;}
  if(!validate(a.role,m)||await this.ctx.storage.get("revoked"))return;
  const now=Date.now();if(now-a.window>=1000){a.window=now;a.count=0;}a.count++;ws.serializeAttachment(a);
  if(a.count>40&&m.type!=="estop"&&m.type!=="revoke")return;
  if(a.role==="pc"&&m.type==="revoke"){await this.ctx.storage.put("revoked",true);this.broadcast("pc",{type:"revoked"});for(const role of ["phone","pc"])for(const s of this.live(role))try{s.close(4003,"QR revoked");}catch{}return;}
  if(a.role==="phone"&&!this.live("pc").length)return;
  this.broadcast(a.role==="pc"?"phone":"pc",m);
 }
 webSocketClose(ws){this.disconnect(ws);}
 webSocketError(ws){this.disconnect(ws);}
 disconnect(ws){const a=ws.deserializeAttachment();if(!a||a.closed)return;a.closed=true;ws.serializeAttachment(a);if(a.role==="pc"){for(const s of this.live("phone"))try{s.close(4003,"Owner offline");}catch{}}else if(!this.live("phone").some(s=>s!==ws))this.broadcast("pc",{type:"status",phoneConnected:false});}
}
