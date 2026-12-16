import express from 'express';
import http from 'node:http';
import { Server } from 'socket.io';
import { randomInt, randomUUID } from 'node:crypto';
const app=express(),httpServer=http.createServer(app),io=new Server(httpServer);
app.use(express.static('public'));
app.get('/healthz',(_,res)=>res.json({ok:true}));
const rooms=new Map(),auth=new Map();
const score=n=>n===55?7:n%11===0?5:n%10===0?3:n%5===0?2:1;
const delay=t=>new Promise(r=>setTimeout(r,t));
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
function newCode(){let c;do{c=String(randomInt(100000,1000000))}while(rooms.has(c));return c}
function session(socket){const s=auth.get(socket.id),room=rooms.get(s?.code);return room?{room,pid:s.pid}:null}
function broadcast(room){
 io.to(room.code).emit('lobby',{code:room.code,mode:room.mode,phase:room.phase,host:room.host,round:room.round,teamCount:room.teamCount,players:room.players.map(p=>({id:p.id,name:p.name,team:p.team,connected:p.connected,score:room.scores[p.id]||0}))});
 for(const p of room.players){if(!p.socket)continue;const g=room.games[p.team];
 io.to(p.socket).emit('state',{phase:room.phase,mode:room.mode,round:room.round,turn:g?.turn||0,team:p.team,players:room.players.filter(x=>x.team===p.team).map(x=>({id:x.id,name:x.name,score:room.scores[x.id]||0})),rows:g?.rows||[],hand:g?.hands[p.id]||[],submitted:!!g?.selected[p.id],ready:g?Object.keys(g.selected):[],event:g?.event||null,choice:g?.choice?.pid===p.id});
 }
}
function makeTeams(room){const ps=shuffle(room.players.filter(p=>p.id!==room.host));room.teamCount=Math.ceil(ps.length/5);ps.forEach((p,i)=>p.team=i%room.teamCount)}
function beginRound(room){room.round++;room.games={};for(let t=0;t<room.teamCount;t++){const ps=room.players.filter(p=>p.team===t),deck=shuffle(Array.from({length:104},(_,i)=>i+1)),hands={};for(const p of ps)hands[p.id]=deck.splice(0,10).sort((a,b)=>a-b);room.games[t]={hands,rows:deck.splice(0,4).map(n=>[n]),turn:1,selected:{},event:null,choice:null}}room.phase='choose';broadcast(room);timer(room)}
function timer(room){clearTimeout(room.timer);room.timer=setTimeout(()=>{if(room.phase!=='choose')return;for(const g of Object.values(room.games))for(const [id,hand] of Object.entries(g.hands))if(!g.selected[id])g.selected[id]=hand[0];broadcast(room);resolveIfReady(room)},30000)}
function resolveIfReady(room){if(room.phase!=='choose')return;if(Object.values(room.games).every(g=>Object.keys(g.selected).length===Object.keys(g.hands).length))resolveTurn(room)}
async function resolveTurn(room){room.phase='reveal';clearTimeout(room.timer);broadcast(room);await delay(3000);
await Promise.all(Object.values(room.games).map(async g=>{
 const entries=Object.entries(g.selected).map(([pid,n])=>({pid,n})).sort((a,b)=>a.n-b.n);
 for(const {pid,n} of entries){
  const fits=g.rows.map((r,i)=>({i,d:n-r.at(-1)})).filter(x=>x.d>0).sort((a,b)=>a.d-b.d);
  let row=fits[0]?.i,forced=row===undefined;
  if(forced){g.choice={pid,n};g.event={type:'choose',pid,n};broadcast(room);await new Promise(ok=>{g.choiceDone=ok;g.choiceTimer=setTimeout(()=>{g.choice=null;g.choiceIndex=g.rows.map((r,i)=>({i,v:r.reduce((a,x)=>a+score(x),0)})).sort((a,b)=>a.v-b.v||a.i-b.i)[0].i;ok()},12000)});row=g.choiceIndex;g.choiceIndex=undefined}
  const taken=forced||g.rows[row].length===5?[...g.rows[row]]:[];
  if(taken.length)g.rows[row]=[n];else g.rows[row].push(n);
  room.scores[pid]=(room.scores[pid]||0)+taken.reduce((a,x)=>a+score(x),0);
  g.hands[pid]=g.hands[pid].filter(x=>x!==n);
  g.event={type:'place',pid,n,row,taken,gained:taken.reduce((a,x)=>a+score(x),0),has55:taken.includes(55),high:Math.max(0,...taken.map(score))};
  broadcast(room);await delay(taken.length?2600:1100);
 }
 g.selected={};g.event=null;g.turn++;
}));
if(room.phase!=='reveal')return;
if(Object.values(room.games).every(g=>g.turn>10)){room.phase='break';broadcast(room);
const done=room.mode==='rounds'?room.round>=3:Object.values(room.scores).some(s=>s>=66);
if(done){room.phase='done';broadcast(room)}else{await delay(10000);if(room.phase==='break')beginRound(room)}
}else{room.phase='choose';broadcast(room);timer(room)}
}
io.on('connection',socket=>{
 socket.on('create',(opts={},ack)=>{const code=newCode(),token=randomUUID(),id=randomUUID(),p={id,name:'교사',team:-1,socket:socket.id,connected:true,token},room={code,host:id,players:[p],teamCount:0,mode:opts.mode==='66'?'66':'rounds',round:0,phase:'lobby',scores:{},games:{}};rooms.set(code,room);auth.set(socket.id,{code,pid:id});socket.join(code);ack?.({ok:true,code,pid:id,token});broadcast(room)});
 socket.on('join',(opts={},ack)=>{const room=rooms.get(String(opts.code||'')),name=String(opts.name||'').trim().slice(0,14);if(!room||room.phase!=='lobby')return ack?.({ok:false,error:'입장할 수 없는 방입니다.'});if(!name||room.players.some(p=>p.name===name)||room.players.length>=31)return ack?.({ok:false,error:'이름이 중복되었거나 인원이 초과되었습니다.'});const id=randomUUID(),token=randomUUID();room.players.push({id,token,name,team:-1,socket:socket.id,connected:true});auth.set(socket.id,{code:room.code,pid:id});socket.join(room.code);ack?.({ok:true,code:room.code,pid:id,token});broadcast(room)});
 socket.on('resume',(data={},ack)=>{const room=rooms.get(data.code),p=room?.players.find(x=>x.id===data.pid);if(!p||p.token!==data.token)return ack?.({ok:false});p.socket=socket.id;p.connected=true;auth.set(socket.id,{code:room.code,pid:p.id});socket.join(room.code);ack?.({ok:true});broadcast(room)});
 socket.on('leaveLobby',(ack)=>{const s=session(socket);if(!s||s.room.phase!=='lobby')return ack?.({ok:false,error:'대기실에서만 나갈 수 있습니다.'});const r=s.room;if(s.pid===r.host){io.to(r.code).emit('roomClosed');for(const p of r.players){if(p.socket)auth.delete(p.socket)}io.in(r.code).socketsLeave(r.code);rooms.delete(r.code)}else{r.players=r.players.filter(p=>p.id!==s.pid);auth.delete(socket.id);socket.leave(r.code);broadcast(r)}ack?.({ok:true})});
 socket.on('mode',v=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby')return;s.room.mode=v==='66'?'66':'rounds';broadcast(s.room)});
 socket.on('teams',data=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby')return;const room=s.room;if(data?.auto)makeTeams(room);else if(data?.assign){for(const p of room.players.filter(x=>x.id!==room.host)){const t=Number(data.assign[p.id]);if(Number.isInteger(t)&&t>=0&&t<8)p.team=t}room.teamCount=Math.max(0,...room.players.map(p=>p.team))+1}broadcast(room)});
 socket.on('start',()=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby')return;const room=s.room,ps=room.players.filter(p=>p.id!==room.host);if(ps.length<15||ps.length>30)return socket.emit('failure','학생 수는 15~30명이어야 합니다.');if(ps.some(p=>p.team<0))makeTeams(room);const counts=Array.from({length:room.teamCount},(_,i)=>ps.filter(p=>p.team===i).length);if(counts.some(n=>n<4||n>6))return socket.emit('failure','각 팀은 4~6명이어야 합니다.');room.scores=Object.fromEntries(ps.map(p=>[p.id,0]));beginRound(room)});
 socket.on('submit',n=>{const s=session(socket);if(!s||s.room.phase!=='choose'||s.pid===s.room.host)return;const p=s.room.players.find(x=>x.id===s.pid),g=s.room.games[p.team];if(!g?.hands[p.id]?.includes(n))return;g.selected[p.id]=n;broadcast(s.room);resolveIfReady(s.room)});
 socket.on('chooseRow',row=>{const s=session(socket);if(!s)return;const p=s.room.players.find(x=>x.id===s.pid),g=s.room.games[p?.team];if(g?.choice?.pid!==s.pid||!Number.isInteger(row)||row<0||row>3)return;clearTimeout(g.choiceTimer);g.choice=null;g.choiceIndex=row;g.choiceDone?.()});
 socket.on('restart',opts=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='done')return;const r=s.room;r.phase='lobby';r.round=0;r.games={};r.scores={};if(opts?.remix){r.teamCount=0;r.players.forEach(p=>p.team=-1)}broadcast(r)});
 socket.on('disconnect',()=>{const s=session(socket);if(s){const p=s.room.players.find(x=>x.id===s.pid);if(p?.socket===socket.id){p.connected=false;p.socket=null;broadcast(s.room)}}auth.delete(socket.id)});
});
httpServer.listen(process.env.PORT||3000,'0.0.0.0');