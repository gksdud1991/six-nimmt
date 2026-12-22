import { randomInt } from 'node:crypto';
export const initialTeamCount=n=>Math.ceil(n/5);
export const tierNames={qualifier:'예선',upper:'챔피언 리그',lower:'챌린저 리그',gold:'골드 리그',silver:'실버 리그',bronze:'브론즈 리그'};
export const stageNames={1:'1차 경기 · 예선',2:'2차 경기 · 순위별 리그',3:'3차 경기 · 최종 리그'};
export function shuffleLeague(items){
 const a=[...items];for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a;
}
// The 15-player class has a two-player gold final; all other league teams have 4–7 players.
export function leagueSizes(n){
 if(n===0)return [];
 const counts=Array.from({length:n},(_,i)=>i+1).filter(k=>n/k>=4&&n/k<=7);
 const k=counts.sort((a,b)=>Math.abs(n/a-5)-Math.abs(n/b-5)||a-b)[0]||1;
 return Array.from({length:k},(_,i)=>Math.floor(n/k)+(i<n%k?1:0));
}
export function standings(players,scores){
 const ordered=shuffleLeague(players).sort((a,b)=>(scores[a.id]||0)-(scores[b.id]||0));
 return ordered.map((p,i)=>({id:p.id,name:p.name,rank:i+1,score:scores[p.id]||0,tied:ordered.some(q=>q.id!==p.id&&(scores[q.id]||0)===(scores[p.id]||0))}));
}
// Spread former teammates across balanced groups wherever capacity permits.
export function spread(players,sizes){
 const buckets=sizes.map(()=>[]),byTeam=new Map();
 for(const p of shuffleLeague(players)){if(!byTeam.has(p.team))byTeam.set(p.team,[]);byTeam.get(p.team).push(p)}
 for(const group of shuffleLeague([...byTeam.values()]).sort((a,b)=>b.length-a.length)){
   for(const p of group){
     const choices=shuffleLeague(buckets.map((b,i)=>({b,i}))).filter(({b,i})=>b.length<sizes[i]);
     choices.sort((a,b)=>a.b.filter(q=>q.team===p.team).length-b.b.filter(q=>q.team===p.team).length||a.b.length/sizes[a.i]-b.b.length/sizes[b.i]);
     choices[0].b.push(p);
   }
 }
 return buckets;
}
export function nextLeagueGroups(stage,players,previous){
 const byId=new Map(players.map(p=>[p.id,p]));
 const pools=stage===1?{upper:[],lower:[]}:{gold:[],silver:[],bronze:[]};
 for(const t of previous)for(const p of t.standings){
   const member=byId.get(p.id);if(!member)continue;
   const tier=stage===1?(p.rank<=2?'upper':'lower'):t.tier==='upper'?(p.rank<=2?'gold':'silver'):(p.rank<=2?'silver':'bronze');
   pools[tier].push(member);
 }
 return Object.entries(pools).flatMap(([tier,ps])=>spread(ps,leagueSizes(ps.length)).map((members,i)=>({tier,label:tierNames[tier]+' '+(i+1)+'팀',members})));
}
