import express from 'express';
import http from 'node:http';
import { Server } from 'socket.io';
import { randomInt, randomUUID } from 'node:crypto';
import { initialTeamCount, standings, nextLeagueGroups } from './league.js';
const app=express(),httpServer=http.createServer(app),io=new Server(httpServer);
// Media is identical across screen redraws. Keep it in browser cache for a day;
// entry HTML must still load fresh so game updates are picked up immediately.
app.use(express.static('public',{setHeaders(res,path){
 res.setHeader('Cache-Control',/\.(webp|mp3)$/i.test(path)?'public, max-age=86400':'no-store');
}}));
app.get('/healthz',(_,res)=>res.json({ok:true}));
const rooms=new Map(),auth=new Map();
const score=n=>n===55?7:n%11===0?5:n%10===0?3:n%5===0?2:1;
const delay=t=>new Promise(r=>setTimeout(r,t));
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
function newCode(){let c;do{c=String(randomInt(100000,1000000))}while(rooms.has(c));return c}
function session(socket){const s=auth.get(socket.id),room=rooms.get(s?.code);return room?{room,pid:s.pid}:null}
const league=r=>r.format==='league';
function teamLabel(r,t){return r.teamMeta?.[t]?.label||((t+1)+'팀')}
// Keep the latest payload per player and connection. Always send a complete
// snapshot when reconnecting; skip only identical snapshots, never game events.
const sentSnapshots=new WeakMap();
function sendChanged(p,event,payload){
 if(!p.socket)return;
 let sent=sentSnapshots.get(p);
 if(!sent||sent.socket!==p.socket){sent={socket:p.socket};sentSnapshots.set(p,sent)}
 const serialized=JSON.stringify(payload);
 if(sent[event]===serialized)return;
 io.to(p.socket).emit(event,payload);
 sent[event]=serialized;
}
function broadcast(room){
 const players=room.players.map(p=>({id:p.id,name:p.name,team:p.team,connected:p.connected,score:room.scores[p.id]||0}));
 const teams=Object.entries(room.games).map(([id,g])=>({id:Number(id),phase:g.phase,round:g.round,turn:g.turn,standings:g.standings||[]}));
 const fullLobby={code:room.code,test:room.test,mode:room.mode,format:room.format,stage:room.stage,phase:room.phase,host:room.host,round:room.round,teamMeta:room.teamMeta,previous:room.previous,leaguePlanCount:initialTeamCount(room.players.length-1),teams,teamCount:room.teamCount,players};
 const teamMembers=new Map();
 for(const p of players){if(!teamMembers.has(p.team))teamMembers.set(p.team,[]);teamMembers.get(p.team).push(p)}
 for(const p of room.players){
  if(!p.socket)continue;
  const g=room.games[p.team];
  // The teacher sees the entire class. Students only see their assigned team
  // (and their previous league result), as required by their current UI.
  const myPlayers=teamMembers.get(p.team)||[];
  const previous=room.previous.filter(t=>t.standings.some(x=>x.id===p.id));
  const lobby=p.id===room.host?fullLobby:{...fullLobby,players:p.team<0?myPlayers.filter(x=>x.id===p.id):myPlayers,teams:teams.filter(t=>t.id===p.team),previous};
  sendChanged(p,'lobby',lobby);
  sendChanged(p,'state',{phase:g?.phase||room.phase,mode:room.mode,format:room.format,stage:room.stage,teamLabel:teamLabel(room,p.team),standings:g?.standings||[],previous:room.previous?.flatMap(t=>t.standings).find(x=>x.id===p.id)||null,round:g?.round||0,deadline:g?.deadline||0,revealed:g?.phase==='reveal'?g.selected:{},turn:g?.turn||0,team:p.team,players:(p.team<0?[{id:p.id,name:p.name,score:room.scores[p.id]||0}]:myPlayers.map(({id,name,score})=>({id,name,score}))),rows:g?.rows||[],hand:g?.hands[p.id]||[],submitted:!!g?.selected[p.id],ready:g?Object.keys(g.selected):[],event:g?.event||null,choicePid:g?.choice?.pid||null,choice:g?.choice?.pid===p.id});
 }
}
function makeTeams(room){const ps=shuffle(room.players.filter(p=>p.id!==room.host));room.teamCount=initialTeamCount(ps.length);ps.forEach((p,i)=>p.team=i%room.teamCount);room.teamMeta=Array.from({length:room.teamCount},(_,i)=>({tier:'qualifier',label:(i+1)+'팀'}))}
function resetLeague(r){r.stage=1;r.previous=[];r.teamMeta=[];if(league(r)){r.teamCount=0;r.players.forEach(p=>p.team=-1)}}
function finishTeam(r,g){
 if(!active(r,g))return;
 g.phase='done';g.event=null;g.selected={};g.deadline=0;
 if(league(r))g.standings=standings(r.players.filter(p=>p.team===g.team),r.scores);
 if(Object.values(r.games).length===r.teamCount&&Object.values(r.games).every(x=>x.phase==='done')){
   if(league(r)&&r.stage<3){
     const previous=Object.values(r.games).sort((a,b)=>a.team-b.team).map(x=>({team:x.team,label:teamLabel(r,x.team),tier:r.teamMeta[x.team]?.tier||'qualifier',standings:x.standings}));
     const groups=nextLeagueGroups(r.stage,r.players.filter(p=>p.id!==r.host),previous);
     groups.forEach((group,i)=>group.members.forEach(p=>p.team=i));
     r.previous=previous;r.stage++;r.teamCount=groups.length;r.teamMeta=groups.map(({tier,label})=>({tier,label}));r.games={};r.scores={};r.phase='intermission';
   }else r.phase='done';
 }
 broadcast(r);
}
function active(r,g){return rooms.get(r.code)===r&&r.games[g.team]===g}
function beginRound(r,t,round=1){const ps=r.players.filter(p=>p.team===t),deck=shuffle(Array.from({length:104},(_,i)=>i+1)),hands={};for(const p of ps)hands[p.id]=deck.splice(0,10).sort((a,b)=>a-b);const g={team:t,round,hands,rows:deck.splice(0,4).map(n=>[n]),turn:1,selected:{},event:null,choice:null};r.games[t]=g;r.phase='choose';timer(r,g)}
function timer(r,g){g.phase='choose';g.deadline=Date.now()+30000;broadcast(r);g.timer=setTimeout(()=>{if(!active(r,g)||g.phase!=='choose')return;for(const [id,h] of Object.entries(g.hands))if(!g.selected[id])g.selected[id]=h[randomInt(h.length)];resolveTurn(r,g)},30000)}
function resolveIfReady(r,g){if(g.phase==='choose'&&Object.keys(g.selected).length===Object.keys(g.hands).length)resolveTurn(r,g)}
async function resolveTurn(r,g){if(!active(r,g)||g.phase!=='choose')return;clearTimeout(g.timer);g.phase='countdown';g.deadline=Date.now()+2000;broadcast(r);await delay(2000);if(!active(r,g))return;g.phase='reveal';broadcast(r);await delay(1000);
for(const {pid,n} of Object.entries(g.selected).map(([pid,n])=>({pid,n})).sort((a,b)=>a.n-b.n)){if(!active(r,g))return;const fits=g.rows.map((row,i)=>({i,d:n-row.at(-1)})).filter(x=>x.d>0).sort((a,b)=>a.d-b.d);let row=fits[0]?.i,forced=row===undefined;if(forced){g.choice={pid,n};g.event=null;g.deadline=Date.now()+12000;broadcast(r);await new Promise(ok=>{g.choiceDone=ok;g.choiceTimer=setTimeout(()=>{g.choice=null;g.choiceIndex=g.rows.map((row,i)=>({i,v:row.reduce((a,x)=>a+score(x),0)})).sort((a,b)=>a.v-b.v)[0].i;ok()},12000)});if(!active(r,g))return;row=g.choiceIndex}
const before=[...g.rows[row]],taken=forced||before.length===5?before:[],gained=taken.reduce((a,x)=>a+score(x),0);g.event={id:randomUUID(),type:'place',pid,n,row,before,taken,gained,has55:taken.includes(55),high:Math.max(0,...taken.map(score))};if(taken.length)g.rows[row]=[n];else g.rows[row].push(n);r.scores[pid]=(r.scores[pid]||0)+gained;g.hands[pid]=g.hands[pid].filter(x=>x!==n);broadcast(r);await delay(taken.length?3000:1100);if(!active(r,g))return;if(r.mode==='66'&&r.scores[pid]>=66){finishTeam(r,g);return;}}
if(!active(r,g))return;g.selected={};g.event=null;g.turn++;if(g.turn>10){g.phase='break';const done=r.mode==='rounds'?g.round>=3:Object.keys(g.hands).some(id=>r.scores[id]>=66);if(done){finishTeam(r,g)}else{broadcast(r);await delay(10000);if(active(r,g))beginRound(r,g.team,g.round+1)}}else timer(r,g)}
io.on('connection',socket=>{
 socket.on('create',(opts={},ack)=>{const pin=process.env.TEACHER_PIN;if(!pin||typeof opts.pin!=='string'||opts.pin!==pin)return ack?.({ok:false,error:'교사 암호가 올바르지 않습니다.'});const code=newCode(),token=randomUUID(),id=randomUUID(),p={id,name:'교사',team:-1,socket:socket.id,connected:true,token},room={code,host:id,players:[p],teamCount:0,test:opts.test===true,mode:opts.mode==='66'?'66':'rounds',format:!opts.test&&opts.format==='league'?'league':'normal',stage:1,teamMeta:[],previous:[],round:0,phase:'lobby',scores:{},games:{}};rooms.set(code,room);auth.set(socket.id,{code,pid:id});socket.join(code);ack?.({ok:true,code,pid:id,token});broadcast(room)});
 socket.on('join',(opts={},ack)=>{const room=rooms.get(String(opts.code||'')),name=String(opts.name||'').trim().slice(0,14);if(!room||room.phase!=='lobby')return ack?.({ok:false,error:'입장할 수 없는 방입니다.'});if(room.test&&room.players.length>=2)return ack?.({ok:false,error:'2인 테스트 방이 가득 찼습니다.'});if(!name||room.players.some(p=>p.name===name)||room.players.length>=31)return ack?.({ok:false,error:'이름이 중복되었거나 인원이 초과되었습니다.'});const id=randomUUID(),token=randomUUID();room.players.push({id,token,name,team:-1,socket:socket.id,connected:true});auth.set(socket.id,{code:room.code,pid:id});socket.join(room.code);ack?.({ok:true,code:room.code,pid:id,token});broadcast(room)});
 socket.on('resume',(data={},ack)=>{const room=rooms.get(data.code),p=room?.players.find(x=>x.id===data.pid);if(!p||p.token!==data.token)return ack?.({ok:false});p.socket=socket.id;p.connected=true;sentSnapshots.delete(p);auth.set(socket.id,{code:room.code,pid:p.id});socket.join(room.code);ack?.({ok:true});broadcast(room)});
 socket.on('leaveLobby',(ack)=>{const s=session(socket);if(!s)return ack?.({ok:false,error:'방을 찾을 수 없습니다.'});const member=s.room.players.find(p=>p.id===s.pid);if(league(s.room)&&!['lobby','done'].includes(s.room.phase))return ack?.({ok:false,error:'리그가 끝날 때까지 방을 나갈 수 없습니다. 재접속은 가능합니다.'});if(s.room.phase!=='lobby'&&(s.pid===s.room.host||s.room.games[member?.team]?.phase!=='done'))return ack?.({ok:false,error:'진행 중인 팀에서는 나갈 수 없습니다.'});const r=s.room;if(s.pid===r.host){io.to(r.code).emit('roomClosed');for(const p of r.players){if(p.socket)auth.delete(p.socket)}io.in(r.code).socketsLeave(r.code);rooms.delete(r.code)}else{r.players=r.players.filter(p=>p.id!==s.pid);auth.delete(socket.id);socket.leave(r.code);broadcast(r)}ack?.({ok:true})});
 socket.on('format',v=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby'||s.room.test)return;const r=s.room;r.format=v==='league'?'league':'normal';r.teamCount=0;r.players.forEach(p=>p.team=-1);resetLeague(r);broadcast(r)});
 socket.on('mode',v=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby')return;s.room.mode=v==='66'?'66':'rounds';broadcast(s.room)});
 socket.on('teams',data=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='lobby')return;const room=s.room;if(data?.auto)makeTeams(room);else if(data?.assign){for(const p of room.players.filter(x=>x.id!==room.host)){const t=Number(data.assign[p.id]);if(Number.isInteger(t)&&t>=0&&t<8)p.team=t}room.teamCount=Math.max(0,...room.players.map(p=>p.team))+1;room.teamMeta=Array.from({length:room.teamCount},(_,i)=>({tier:'qualifier',label:(i+1)+'팀'}))}broadcast(room)});
 socket.on('start',()=>{const s=session(socket);if(!s||s.pid!==s.room.host||!['lobby','intermission'].includes(s.room.phase))return;const room=s.room,ps=room.players.filter(p=>p.id!==room.host);
 if(room.phase==='intermission'){
   if(!league(room)||room.stage<2||room.stage>3)return;
   room.scores=Object.fromEntries(ps.map(p=>[p.id,0]));for(let t=0;t<room.teamCount;t++)beginRound(room,t);return;
 }
 if(room.test){if(ps.length!==1)return socket.emit('failure','테스트 상대 1명이 필요합니다.');room.teamCount=1;room.players.forEach(p=>p.team=0);room.scores=Object.fromEntries(room.players.map(p=>[p.id,0]));beginRound(room,0);return;}if(ps.length<15||ps.length>30)return socket.emit('failure','학생 수는 15~30명이어야 합니다.');if(ps.some(p=>p.team<0))makeTeams(room);const counts=Array.from({length:room.teamCount},(_,i)=>ps.filter(p=>p.team===i).length);if(league(room)){
   if(room.teamCount!==initialTeamCount(ps.length)||counts.some(n=>n<4||n>7))return socket.emit('failure','리그 예선은 '+initialTeamCount(ps.length)+'팀, 팀별 4~7명이어야 합니다. 무작위 팀 배정을 이용하세요.');
 }else if(counts.some(n=>n<3||n>6))return socket.emit('failure','각 팀은 3~6명이어야 합니다.');room.scores=Object.fromEntries(ps.map(p=>[p.id,0]));for(let t=0;t<room.teamCount;t++)beginRound(room,t)});
 socket.on('submit',n=>{const s=session(socket);if(!s||(s.pid===s.room.host&&!s.room.test))return;const p=s.room.players.find(x=>x.id===s.pid),g=s.room.games[p.team];if(g?.phase!=='choose'||g.selected[p.id]||!g.hands[p.id]?.includes(n))return;g.selected[p.id]=n;broadcast(s.room);resolveIfReady(s.room,g)});
 socket.on('chooseRow',row=>{const s=session(socket);if(!s)return;const p=s.room.players.find(x=>x.id===s.pid),g=s.room.games[p?.team];if(g?.choice?.pid!==s.pid||!Number.isInteger(row)||row<0||row>3)return;clearTimeout(g.choiceTimer);g.choice=null;g.choiceIndex=row;g.choiceDone?.()});
 socket.on('restartTeam',t=>{const s=session(socket);if(!s||s.pid!==s.room.host||!s.room.games[t])return;const r=s.room,g=r.games[t];if(league(r)&&g.phase==='done')return socket.emit('failure','리그에서 종료된 팀은 다시 시작할 수 없습니다.');clearTimeout(g.timer);clearTimeout(g.choiceTimer);g.choiceDone?.();for(const p of r.players.filter(p=>p.team===t))r.scores[p.id]=0;beginRound(r,t)});
 socket.on('stopGame',ack=>{const s=session(socket);if(!s||s.pid!==s.room.host)return ack?.({ok:false});const r=s.room,old=Object.values(r.games);r.games={};r.phase='lobby';r.round=0;r.scores={};if(league(r))resetLeague(r);for(const g of old){clearTimeout(g.timer);clearTimeout(g.choiceTimer);g.choiceDone?.()}broadcast(r);ack?.({ok:true})});
 socket.on('restart',opts=>{const s=session(socket);if(!s||s.pid!==s.room.host||s.room.phase!=='done')return;const r=s.room;r.phase='lobby';r.round=0;r.games={};r.scores={};if(league(r))resetLeague(r);if(opts?.remix){r.teamCount=0;r.players.forEach(p=>p.team=-1)}broadcast(r)});
 socket.on('disconnect',()=>{const s=session(socket);if(s){const p=s.room.players.find(x=>x.id===s.pid);if(p?.socket===socket.id){p.connected=false;p.socket=null;broadcast(s.room)}}auth.delete(socket.id)});
});
httpServer.listen(process.env.PORT||3000,'0.0.0.0');
