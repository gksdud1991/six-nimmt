import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomInt,randomUUID} from 'node:crypto';
import {initialTeamCount,standings,nextLeagueGroups} from '../league.js';

function harness(){
 let onConnection,staticOptions;
 const emissions=[];
 const io={on:(event,fn)=>{if(event==='connection')onConnection=fn},to:target=>({emit:(event,data)=>emissions.push({target,event,data})}),in:()=>({socketsLeave(){}})};
 const express=Object.assign(()=>({use(){},get(){}}),{static(_dir,options){staticOptions=options}});
 const source=fs.readFileSync(new URL('../server.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
 const context={express,http:{createServer:()=>({listen(){}})},Server:function(){return io},randomInt,randomUUID,initialTeamCount,standings,nextLeagueGroups,process:{env:{TEACHER_PIN:'test-pin'}},setTimeout:()=>1,clearTimeout(){},console};
 vm.runInNewContext(source+'\nglobalThis.testApi={rooms,finishTeam,beginRound};',context);
 const connect=()=>{const handlers={},errors=[],socket={id:randomUUID(),join(){},leave(){},on:(e,f)=>handlers[e]=f,emit:(e,d)=>errors.push({e,d})};onConnection(socket);return {send:(e,...a)=>handlers[e](...a),socket,errors}};
 const create=(n,opts={})=>{
   const host=connect();let result;
   host.send('create',{pin:'test-pin',format:'league',...opts},r=>result=r);
   assert.equal(result.ok,true);
   const room=context.testApi.rooms.get(result.code),students=[];
   for(let i=0;i<n;i++){let joined;const s=connect();s.send('join',{code:result.code,name:'학생'+i},r=>joined=r);assert.equal(joined.ok,true);students.push({s,...joined})}
   return {host,room,students};
 };
 return {create,finishTeam:context.testApi.finishTeam,beginRound:context.testApi.beginRound,connect,emissions,cacheControl:path=>{let value;staticOptions.setHeaders({setHeader:(header,v)=>{if(header==="Cache-Control")value=v}},path);return value}};
}
function countGroups(room){return Array.from({length:room.teamCount},(_,i)=>room.players.filter(p=>p.team===i).length)}
function complete(h,room,host){
 const games=Object.values(room.games),priorStage=room.stage;
 const expected=new Map();
 for(let i=0;i<games.length;i++){
   const g=games[i],ps=room.players.filter(p=>p.team===g.team);
   ps.forEach((p,j)=>room.scores[p.id]=j);
   if(room.format==='league')ps.forEach((p,j)=>expected.set(p.id,priorStage===1?(j<2?'upper':'lower'):room.teamMeta[p.team].tier==='upper'?(j<2?'gold':'silver'):(j<2?'silver':'bronze')));
   h.finishTeam(room,g);
   if(i<games.length-1){assert.equal(room.stage,priorStage);assert.notEqual(room.phase,'intermission')}
 }
 if(room.format==='league'&&priorStage<3){
   assert.equal(room.phase,'stageReady');assert.equal(room.stage,priorStage);assert.equal(Object.keys(room.officialResults).length,room.teamCount);
   host.send('advanceStage',{stage:priorStage});assert.equal(room.phase,'intermission');
   for(const p of room.players.filter(p=>p.id!==room.host))assert.equal(room.teamMeta[p.team].tier,expected.get(p.id));
 }
}
test('15–30 students: complete three stages without losing or duplicating any student',()=>{
 for(let n=15;n<=30;n++){
   const h=harness(),{host,room,students}=h.create(n);
   host.send('teams',{auto:true});host.send('start');
   assert.equal(room.phase,'choose');assert.equal(room.teamCount,Math.ceil(n/5));
   for(let stage=1;stage<=3;stage++){
     assert.equal(room.stage,stage);
     const counts=countGroups(room);
     assert.equal(counts.reduce((a,b)=>a+b,0),n);
     assert.ok(counts.every(c=>c>=4&&c<=7||(n===15&&stage===3&&c===2)),JSON.stringify({n,stage,counts}));
     assert.equal(Object.values(room.games).length,room.teamCount);
     assert.equal(new Set(Object.values(room.games).flatMap(g=>Object.keys(g.hands))).size,n);
     complete(h,room,host);
     if(stage<3){
       assert.equal(room.phase,'intermission');assert.equal(Object.keys(room.games).length,0);
       // Joining and leaving are blocked between stages, but session tokens still work.
       let left;students[0].s.send('leaveLobby',r=>left=r);assert.equal(left.ok,false);
       const reconnect=h.connect();let resumed;reconnect.send('resume',students[0],r=>resumed=r);assert.equal(resumed.ok,true);
       host.send('start');assert.equal(room.phase,'choose');assert.ok(Object.values(room.scores).every(x=>x===0));
     }else assert.equal(room.phase,'done');
   }
   host.send('restart',{remix:false});assert.equal(room.stage,1);assert.equal(room.phase,'lobby');assert.ok(room.players.every(p=>p.team===-1));
 }
});
test('19 students produce exactly the requested group sizes and the two promotion groups',()=>{
 const h=harness(),{host,room}=h.create(19);host.send('start');
 assert.deepEqual(countGroups(room).sort((a,b)=>a-b),[4,5,5,5]);
 complete(h,room,host);assert.deepEqual(countGroups(room).sort((a,b)=>a-b),[4,4,5,6]);assert.deepEqual([...room.teamMeta.map(t=>t.tier)],['upper','upper','lower','lower']);
 assert.deepEqual([...room.teamMeta.map(t=>t.label)],['챔피언 리그 1팀','챔피언 리그 2팀','챌린저 리그 1팀','챌린저 리그 2팀']);
 host.send('start');complete(h,room,host);
 assert.deepEqual(countGroups(room).sort((a,b)=>a-b),[4,4,4,7]);assert.deepEqual([...room.teamMeta.map(t=>t.tier)],['gold','silver','silver','bronze']);
 host.send('start');complete(h,room,host);assert.equal(room.phase,'done');
});
test('normal mode stays single-stage and 2-player test format stays normal',()=>{
 let h=harness(),{host,room}=h.create(19,{format:'normal'});host.send('start');assert.equal(room.phase,'choose');complete(h,room,host);assert.equal(room.phase,'done');assert.equal(room.stage,1);
 h=harness();({host,room}=h.create(1,{test:true}));assert.equal(room.format,'normal');host.send('start');assert.equal(room.phase,'choose');assert.equal(Object.keys(room.games[0].hands).length,2);
});
test('exactly two advance even if everyone ties; results retain score and tie status',()=>{
 const ps=Array.from({length:5},(_,i)=>({id:String(i),name:String(i),team:0}));
 const result=standings(ps,{});
 assert.equal(result.filter(p=>p.rank<=2).length,2);
 assert.equal(new Set(result.map(p=>p.id)).size,5);
 assert.ok(result.every(p=>p.tied&&p.score===0));
});
test('stopping an intermission clears league state and restarts from qualifiers',()=>{
 const h=harness(),{host,room}=h.create(19);host.send('start');complete(h,room,host);assert.equal(room.phase,'intermission');
 let stopped;host.send('stopGame',r=>stopped=r);assert.equal(stopped.ok,true);assert.equal(room.phase,'lobby');assert.equal(room.stage,1);assert.equal(room.teamCount,0);assert.equal(room.previous.length,0);assert.equal(Object.keys(room.officialResults).length,0);host.send('start');assert.deepEqual(countGroups(room).sort((a,b)=>a-b),[4,5,5,5]);
});
test('client renders mode selection, new groups, stage controls and waiting results',()=>{
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const script=html.split('<script>')[1].split('</script>')[0].replace(/^\s*\(\(\)=>\{try\{\s*/,'');
 const source=script.split('let personalLobby=false;')[0];
 const context={document:{getElementById:()=>({})},location:{origin:'https://example.test',search:''},URLSearchParams,encodeURIComponent};
 vm.runInNewContext(source+'\nglobalThis.views={enter,hostLobby,leagueHost,leagueWaiting,teamResults,table,set:(l,u,g)=>{lobby=l;user=u;game=g}};',context);
 const v=context.views,L={format:'league',stage:2,phase:'intermission',code:'123456',host:'h',mode:'66',test:false,teamCount:1,leaguePlanCount:4,teamMeta:[{tier:'upper',label:'챔피언 리그 1팀'}],teams:[],players:[{id:'h',name:'교사',team:-1,connected:true},{id:'s',name:'학생',team:0,connected:true,score:0}],previous:[{label:'1팀',standings:[{id:'s',rank:2,score:4,tied:false}]}]};
 assert.match(v.enter(),/리그 모드/);
 v.set({...L,phase:'lobby',stage:1},{pid:'h'},null);assert.match(v.hostLobby(),/경기 모드/);
 v.set(L,{pid:'h'},null);assert.match(v.leagueHost(),/2차 경기 시작/);assert.match(v.leagueHost(),/챔피언 리그 1팀/);
 v.set(L,{pid:'s'},null);assert.match(v.leagueWaiting(),/챔피언 리그 1팀/);assert.match(v.leagueWaiting(),/직전 경기: 1팀 · 2등/);assert.match(v.leagueWaiting(),/교사가 다음 경기를 시작할 때까지/);
 const official=[{id:'s',rank:1,name:'학생',score:0,tied:true}];
 v.set({...L,phase:'choose'},{pid:'s'},{team:0,standings:official,officialStandings:official,players:[]});assert.match(v.teamResults(),/다른 팀의 공식 경기 종료/);assert.match(v.teamResults(),/같은 조로 연습 경기 시작/);assert.match(v.teamResults(),/동점은/);assert.match(v.teamResults(),/공식 순위: <b>1등/);
 v.set({...L,phase:'stageReady',teams:[{id:0,officialDone:true,practice:true,phase:'choose',standings:official,round:1,turn:2}]},{pid:'h'},null);
 assert.match(v.leagueHost(),/모든 팀의 공식 경기 종료/);assert.match(v.leagueHost(),/3차 경기로 이동/);assert.match(v.leagueHost(),/공식 순위 확정 · 연습 경기 중/);
 v.set({...L,phase:'choose',teams:[{id:0,officialDone:false,phase:'choose'}]},{pid:'h'},null);assert.doesNotMatch(v.leagueHost(),/id="advanceStage"/);
 v.set({...L,phase:'stageReady'},{pid:'s'},{team:0,practice:true,standings:[{...official[0],rank:2,score:19}],officialStandings:official,players:[]});
 assert.match(v.teamResults(),/연습 경기 순위/);assert.match(v.teamResults(),/공식 순위: <b>1등/);assert.match(v.teamResults(),/교사가 다음 차전으로 이동/);
 v.set({...L,phase:'choose'},{pid:'s'},{team:0,practice:true,phase:'choose',players:[{id:'s',name:'학생',score:0}],hand:[1],rows:[[2],[3],[4],[5]],ready:[],round:1,turn:1});
 assert.match(v.table(),/연습 경기 · 진출에 영향 없음/);
 v.set({...L,phase:'done'},{pid:'s'},{team:0,standings:official,officialStandings:official,players:[]});assert.doesNotMatch(v.teamResults(),/id="practiceStart"/);
});
test('QR room links show only the student form, bind join, and do not resume unrelated sessions',()=>{
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const source=html.split('<script>')[1].split('</script>')[0].replace(/^\s*\(\(\)=>\{try\{\s*/,'').split('render();const status=')[0];
 function view(search){
   let markup='',elements={};
   const root={querySelector:()=>null,set innerHTML(value){markup=value;elements=Object.fromEntries([...value.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],{}]))},get innerHTML(){return markup}};
   const context={location:{origin:'https://example.test',search},URLSearchParams,document:{getElementById:id=>id==='app'?root:elements[id]||null,querySelectorAll:()=>[],addEventListener(){},body:{querySelector:()=>null}},Audio:class{},setInterval(){},console};
   vm.runInNewContext(source+'\nglobalThis.views={render,canResume,setSocket:s=>{socket=s}};',context);
   context.views.render();
   return {root,elements,views:context.views};
 }
 const qr=view('?room=123456');
 assert.match(qr.root.innerHTML,/학생 · 게임 참여하기/);
 assert.match(qr.root.innerHTML,/value="123456"/);
 assert.doesNotMatch(qr.root.innerHTML,/교사 · 새 게임 만들기|id="create"|id="testCreate"|id="teacherPin"/);
 assert.equal(typeof qr.elements.join.onclick,'function');
 assert.equal(qr.views.canResume({code:'654321',role:'student'}),false);
 assert.equal(qr.views.canResume({code:'123456',role:'teacher'}),false);
 assert.equal(qr.views.canResume({code:'123456',role:'student'}),true);
 let sent;
 qr.elements.code.value='123456';qr.elements.name.value='테스트';
 qr.views.setSocket({emit:(event,payload)=>{sent={event,payload}}});
 qr.elements.join.onclick();assert.equal(sent.event,'join');assert.equal(sent.payload.code,'123456');assert.equal(sent.payload.name,'테스트');
 const normal=view('');
 assert.match(normal.root.innerHTML,/교사 · 새 게임 만들기/);
 assert.equal(typeof normal.elements.create.onclick,'function');
 assert.equal(typeof normal.elements.testCreate.onclick,'function');
 assert.equal(typeof normal.elements.join.onclick,'function');
});

test('bandwidth: only changed team gets game updates; teacher keeps full class visibility',()=>{
 const h=harness(),{host,room,students}=h.create(20);host.send('start');
 const target=room.players.find(p=>p.id===students[0].pid);
 const ownIds=room.players.filter(p=>p.team===target.team).map(p=>p.id).sort();
 const other=room.players.find(p=>p.team>=0&&p.team!==target.team);
 const last=(socket,event)=>h.emissions.findLast(e=>e.target===socket&&e.event===event)?.data;
 assert.equal(last(host.socket.id,'lobby').players.length,21);
 assert.deepEqual(last(target.socket,'lobby').players.map(p=>p.id).sort(),ownIds);
 assert.ok(last(target.socket,'state').hand.length===10);
 const originalOther=last(other.socket,'state');
 h.emissions.length=0;
 students[0].s.send('submit',room.games[target.team].hands[target.id][0]);
 assert.equal(h.emissions.filter(e=>e.target===other.socket).length,0);
 assert.equal(h.emissions.length,ownIds.length);
 assert.ok(h.emissions.every(e=>e.event==='state'));
 assert.ok(last(target.socket,'state').submitted);
 assert.ok(last(target.socket,'state').ready.includes(target.id));
 // A reconnect gets both complete snapshots, including private hand.
 h.emissions.length=0;
 const resumed=h.connect();let ack;
 resumed.send('resume',students[0],r=>ack=r);
 assert.equal(ack.ok,true);
 assert.deepEqual(h.emissions.filter(e=>e.target===resumed.socket.id).map(e=>e.event),['lobby','state']);
 assert.ok(last(resumed.socket.id,'state').submitted);
 assert.deepEqual(last(resumed.socket.id,'state').hand,room.games[target.team].hands[target.id]);
 assert.ok(originalOther.hand.length===10);
 // Host and student both see the intermission and the student's own previous rank.
 complete(h,room,host);
 const studentLobby=last(resumed.socket.id,'lobby');
 assert.equal(studentLobby.phase,'intermission');
 assert.equal(studentLobby.stage,2);
 assert.ok(studentLobby.previous.some(t=>t.standings.some(p=>p.id===target.id)));
 assert.equal(last(host.socket.id,'lobby').previous.length,4);
 assert.ok(studentLobby.players.every(p=>p.team===target.team));
 host.send('start');
 assert.equal(last(resumed.socket.id,'state').hand.length,10);
 host.send('stopGame',()=>{});
 assert.equal(last(resumed.socket.id,'lobby').phase,'lobby');
 assert.equal(last(resumed.socket.id,'state').hand.length,0);
});

test('bandwidth: teacher retains private game state in two-person test mode',()=>{
 const h=harness(),{host,room,students}=h.create(1,{test:true});host.send('start');
 const latest=(socket,event)=>h.emissions.findLast(e=>e.target===socket&&e.event===event)?.data;
 assert.equal(latest(host.socket.id,'state').hand.length,10);
 assert.equal(latest(students[0].s.socket.id,'state').hand.length,10);
 const card=room.games[0].hands[room.host][0];h.emissions.length=0;
 host.send('submit',card);
 assert.equal(latest(host.socket.id,'state').submitted,true);
 assert.equal(latest(students[0].s.socket.id,'state').submitted,false);
});


test('bandwidth: cache media for repeat renders but always refresh HTML',()=>{
 const h=harness();
 for(const path of ['/public/cow1.webp','/public/cow7.webp','/public/moo55.mp3.mp3'])assert.equal(h.cacheControl(path),'public, max-age=86400');
 assert.equal(h.cacheControl('/public/index.html'),'no-store');
});

function finishOfficial(h,room,g,reverse=false){
 const ps=room.players.filter(p=>p.team===g.team);
 ps.forEach((p,i)=>room.scores[p.id]=reverse?ps.length-i:i);
 h.finishTeam(room,g);
}
function replayBy(player,room,g,team=g.team){
 let ack;player.send('practiceTeam',{stage:room.stage,team,gameId:g.id},r=>ack=r);return ack;
}
test('practice repeats do not change official results, and only the teacher advances after all official games',()=>{
 const h=harness(),{host,room,students}=h.create(19);host.send('start');
 const original=room.games[0],ps=room.players.filter(p=>p.team===0),student=students.find(s=>s.pid===ps[0].id).s,other=students.find(s=>!ps.some(p=>p.id===s.pid)).s;
 const others=Object.values(room.games).filter(g=>g.team!==0),otherScore=room.players.find(p=>p.team===1);
 room.scores[otherScore.id]=19;
 assert.equal(replayBy(student,room,original).ok,false);
 host.send('advanceStage',{stage:1});assert.equal(room.stage,1);
 finishOfficial(h,room,original);
 const saved=JSON.stringify(room.officialResults[0]);
 assert.equal(room.phase,'choose');assert.equal(replayBy(other,room,original).ok,false);
 assert.equal(replayBy(student,room,original).ok,true);
 const practice=room.games[0];
 assert.equal(practice.practice,true);assert.notEqual(practice.id,original.id);
 assert.equal(room.scores[otherScore.id],19);assert.ok(ps.every(p=>room.scores[p.id]===0));
 assert.equal(replayBy(student,room,original).ok,false);assert.equal(replayBy(student,room,practice).ok,false);
 host.send('restartTeam',0);assert.equal(room.games[0],practice);
 const player=ps[0],n=practice.hands[player.id][0];student.send('submit',n,original.id);assert.equal(practice.selected[player.id],undefined);
 student.send('submit',n,practice.id);assert.equal(practice.selected[player.id],n);
 h.beginRound(room,0,2,practice.practice);
 const practiceRound2=room.games[0];assert.equal(practiceRound2.practice,true);
 finishOfficial(h,room,practiceRound2,true);
 assert.equal(JSON.stringify(room.officialResults[0]),saved);
 assert.notDeepEqual([...room.games[0].standings.map(p=>p.id)],[...room.officialResults[0].standings.map(p=>p.id)]);
 assert.equal(replayBy(student,room,practiceRound2).ok,true);
 const inProgress=room.games[0];let cancelled=false;inProgress.choiceDone=()=>{cancelled=true};
 for(const g of others)finishOfficial(h,room,g);
 assert.equal(room.phase,'stageReady');assert.equal(room.stage,1);assert.equal(room.games[0],inProgress);assert.equal(Object.keys(room.officialResults).length,room.teamCount);
 const last=(socket,event)=>h.emissions.findLast(e=>e.target===socket.id&&e.event===event)?.data;
 const hostLobby=last(host.socket,'lobby');assert.equal(hostLobby.teams.filter(t=>t.officialDone).length,room.teamCount);assert.equal(hostLobby.teams.find(t=>t.id===0).practice,true);
 assert.equal(JSON.stringify(hostLobby.teams.find(t=>t.id===0).standings),JSON.stringify(JSON.parse(saved).standings));
 student.send('advanceStage',{stage:1});assert.equal(room.phase,'stageReady');host.send('advanceStage',{stage:2});assert.equal(room.phase,'stageReady');
 // Reconnection during practice keeps the live hand and the frozen first result.
 const reconnect=h.connect();let resumed;reconnect.send('resume',students.find(s=>s.pid===player.id),r=>resumed=r);assert.equal(resumed.ok,true);
 const state=last(reconnect.socket,'state');assert.equal(state.practice,true);assert.equal(state.gameId,inProgress.id);assert.equal(JSON.stringify(state.officialStandings),JSON.stringify(JSON.parse(saved).standings));assert.equal(state.hand.length,10);
 host.send('advanceStage',{stage:1});assert.equal(room.stage,2);assert.equal(room.phase,'intermission');assert.equal(cancelled,true);
 assert.equal(JSON.stringify(room.previous.find(t=>t.team===0)),saved);assert.equal(Object.keys(room.officialResults).length,0);
 for(const rank of JSON.parse(saved).standings)assert.equal(room.teamMeta[room.players.find(p=>p.id===rank.id).team].tier,rank.rank<=2?'upper':'lower');
 host.send('advanceStage',{stage:1});assert.equal(room.stage,2);
 host.send('start');assert.equal(room.phase,'choose');assert.ok(Object.values(room.games).every(g=>!g.practice));assert.ok(Object.values(room.scores).every(s=>s===0));
 h.finishTeam(room,inProgress);assert.equal(Object.keys(room.officialResults).length,0);
 assert.equal(replayBy(reconnect,room,inProgress).ok,false);
});
test('when all official games finish, a completed team can still replay until teacher advances',()=>{
 const h=harness(),{host,room,students}=h.create(19,{mode:'66'});host.send('start');
 for(const g of Object.values(room.games))finishOfficial(h,room,g);
 assert.equal(room.phase,'stageReady');
 const g=room.games[0],p=room.players.find(p=>p.team===0),student=students.find(s=>s.pid===p.id).s;
 const saved=JSON.stringify(room.officialResults[0]);
 assert.equal(replayBy(student,room,g).ok,true);assert.equal(room.phase,'stageReady');
 finishOfficial(h,room,room.games[0],true);
 assert.equal(room.phase,'stageReady');assert.equal(JSON.stringify(room.officialResults[0]),saved);
 assert.equal(replayBy(host,room,room.games[0]).ok,true);assert.equal(room.phase,'stageReady');
 host.send('stopGame',()=>{});assert.equal(room.phase,'lobby');assert.equal(Object.keys(room.games).length,0);assert.equal(Object.keys(room.officialResults).length,0);
});
test('final league ends when all first games finish, stopping practice and restoring first-game rankings',()=>{
 const h=harness(),{host,room,students}=h.create(19);host.send('start');
 complete(h,room,host);host.send('start');complete(h,room,host);host.send('start');
 assert.equal(room.stage,3);
 const first=room.games[0],others=Object.values(room.games).filter(g=>g.team!==0);
 finishOfficial(h,room,first);const frozen=JSON.stringify(room.officialResults[0]);
 const student=students.find(s=>room.players.find(p=>p.id===s.pid).team===0).s;
 assert.equal(replayBy(student,room,first).ok,true);
 const practice=room.games[0];for(const p of room.players.filter(p=>p.team===0))room.scores[p.id]=99;
 for(const g of others)finishOfficial(h,room,g);
 assert.equal(room.phase,'done');assert.equal(room.stage,3);assert.equal(JSON.stringify(room.officialResults[0]),frozen);
 assert.ok(Object.values(room.games).every(g=>g.phase==='done'&&!g.practice));
 for(const p of JSON.parse(frozen).standings)assert.equal(room.scores[p.id],p.score);
 h.finishTeam(room,practice);assert.equal(JSON.stringify(room.officialResults[0]),frozen);
 assert.equal(replayBy(student,room,room.games[0]).ok,false);host.send('restart',{remix:false});assert.equal(Object.keys(room.officialResults).length,0);
});
test('normal mode does not allow league practice',()=>{
 const h=harness(),{host,room,students}=h.create(19,{format:'normal'});host.send('start');
 const g=room.games[0];finishOfficial(h,room,g);
 const student=students.find(s=>room.players.find(p=>p.id===s.pid).team===0).s;
 assert.equal(replayBy(student,room,g).ok,false);assert.equal(room.games[0],g);
});
