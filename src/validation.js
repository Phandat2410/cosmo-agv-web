export function validate(role,m){
 if(!m||typeof m!=='object'||Array.isArray(m))return false;
 if(role==='pc')return m.type==='revoke'||(m.type==='mode'&&['MANUAL','AUTO'].includes(m.mode))||(m.type==='control'&&typeof m.enabled==='boolean'&&['MANUAL','AUTO'].includes(m.mode)&&(!m.enabled||/^[a-f0-9]{32}$/.test(m.lease||'')));
 if(role==='phone')return m.type==='estop'||(m.type==='joy'&&typeof m.active==='boolean'&&Number.isFinite(m.v)&&Number.isFinite(m.w)&&Math.abs(m.v)<=0.5&&Math.abs(m.w)<=1.5&&(m.active||(!m.v&&!m.w))&&/^[a-f0-9]{32}$/.test(m.lease||''));
 return false;
}
