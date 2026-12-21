const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const COLORS = ['blue','yellow','green','red','crimson'];
const COLOR_INFO = {
  blue: {name:'Синий', emoji:'🎨', action:'РИСУЙ', hint:'Нарисуй слово. Нельзя буквы и цифры.'},
  yellow: {name:'Жёлтый', emoji:'💡', action:'ОДНО СЛОВО', hint:'Подскажи одним словом-ассоциацией.'},
  green: {name:'Зелёный', emoji:'💬', action:'ОБЪЯСНЯЙ СЛОВАМИ', hint:'Объясни словами. Не называй само слово и однокоренные.'},
  red: {name:'Красный', emoji:'🧩', action:'ШАРАДА', hint:'Объясни части слова по очереди, не называя его целиком.'},
  crimson: {name:'Малиновый', emoji:'🔊', action:'ТОЛЬКО ЗВУКАМИ', hint:'Покажи слово голосом: звуки, шум, звукоподражание. Без слов.'},
};
const PLAYER_COLORS = ['#ff8585','#6ab7ff','#ffd166','#7fe0a5'];
let session = null, state = null, es = null, lastSig = '';
let mqttClient = null, hostRoom = null, hostTimer = null, hostInit = false, WORDS = null, topics = null, hostTicker = null, actionRetryTimer = null, guestJoinTimer = null, guestResubTimer = null, leaving = false;
let toastTimer = null;
let ptrDown = false, pointBuf = [], flushTimer = null;
let diceAnimating = false;

function esc(s){ return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function toast(msg){ toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(()=>toastEl.classList.remove('show'), 2800); }
function newId(){ return (crypto.randomUUID && crypto.randomUUID()) || ('p' + Math.random().toString(36).slice(2) + Date.now()); }


const MQTT_URLS = ['wss://broker.connectmq.com:8084/mqtt'];
function connectMultiMqtt(prefix){
  const clients=MQTT_URLS.map((url,i)=>window.mqtt.connect(url,{clientId:prefix+Math.random().toString(16).slice(2)+'_'+i,reconnectPeriod:3000,connectTimeout:12000,keepalive:30}));
  const proxy={
    _clients:clients,
    get connected(){ return clients.some(c=>c.connected); },
    on(ev,fn){ for(const c of clients) c.on(ev,fn); return proxy; },
    subscribe(topics,opts){ for(const c of clients){ if(c.connected) c.subscribe(topics,opts); } return proxy; },
    publish(topic,payload,opts){ for(const c of clients){ if(c.connected) c.publish(topic,payload,opts); } return proxy; },
    end(force){ for(const c of clients){ try{c.end(force)}catch{} } return proxy; }
  };
  return proxy;
}
function makeCode(){ const A='ABCDEFGHJKLMNPQRSTUVWXYZ'; let c=''; for(let i=0;i<4;i++) c += A[Math.floor(Math.random()*A.length)]; return c; }
function baseTopics(code){ return {state:'stol2026/'+code+'/state', act:'stol2026/'+code+'/act', word:'stol2026/'+code+'/word', deny:'stol2026/'+code+'/deny', draw:'stol2026/'+code+'/draw', close:'stol2026/'+code+'/close'}; }
function shuffleArr(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function hostStateFor(viewerId){ const r=hostRoom; return {code:r.code, hostId:r.hostId, game:r.game, gameVotes:r.gameVotes||{}, phase:r.phase, turn:r.turn, die:r.die, winnerId:r.winnerId, players:r.players.map(p=>({id:p.id,name:p.name,pos:p.pos,score:p.score,connected:!r.away||!r.away[p.id]})), pending:r.pending?{byId:r.pending.byId,color:r.pending.color,deadline:r.pending.deadline,word:r.pending.byId===viewerId?r.pending.word:null}:null, lastResult:r.lastResult, draw:r.draw, board:r.board, finish:25, turnMs:90000, dany:r.dany?danyPublic(viewerId):null}; }
const MEMORY_CARDS=[
{id:'c01',img:'cards/c01.jpg'},{id:'c02',img:'cards/c02.jpg'},{id:'c03',img:'cards/c03.jpg'},{id:'c04',img:'cards/c04.jpg'},{id:'c05',img:'cards/c05.jpg'},{id:'c06',img:'cards/c06.jpg'},{id:'c07',img:'cards/c07.jpg'},{id:'c08',img:'cards/c08.jpg'},{id:'c09',img:'cards/c09.jpg'},{id:'c10',img:'cards/c10.jpg'},{id:'c11',img:'cards/c11.jpg'},{id:'c12',img:'cards/c12.jpg'},{id:'c13',img:'cards/c13.jpg'},{id:'c14',img:'cards/c14.jpg'},{id:'c15',img:'cards/c15.jpg'},{id:'c16',img:'cards/c16.jpg'},{id:'c17',img:'cards/c17.jpg'},{id:'c18',img:'cards/c18.jpg'},{id:'c19',img:'cards/c19.jpg'},{id:'c20',img:'cards/c20.jpg'},{id:'c21',img:'cards/c21.jpg'},{id:'c22',img:'cards/c22.jpg'},{id:'c23',img:'cards/c23.jpg'},{id:'c24',img:'cards/c24.jpg'},{id:'c25',img:'cards/c25.jpg'},{id:'c26',img:'cards/c26.jpg'},{id:'c27',img:'cards/c27.jpg'},{id:'c28',img:'cards/c28.jpg'},{id:'c29',img:'cards/c29.jpg'},{id:'c30',img:'cards/c30.jpg'},{id:'c31',img:'cards/c31.jpg'},{id:'c32',img:'cards/c32.jpg'},{id:'c33',img:'cards/c33.jpg'}];
function memCard(id){ return MEMORY_CARDS.find(c=>c.id===id)||{id,img:''}; }
function danyPublic(viewerId){ const r=hostRoom; const d=r.dany; if(!d) return null; const n=r.players.length; const active=r.players[d.activeIdx], judge=r.players[(d.activeIdx+1)%n]; const reveal=(r.phase==='dany_reveal'||r.phase==='dany_end'); return {activeId:active.id,judgeId:judge.id,success:d.success,fail:d.fail,round:d.round,ideaWords:d.ideaWords,chosen:d.chosen,hand:viewerId===active.id?d.hand:null,secretIdx:(viewerId===active.id||reveal)?d.secretIdx:null,youAreDany:viewerId===d.danyId,danyId:(r.phase==='dany_end'?d.danyId:null),guessIdx:d.guessIdx,votes:d.votes,myVote:d.votes[viewerId]||null,finalResult:d.finalResult||null}; }
const DANY_IDEAS=[
['космос','звезда','ракета','планета','спутник'],
['лето','пляж','море','солнце','загар'],
['школа','перемена','урок','звонок','доска'],
['свидание','цветы','ресторан','поцелуй','кино'],
['офис','начальник','зарплата','отчёт','перерыв'],
['праздник','торт','свечи','подарок','шарики'],
['зима','снег','лёд','санки','снеговик'],
['интернет','мем','лайк','телефон','зарядка'],
['кафе','кофе','десерт','официант','счёт'],
['дача','грядка','урожай','лопата','теплица'],
['ночь','сон','подушка','одеяло','будильник'],
['футбол','мяч','вратарь','гол','болельщик'],
['метро','эскалатор','турникет','вагон','станция'],
['кухня','холодильник','суп','соль','рецепт'],
['дождь','зонт','лужа','куртка','простуда'],
['путешествие','чемодан','аэропорт','билет','паспорт'],
['кошка','клубок','хвост','молоко','мяу'],
['врач','укол','таблетка','градусник','больница'],
['магазин','корзина','касса','скидка','пакет'],
['море','рыба','лодка','якорь','шторм'],
['инопланетянин','тарелка','ферма','корова','похищение']
];
function danyDeal(r){ const d=r.dany; d.ideaWords=[...DANY_IDEAS[Math.floor(Math.random()*DANY_IDEAS.length)]]; d.secretIdx=Math.floor(Math.random()*5); d.hand=shuffleArr(MEMORY_CARDS.map(c=>c.id)).slice(0,7); d.chosen=[]; d.guessIdx=null; d.votes={}; r.phase='dany_build'; }
function danyStart(r){ const d={danyId:r.players[Math.floor(Math.random()*r.players.length)].id,activeIdx:Math.floor(Math.random()*r.players.length),success:0,fail:0,round:1,finalResult:null}; r.dany=d; r.die=null; r.pending=null; r.draw=[]; r.winnerId=null; r.lastResult=null; hostClearTimer(); danyDeal(r); return ''; }
function danyTally(r){ const d=r.dany; const tally={}; for(const v of Object.values(d.votes)) tally[v]=(tally[v]||0)+1; let best=null,max=0,tie=false; for(const [id,c] of Object.entries(tally)){ if(c>max){best=id;max=c;tie=false;} else if(c===max) tie=true; } const danyWon = tie ? true : best===d.danyId; d.finalResult={type:'final',danyId:d.danyId,votedOut:best,tie,danyWon}; r.phase='dany_end'; }
function hostClearTimer(){ if(hostTimer){ clearTimeout(hostTimer); hostTimer=null; } }
function hostPickWord(color){ const r=hostRoom; const list=(WORDS && WORDS[color]) || ['СЛОВО']; let bag=r.wordBags[color]; if(!bag||!bag.length){ bag=shuffleArr(list.map((_,i)=>i)); r.wordBags[color]=bag; } return list[bag.pop()]; }
function hostFinish(ok){ const r=hostRoom; const pend=r.pending; if(!pend) return; const who=r.players.find(p=>p.id===pend.byId); r.lastResult={ok,word:pend.word,color:pend.color,byId:pend.byId,byName:who?who.name:''}; if(ok&&who){ who.score++; if(who.pos<r.finish) who.pos++; if(who.pos>=r.finish){ r.winnerId=who.id; r.phase='ended'; r.pending=null; r.die=null; r.draw=[]; hostClearTimer(); return; } } r.phase='roll'; r.turn=(r.turn+1)%r.players.length; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); }
function hostArmTimer(){ hostClearTimer(); hostTimer=setTimeout(()=>{ if(hostRoom && hostRoom.phase==='explain' && hostRoom.pending){ hostFinish(false); hostBroadcast(); } }, 90150); }
function lobbyGameResult(r){ const v=r.gameVotes||{}; let c=0,d=0; for(const p of r.players){ if(v[p.id]==='colors') c++; else if(v[p.id]==='dany') d++; } if(d>c) return 'dany'; if(c>d) return 'colors'; if(v[r.hostId]) return v[r.hostId]; return r.game||'colors'; }
function hostAct(msg){
  const r=hostRoom; if(!r) return 'Нет комнаты';
  const pid=String(msg.playerId||''); const player=r.players.find(p=>p.id===pid); if(!player) return 'Вы не в этой комнате';
  const cur=r.players[r.turn];
  switch(msg.type){
    case 'voteGame': if(r.phase!=='lobby') return 'Игра уже идёт'; if(msg.game!=='colors'&&msg.game!=='dany') return 'Нет такой игры'; r.gameVotes=r.gameVotes||{}; r.gameVotes[pid]=msg.game; r.game=lobbyGameResult(r); return '';
    case 'setGame': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase!=='lobby') return 'Игра уже идёт'; if(msg.game==='colors'||msg.game==='dany') r.game=msg.game; return '';
    case 'danyShow': { const d=r.dany; if(!d||r.phase!=='dany_build') return 'Сейчас нельзя'; if(pid!==r.players[d.activeIdx].id) return 'Карты выбирает только активный игрок'; if(!Array.isArray(msg.cards)) return 'Нет карт'; const cards=[...new Set(msg.cards.filter(x=>d.hand.includes(x)))]; if(!cards.length) return 'Выбери хотя бы одну карту'; d.chosen=cards; r.phase='dany_guess'; return ''; }
    case 'danyGuess': { const d=r.dany; if(!d||r.phase!=='dany_guess') return 'Сейчас нельзя'; if(pid!==r.players[(d.activeIdx+1)%r.players.length].id) return 'Ответ называет только решающий'; const idx=Number(msg.idx); if(!Number.isInteger(idx)||idx<0||idx>4) return 'Некорректный ответ'; d.guessIdx=idx; if(idx===d.secretIdx) d.success++; else d.fail++; if(d.success>=6){ r.phase='dany_end'; d.finalResult={type:'success',danyId:d.danyId}; } else if(d.fail>=3){ r.phase='dany_final'; d.votes={}; } else r.phase='dany_reveal'; return ''; }
    case 'danyNext': { const d=r.dany; if(!d||r.phase!=='dany_reveal') return 'Сейчас нельзя'; if(pid!==r.hostId) return 'Только хозяин комнаты'; d.activeIdx=(d.activeIdx+1)%r.players.length; d.round++; danyDeal(r); return ''; }
    case 'danyVote': { const d=r.dany; if(!d||r.phase!=='dany_final') return 'Сейчас нельзя'; if(!r.players.some(p=>p.id===msg.target)) return 'Нет такого игрока'; d.votes[pid]=msg.target; if(Object.keys(d.votes).length>=r.players.length) danyTally(r); return ''; }
    case 'start': if(pid!==r.hostId) return 'Начать может только хозяин комнаты'; if(r.players.length<2) return 'Нужно хотя бы 2 игрока'; r.game=lobbyGameResult(r); if(r.game==='dany') return danyStart(r); for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'roll': { if(r.phase!=='roll') return 'Сейчас нельзя бросать кубик'; if(cur.id!==pid) return 'Сейчас не ваш ход'; const die=1+Math.floor(Math.random()*6); r.die=die; player.pos=Math.min(r.finish, player.pos+die); if(player.pos>=r.finish){ r.winnerId=player.id; r.phase='ended'; return ''; } const color=r.board[player.pos-1]; r.pending={byId:player.id,color,word:hostPickWord(color),deadline:Date.now()+90000}; r.phase='explain'; r.draw=[]; hostArmTimer(); return ''; }
    case 'ok': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может подтвердить'; hostFinish(true); return '';
    case 'fail': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может это сделать'; hostFinish(false); return '';
    case 'skip': if(pid!==r.hostId && pid!==cur.id) return 'Пропустить может хозяин или текущий игрок'; if(r.phase==='explain'){hostFinish(false); return '';} if(r.phase==='roll'){ r.turn=(r.turn+1)%r.players.length; r.die=null; return ''; } return 'Сейчас нечего пропускать';
    case 'again': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.game==='dany'){ if(r.phase!=='dany_end') return 'Игра ещё идёт'; return danyStart(r); } if(r.phase!=='ended') return 'Игра ещё идёт'; for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'lobby': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase==='lobby') return ''; r.phase='lobby'; r.dany=null; r.gameVotes={}; r.turn=0; r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; hostClearTimer(); for(const p of r.players){p.pos=0;p.score=0;} return '';
    case 'draw': if(r.phase!=='explain'||!r.pending||r.pending.color!=='blue') return ''; if(r.pending.byId!==pid) return ''; const x=Number(msg.x), y=Number(msg.y); if(msg.op==='start') r.draw.push([[x,y]]); else if(msg.op==='pts'&&Array.isArray(msg.pts)){ if(!r.draw.length) r.draw.push([]); for(const p of msg.pts) r.draw[r.draw.length-1].push(p); } else if(msg.op==='clear') r.draw=[]; else if(msg.op==='undo') r.draw.pop(); return '';
    case 'kick': if(pid!==r.hostId||r.phase!=='lobby') return 'Нельзя'; const idx=r.players.findIndex(p=>p.id===msg.playerId); if(idx>=0&&r.players[idx].id!==pid){ const kid=r.players[idx].id; r.players.splice(idx,1); if(r.gameVotes) delete r.gameVotes[kid]; r.game=lobbyGameResult(r); } return '';
    case 'leave': if(pid===r.hostId) return ''; if(r.phase==='lobby'){ r.players=r.players.filter(p=>p.id!==pid); if(r.gameVotes) delete r.gameVotes[pid]; r.game=lobbyGameResult(r); } else { r.away=r.away||{}; r.away[pid]=true; } return '';
    default: return '';
  }
}
function hostPublishDraw(msg){ try{ mqttClient.publish(topics.draw, JSON.stringify({op:msg.op,x:msg.x,y:msg.y,pts:msg.pts||null}), {qos:0}); }catch{} }
function hostBroadcast(){ if(!hostRoom||!mqttClient) return; try{ localStorage.setItem('stol-host-save:'+hostRoom.code, JSON.stringify(hostRoom)); }catch{} for(const pl of hostRoom.players) mqttClient.publish(topics.state+'/'+pl.id, JSON.stringify(hostStateFor(pl.id)), {retain:true,qos:1}); if(hostRoom.pending) mqttClient.publish(topics.word+'/'+hostRoom.pending.byId, hostRoom.pending.word, {retain:true,qos:1}); ingestState(hostStateFor(session.id)); }
function hostPublishDeny(id, error){ try{ mqttClient.publish(topics.deny, JSON.stringify({id,error}), {qos:1}); }catch{} }
function startHost(code, hostId, name){
  topics=baseTopics(code); hostInit=false;
  let savedHost=null; try{ savedHost=JSON.parse(localStorage.getItem('stol-host-save:'+code)||'null'); }catch{}
  const resumedHost=!!(savedHost && savedHost.code===code && savedHost.hostId===hostId && Array.isArray(savedHost.players) && savedHost.players.some(p=>p.id===hostId));
  hostRoom = resumedHost ? savedHost : {code,hostId,game:'colors',gameVotes:{},players:[{id:hostId,name,pos:0,score:0}],phase:'lobby',turn:0,die:null,pending:null,winnerId:null,lastResult:null,draw:[],finish:25,board:Array.from({length:25},(_,i)=>COLORS[i%5]),wordBags:{}};
  if(!hostRoom.gameVotes) hostRoom.gameVotes={};
  if(mqttClient){ try{mqttClient.end(true)}catch{} }
  mqttClient=connectMultiMqtt('stolh_');
  mqttClient.on('connect',()=>{ mqttClient.subscribe(topics.act,{qos:1}); if(!hostInit){ hostInit=true; toast(resumedHost ? 'Комната восстановлена — можно продолжать' : 'Комната создана — ссылку можно копировать'); } hostBroadcast(); });
  mqttClient.on('message',(t,payload)=>{ if(leaving||!hostRoom||!session) return; if(t!==topics.act) return; let msg=null; try{msg=JSON.parse(payload.toString())}catch{return} if(!msg||typeof msg!=='object') return;
    if(msg.type==='join'){ const id=String(msg.playerId||''); const nm=String(msg.name||'Игрок').trim().slice(0,20)||'Игрок'; if(!id) return; const ex=hostRoom.players.find(x=>x.id===id); if(ex){ ex.name=nm; } else if(hostRoom.phase==='lobby' && hostRoom.players.length<4){ hostRoom.players.push({id,name:nm,pos:0,score:0}); } else { hostPublishDeny(id, hostRoom.phase!=='lobby' ? 'Игра уже идёт — попроси новую комнату' : 'В комнате уже 4 игрока'); return; } hostBroadcast(); return; }
    const err=hostAct(msg); if(err) console.warn('act',err);
    if(msg.type==='draw'){ const allowed=hostRoom && hostRoom.phase==='explain' && hostRoom.pending && hostRoom.pending.color==='blue' && hostRoom.pending.byId===msg.playerId; if(allowed){ hostPublishDraw(msg); ingestState(hostStateFor(session.id)); } }
    else hostBroadcast(); });
  mqttClient.on('error',e=>console.warn('MQTT',e.message));
  if(resumedHost && hostRoom.phase==='explain' && hostRoom.pending){ const left=hostRoom.pending.deadline-Date.now(); if(left<=0) hostFinish(false); else { hostClearTimer(); hostTimer=setTimeout(()=>{ if(hostRoom && hostRoom.phase==='explain' && hostRoom.pending){ hostFinish(false); hostBroadcast(); } }, left); } }
  if(hostTicker) clearInterval(hostTicker);
  hostTicker = setInterval(()=>{ if(hostRoom && mqttClient && mqttClient.connected){ mqttClient.subscribe(topics.act,{qos:1}); hostBroadcast(); } }, 2500);
}
function removeJoinStatus(){ const el=document.getElementById('joinStatus'); if(el) el.remove(); clearInterval(window.__joinStatusTimer); window.__joinStatusTimer=null; }
function showJoinStatus(code){
  let el=document.getElementById('joinStatus');
  if(!el){ el=document.createElement('div'); el.id='joinStatus'; el.className='joinStatus'; document.body.appendChild(el); }
  clearInterval(window.__joinStatusTimer);
  const tick=()=>{
    if(!session || !document.getElementById('joinForm')){ removeJoinStatus(); return; }
    const cs=mqttClient&&mqttClient._clients?mqttClient._clients:[];
    const cn=cs.filter(c=>c.connected).length;
    const inRoom=state&&state.players&&state.players.some(p=>p.id===session.id);
    if(inRoom){ removeJoinStatus(); return; }
    el.innerHTML='<b>Подключаюсь к комнате '+esc(code)+'…</b><br>Связь с серверами: '+cn+' / '+cs.length+'. '+(cn?'Жду ответа хозяина комнаты…':'Пробую соединиться…')+'<br><span class="muted small">Не входит дольше 10 секунд? Обнови страницу у хозяина и создайте новую комнату.</span>';
  };
  tick(); window.__joinStatusTimer=setInterval(tick,500);
}
function connectGuest(code){
  showJoinStatus(code);
  if(hostTicker){clearInterval(hostTicker);hostTicker=null;} topics=baseTopics(code); hostRoom=null; state=null; lastSig='';
  if(mqttClient){ try{mqttClient.end(true)}catch{} }
  mqttClient=connectMultiMqtt('stolg_');
    const sendJoin = ()=>{ if(mqttClient && mqttClient.connected && session) mqttClient.publish(topics.act, JSON.stringify({type:'join',playerId:session.id,name:session.name}), {qos:1}); };
  mqttClient.on('connect',()=>{ if(!session) return; mqttClient.subscribe([topics.state+'/'+session.id, topics.word+'/'+session.id, topics.deny, topics.draw, topics.close],{qos:1}); const inRoom0=state&&state.players&&state.players.some(p=>p.id===session.id); if(!inRoom0) sendJoin(); if(guestJoinTimer) clearInterval(guestJoinTimer); if(!inRoom0) guestJoinTimer=setInterval(()=>{ if(!session||!mqttClient){ clearInterval(guestJoinTimer); guestJoinTimer=null; return; } const inRoom=state&&state.players&&state.players.some(p=>p.id===session.id); if(inRoom){ clearInterval(guestJoinTimer); guestJoinTimer=null; } else sendJoin(); },2000); });
  if(guestResubTimer) clearInterval(guestResubTimer);
  guestResubTimer=setInterval(()=>{ if(!session||!mqttClient){ clearInterval(guestResubTimer); guestResubTimer=null; return; } if(mqttClient.connected) mqttClient.subscribe([topics.state+'/'+session.id, topics.word+'/'+session.id, topics.deny, topics.draw, topics.close],{qos:1}); }, 7000);
  mqttClient.on('message',(t,payload)=>{ if(leaving||!session) return; const str=payload.toString(); 
    if(t===topics.state+'/'+session.id){ try{ ingestState(JSON.parse(str)); }catch(e){ console.warn(e); } }
    else if(t===topics.word+'/'+session.id){ if(state&&state.pending&&state.pending.byId===session.id&&state.pending.word!==str){ state={...state,pending:{...state.pending,word:str}}; ingestState(state); } }
    else if(t===topics.draw){ try{ applyDrawEvent(JSON.parse(str)); }catch(e){} }
    else if(t===topics.close){ try{ const d=JSON.parse(str); if(d.code===session.code && !leaving){ toast('Хозяин закрыл комнату'); clearLocalRoom(); } }catch{} }
    else if(t===topics.deny){ try{ const d=JSON.parse(str); if(d.id===session.id){ toast(d.error||'Не удалось войти'); sessionStorage.removeItem('stol-session'); session=null; mqttClient.end(true); mqttClient=null; renderHome(code); } }catch{} }
  });
  mqttClient.on('error',e=>console.warn('MQTT',e.message));
  setTimeout(()=>{ if(!state){ const hasLink=!!(mqttClient&&mqttClient.connected); toast(hasLink ? 'Связь есть, но хозяин комнаты не отвечает — пробую ещё раз…' : 'Нет связи с сервером комнат. Проверь интернет и обнови страницу.'); } }, 4500);
}
function clearLocalRoom(){
  if(hostTimer){ clearTimeout(hostTimer); hostTimer=null; }
  if(hostTicker){ clearInterval(hostTicker); hostTicker=null; }
  if(actionRetryTimer){ clearTimeout(actionRetryTimer); actionRetryTimer=null; }
  if(guestJoinTimer){ clearInterval(guestJoinTimer); guestJoinTimer=null; }
  if(guestResubTimer){ clearInterval(guestResubTimer); guestResubTimer=null; }
  const old = mqttClient; mqttClient = null;
  if(old){ try{ setTimeout(()=>{ try{old.end(true)}catch{} }, 200); }catch{} }
  hostRoom=null; hostInit=false; state=null; lastSig=''; session=null; danySel=[]; danySelRound=-1;
  try{ sessionStorage.removeItem('stol-session'); }catch{}
  try{ history.replaceState(null,'',location.pathname); }catch{}
  renderHome('');
}
function leaveRoom(){
  if(leaving) return; leaving=true;
  const wasHost = !!(session && session.host);
  if(wasHost && session && session.code) try{ localStorage.removeItem('stol-host-save:'+session.code); }catch{}
  try{
    if(session && wasHost && mqttClient) mqttClient.publish(topics.close, JSON.stringify({code:session.code}), {qos:1});
    else if(session && mqttClient) mqttClient.publish(topics.act, JSON.stringify({type:'leave',playerId:session.id}), {qos:1});
  }catch{}
  clearLocalRoom();
  toast(wasHost ? 'Комната закрыта' : 'Ты вышел из комнаты');
  setTimeout(()=>{ leaving=false; }, 500);
}
function doAction(type, extra){
  const msg=Object.assign({}, extra||{}, {playerId:session.id, type});
  if(session.host && hostRoom){ const err=hostAct(msg); if(err) toast(err); hostBroadcast(); return; }
  if(!(mqttClient && mqttClient.connected)){ toast('Нет связи с комнатой — подожди…'); return; }
  if(actionRetryTimer) clearTimeout(actionRetryTimer);
  const before = stateSig(state); let tries = 0;
  const send = () => { mqttClient.publish(topics.act, JSON.stringify(msg), {qos:1}); tries++; if(tries < 5) actionRetryTimer = setTimeout(() => { if(state && stateSig(state) === before && mqttClient && mqttClient.connected) send(); }, 1500); };
  send();
}

function rulesHtml(open){
  return `<details class="card rules"${open ? ' open' : ''}><summary>5 цветов — как объяснять</summary><div class="rulesBody">
    <div class="ruleRow"><span class="ruleChip blue">СИНИЙ</span><span>Рисуй. Без букв и цифр.</span></div>
    <div class="ruleRow"><span class="ruleChip yellow">ЖЁЛТЫЙ</span><span>Можно сказать только одно слово-подсказку.</span></div>
    <div class="ruleRow"><span class="ruleChip green">ЗЕЛЁНЫЙ</span><span>Объясняй словами. Само слово и однокоренные — нельзя.</span></div>
    <div class="ruleRow"><span class="ruleChip red">КРАСНЫЙ</span><span>Шарада: объясни части слова по отдельности. Например, конь + як = коньяк.</span></div>
    <div class="ruleRow"><span class="ruleChip crimson">МАЛИНОВЫЙ</span><span>Только звуками: покажи слово голосом — звукоподражание, шум, интонация. Без слов.</span></div>
    <p class="muted small" style="margin:4px 0 0">Бросай кубик → фишка идёт вперёд → клетка подсказывает цвет слова. Угадали — +1 очко и шаг вперёд. Кто первый дойдёт до клетки 25 — победил.</p>
  </div></details>`;
}

function renderHome(prefillCode){
  const savedName = localStorage.getItem('stol-name') || '';
  app.innerHTML = `<div class="screen homeScreen">
    <header class="siteTop">
      <div class="brand"><span class="brandDie">🎲</span><span class="brandWord">СТОЛ</span></div>
      <span class="topTag">настолки на расстоянии</span>
    </header>
    <section class="hero heroNew">
      <div class="eyebrow">ДВЕ ИГРЫ · ОДИН СТОЛ · ГОЛОС В DISCORD</div>
      <h1>Стол <i>для своих</i></h1>
      <p class="heroLead">Соберите друзей в Discord, откройте эту вкладку и играйте. Без установок и регистрации.</p>
      <div class="heroChips">
        <span class="heroChip"><b>🎨</b> Цветная</span>
        <span class="heroChip"><b>🕵️</b> Дэни: голоса в голове</span>
        <span class="heroChip"><b>2–4</b> игрока</span>
      </div>
    </section>
    <div class="home-grid">
      <form id="createForm" class="card actionCard">
        <div class="eyebrow">ХОЗЯИН СТОЛА</div>
        <h2>Создать комнату</h2>
        <p class="cardDesc">Новый код, ссылка-приглашение и выбор игры. Друзья подключатся за пару секунд.</p>
        <div class="field"><label for="cname">Как тебя зовут</label><input id="cname" maxlength="20" placeholder="Имя" value="${esc(savedName)}" autocomplete="nickname"></div>
        <button class="btn primary big" type="submit">Собрать друзей →</button>
        <p class="lobbyNote">Ты будешь хозяином: выберешь игру и скажешь старт.</p>
      </form>
      <form id="joinForm" class="card actionCard joinCard">
        <div class="eyebrow">ЕСТЬ ПРИГЛАШЕНИЕ?</div>
        <h2>Войти в комнату</h2>
        <p class="cardDesc">Введи четыре буквы с экрана друга — и ты за столом.</p>
        <div class="field"><label for="jcode">Код комнаты</label><input id="jcode" maxlength="4" placeholder="ABCD" value="${esc(prefillCode||'')}" style="text-transform:uppercase;letter-spacing:.24em;font-weight:900;font-size:22px"></div>
        <div class="field"><label for="jname">Как тебя зовут</label><input id="jname" maxlength="20" placeholder="Имя" value="${esc(savedName)}"></div>
        <button class="btn big" type="submit">Войти за стол →</button>
      </form>
    </div>
    <section class="homeGames">
      <article class="homeGame gameColors">
        <div class="hgTop"><span class="hgNum">01</span><span class="hgKicker">ВЕЧЕРИНКА</span></div>
        <h3>Цветная</h3>
        <p>Кубик ведёт фишку по спирали из 25 клеток. Цвет клетки решает, как объяснять слово — рисунком, одним словом, словами, шарадой или только звуками.</p>
        <div class="hgTags"><span class="blue">рисунок</span><span class="yellow">одно слово</span><span class="green">словами</span><span class="red">шарада</span><span class="crimson">звуками</span></div>
      </article>
      <article class="homeGame gameDany">
        <div class="hgTop"><span class="hgNum">02</span><span class="hgKicker">ДЕТЕКТИВ</span></div>
        <h3>Дэни</h3>
        <p>Один из вас — Дэни. Остальные — его альтернативные личности. Собирайте подсказки из картин-воспоминаний, вычислите Дэни и останьтесь в его голове.</p>
        <div class="hgTags"><span class="danyTag">роли</span><span class="danyTag">настоящие картины</span><span class="danyTag">голосование</span></div>
      </article>
    </section>
    <div class="home-rules">${rulesHtml(false)}</div>
    <p class="home-small">Играем вчетвером (можно 2–4). Слова — из большого русского набора.</p>
  </div>`;

  document.getElementById('createForm').addEventListener('submit', async e => {
    e.preventDefault(); const name = (document.getElementById('cname').value || '').trim().slice(0,20) || 'Игрок';
    const id = newId(); const code = makeCode(); session = {code, id, name, host:true};
    sessionStorage.setItem('stol-session', JSON.stringify(session)); localStorage.setItem('stol-name', name);
    history.replaceState(null, '', '?room=' + encodeURIComponent(code)); startHost(code, id, name);
  });
  document.getElementById('joinForm').addEventListener('submit', e => {
    e.preventDefault(); const code = document.getElementById('jcode').value.trim().toUpperCase(); const name = (document.getElementById('jname').value || '').trim().slice(0,20) || 'Игрок';
    if (!/^[A-Z]{4}$/.test(code)) return toast('Код комнаты — 4 буквы');
    const id = newId(); session = {code, id, name};
    sessionStorage.setItem('stol-session', JSON.stringify(session)); localStorage.setItem('stol-name', name);
    history.replaceState(null, '', '?room=' + encodeURIComponent(code)); connectGuest(code);
  });
}
function stateSig(s){
  return JSON.stringify([s.phase, s.turn, s.die, s.winnerId, s.lastResult, s.game, s.gameVotes, s.dany, s.players.map(p=>[p.id,p.name,p.pos,p.score,p.connected]), s.pending && [s.pending.byId, s.pending.color, s.pending.deadline, s.pending.word]]);
}
function ingestState(s){ removeJoinStatus();

  state = s; const sig = stateSig(s);
  if (sig !== lastSig) { lastSig = sig; render(); }
  drawCanvasFromState(); updateTimer();
}

function render(){ if (!state) return; if (state.phase === 'lobby') renderLobby(); else if (state.game === 'dany') renderDany(); else renderGame(); }

function lobbyGameHtml(){
  const g = state.game || 'colors';
  const votes = state.gameVotes || {};
  const total = state.players.length;
  const cast = state.players.filter(p=>votes[p.id]).length;
  const myVote = votes[session.id] || null;
  const GAMES = {
    colors: {icon:'🎨', kicker:'ВЕЧЕРИНКА', title:'Цветная', desc:'Кубик ведёт фишку по спирали. Цвет клетки подсказывает, как объяснять слово.', tags:'<span class="gcTag blue">рисунок</span><span class="gcTag yellow">одно слово</span><span class="gcTag green">слова</span><span class="gcTag red">шарада</span><span class="gcTag crimson">звуки</span>'},
    dany: {icon:'🕵️', kicker:'ДЕТЕКТИВ', title:'Дэни', desc:'Один из вас — Дэни. Остальные собирают подсказку из картин-воспоминаний и ищут предателя.', tags:'<span class="gcTag danyTag">роли</span><span class="gcTag danyTag">картины</span><span class="gcTag danyTag">голосование</span>'}
  };
  const cards = Object.entries(GAMES).map(([id,x])=>{
    const voters = state.players.filter(p=>votes[p.id]===id);
    const vdots = voters.map(p=>`<span class="gcVoter" style="--pc:${PLAYER_COLORS[state.players.indexOf(p)%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span>`).join('');
    return `<button type="button" class="gameChoice ${g===id ? 'active' : ''}${myVote===id ? ' myVote' : ''}" data-act="voteGame" data-game="${id}" aria-pressed="${myVote===id}">
      <span class="gcCheck">✓</span><span class="gcIcon">${x.icon}</span><span class="gcKicker">${x.kicker}</span><b>${x.title}</b><small>${x.desc}</small><span class="gcTags">${x.tags}</span>
      <span class="gcVotes"><span class="gcVoterDots">${vdots}</span><span>голосов: <b>${voters.length}</b></span></span>
    </button>`;
  }).join('');
  const myTitle = myVote ? GAMES[myVote].title : '';
  return `<section class="matchBox"><div class="matchHead"><div><div class="eyebrow">СЛЕДУЮЩАЯ ПАРТИЯ</div><h2>Голосуем за игру</h2></div><span class="matchBadge">голосов: ${cast} / ${total}</span></div><div class="gameChoices">${cards}</div><p class="lobbyNote voteNote">${myVote ? 'Твой голос: <b>' + myTitle + '</b>. Можно поменять. ' : 'Нажми на карточку игры, чтобы отдать голос. '}При равенстве голосов решит голос хозяина.</p></section>`;
}
function renderLobby(){
  const isHost = state.hostId === session.id;
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(state.code);
  const seats = Array.from({length:4},(_,i)=>{
    const p=state.players[i];
    if(!p) return `<div class="seat empty"><span class="seatEmptyIcon">＋</span><span>Свободное место</span></div>`;
    const host=p.id===state.hostId;
    return `<div class="seat ${p.connected?'':'seatOff'}"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><div class="seatInfo"><b>${esc(p.name)}</b><span>${host?'ХОЗЯИН':(p.id===session.id?'ЭТО ТЫ':'ИГРОК')}${p.connected?'':' · НЕТ СВЯЗИ'}</span></div>${isHost&&!host?`<button class="kick" data-act="kick" data-id="${esc(p.id)}" title="Убрать из лобби">×</button>`:''}</div>`;
  }).join('');
  app.innerHTML = `<div class="screen lobbyScreen">
    <header class="siteTop lobbyTop">
      <div class="brand"><span class="brandDie">🎲</span><span class="brandWord">СТОЛ</span><span class="brandSub">комната</span></div>
      <button class="btn ghost small" data-act="leave">← Выйти</button>
    </header>
    <section class="lobbyHero">
      <div class="lobbyCodeBlock">
        <div class="eyebrow">КОД КОМНАТЫ</div>
        <div class="code">${esc(state.code)}</div>
        <p class="codeHint">Скажи его голосом или скинь друзьям ссылку ниже.</p>
      </div>
      <div class="seatsBlock">
        <div class="sectionTitleRow"><h2>За столом <span class="count">${state.players.length}/4</span></h2><span class="muted small">${state.players.length<2?'Ждём хотя бы одного друга':'Все на месте — можно выбирать игру'}</span></div>
        <div class="seatGrid">${seats}</div>
      </div>
    </section>
    <div class="shareBar"><div class="shareText"><div class="eyebrow">ССЫЛКА-ПРИГЛАШЕНИЕ</div><code>${esc(link)}</code></div><button class="btn" data-act="copy">📋 Скопировать</button></div>
    ${lobbyGameHtml()}
    ${isHost ? `<button class="btn primary big startBtn" data-act="start" ${state.players.length<2?'disabled':''}>${state.game==='dany'?'Начать «Дэни»':'Начать «Цветную»'} →</button><p class="lobbyNote">${state.players.length<2?'Нужно хотя бы 2 игрока — ждём друзей.':'Всё готово. Первый ход — случайный.'}</p>` : '<p class="lobbyNote waitingHost">Ждём, пока хозяин комнаты начнёт игру…</p>'}
    <div class="home-rules">${rulesHtml(false)}</div>
  </div>`;
}
function spiralPositions(){
  const n=5; const a=Array.from({length:n},()=>Array(n).fill(0)); let top=0,bottom=n-1,left=0,right=n-1,val=1;
  while(top<=bottom&&left<=right){ for(let c=left;c<=right;c++) a[top][c]=val++; top++; for(let r=top;r<=bottom;r++) a[r][right]=val++; right--; if(top<=bottom){ for(let c=right;c>=left;c--) a[bottom][c]=val++; bottom--; } if(left<=right){ for(let r=bottom;r>=top;r--) a[r][left]=val++; left++; } }
  const pos=[]; for(let r=0;r<n;r++) for(let c=0;c<n;c++) if(a[r][c]) pos[a[r][c]-1]=[r,c]; return pos;
}
function boardCellsHtml(){
  const pos=spiralPositions(); const cur = state.phase === 'ended' ? null : state.players[state.turn];
  return state.board.map((col, i) => {
    const n = i + 1; const here = state.players.filter(p => p.pos === n);
    const pawns = here.map(p => `<span class="pawn" style="--pc:${PLAYER_COLORS[state.players.indexOf(p)%4]}" title="${esc(p.name)}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span>`).join('');
    const tag = i===0 ? '<span class="cellTag">СТАРТ</span>' : (i===state.board.length-1 ? '<span class="cellTag">ФИНИШ</span>' : '');
    const [rr,cc]=pos[i]; const isCur = cur && here.some(p=>p.id===cur.id);
    return `<div class="cell ${col}${here.length?' hasPawn':''}${isCur?' currentCell':''}" style="grid-row:${rr+1};grid-column:${cc+1}"><span class="cellNum">${n}</span>${tag}<div class="cellPawns">${pawns}</div></div>`;
  }).join('');
}

function playersHtml(){
  const cur = state.phase === 'ended' ? null : state.players[state.turn];
  return state.players.map((p,i)=>{
    const isCur = cur && p.id === cur.id;
    const isMe = p.id === session.id;
    const pct = Math.max(0, Math.min(100, Math.round((p.pos / (state.finish || 25)) * 100)));
    return `<div class="pcard${isCur ? ' current' : ''}${isMe ? ' me' : ''}${p.connected === false ? ' disconnected' : ''}">
      <div class="pavatar"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><span class="pname">${esc(p.name)}</span>${isMe ? '<em class="meBadge">ты</em>' : ''}</div>
      <div class="pstats"><strong>${p.score}</strong><span>очк.</span><i>·</i><span>${p.pos} / ${state.finish || 25}</span>${isCur ? '<span class="turnBadge">ходит</span>' : ''}${p.connected === false ? '<span class="offline">нет связи</span>' : ''}</div>
      <div class="pbar"><i style="width:${pct}%"></i></div>
    </div>`;
  }).join('');
}
function lastResultHtml(){
  if (!state.lastResult) return '';
  const r = state.lastResult;
  return `<div class="lastResult ${r.ok ? 'ok' : 'miss'}"><span class="lrIcon">${r.ok ? '✓' : '✕'}</span><div class="lrBody"><b>${r.ok ? 'Угадали!' : 'Не угадали'}</b><span>Слово «${esc(r.word)}» · объяснял(а) ${esc(r.byName)}</span></div></div>`;
}
function dieFaceHtml(n){
  const dots = ({1:[4],2:[0,8],3:[0,4,8],4:[0,2,6,8],5:[0,2,4,6,8],6:[0,2,3,5,6,8]})[n] || [];
  return `<span class="dieFace">${Array.from({length:9},(_,i)=>`<i${dots.includes(i)?' class="on"':''}></i>`).join('')}</span>`;
}
function confettiHtml(n){
  n = n || 28; const cols = ['#ffd45f','#ff8d52','#69d5ff','#bd97ff','#70d99c','#ff7b9e']; let h='';
  for (let i=0;i<n;i++) h += `<i style="--x:${Math.round(Math.random()*100)}%;--d:${(Math.random()*1.4).toFixed(2)}s;--rot:${Math.round(Math.random()*360)}deg;--c:${cols[i%cols.length]}"></i>`;
  return `<div class="confetti" aria-hidden="true">${h}</div>`;
}
function turnHtml(){
  const cur = state.players[state.turn] || state.players[0];
  if (state.phase === 'ended') {
    const w = state.players.find(p => p.id === state.winnerId);
    const isHost = state.hostId === session.id;
    const rows = [...state.players].sort((a,b)=>b.score-a.score || b.pos-a.pos).map((p,i)=>`<tr><td><span class="rankNo">${i+1}</span>${esc(p.name)}</td><td><b>${p.score}</b></td><td>${p.pos}</td></tr>`).join('');
    return `<div class="winnerBox">${confettiHtml(34)}<div class="trophy">🏆</div><div class="eyebrow">ФИНИШ</div><h2>${esc(w ? w.name : 'Победа')} <em>побеждает!</em></h2><table class="scoreTable"><thead><tr><th>Игрок</th><th>Очки</th><th>Клетка</th></tr></thead><tbody>${rows}</tbody></table>${lastResultHtml()}<div class="endBtns">${isHost ? '<button class="btn primary" data-act="again">↻ Играть ещё</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин комнаты может начать ещё раз.</span>'}</div></div>`;
  }
  if (state.phase === 'roll') {
    if (cur.id === session.id) return `<div class="turnHero"><div class="eyebrow">ТВОЙ ХОД</div><h2>Бросай кубик!</h2><p class="hint">Фишка пойдёт вперёд. Клетка подскажет цвет и способ объяснения.</p><div class="diceShow">${dieFaceHtml(5)}</div><button class="btn primary big dice" data-act="roll">🎲 Бросить кубик</button>${lastResultHtml()}</div>`;
    return `<div class="turnHero waitHero"><div class="eyebrow">СЕЙЧАС ХОДИТ</div><div class="bigAva" style="--pc:${PLAYER_COLORS[state.players.indexOf(cur)%4]}">${esc((cur.name||'?').slice(0,1).toUpperCase())}</div><h2>${esc(cur.name)}</h2><p class="hint">Кубик бросает ${esc(cur.name)} — кнопка только на его экране.</p><div class="thinkingDots"><i></i><i></i><i></i></div>${lastResultHtml()}${state.hostId===session.id ? '<button class="btn ghost small" data-act="skip">Пропустить ход</button>' : ''}</div>`;
  }
  if (state.phase === 'explain' && state.pending) {
    const p = state.pending; const info = COLOR_INFO[p.color] || COLOR_INFO.blue; const mine = p.byId === session.id; const who = state.players.find(x=>x.id===p.byId);
    const parts = String(p.word || '').split('-').filter(Boolean);
    const partsHtml = (mine && p.color === 'red' && parts.length > 1) ? `<div class="partsHint">Части: ${parts.map(esc).join(' + ')} → <b>${esc(p.word.replace(/-/g,''))}</b></div>` : '';
    const wordBlock = mine ? `<div class="wordCard ${p.color}"><div class="wordLabel">ТВОЁ СЛОВО</div><div class="word">${esc(p.word || '…')}</div>${partsHtml}</div>` : `<div class="waitingBox"><div class="waitingIcon">${info.emoji}</div><div><b>${esc(who ? who.name : 'Игрок')} объясняет</b><span>Слушайте, спорьте, угадывайте.</span></div></div>`;
    const canvasBlock = p.color === 'blue' ? `<div class="drawWrap"><canvas id="drawCanvas" class="drawCanvas" width="1000" height="600"></canvas>${mine ? '<div class="drawTools"><button class="btn small" data-act="drawClear">Очистить</button><button class="btn small" data-act="drawUndo">Отменить штрих</button></div>' : ''}</div>` : '';
    const answerBlock = mine ? `<div class="answerBtns"><button class="btn good" data-act="ok">✅ Угадали</button><button class="btn bad" data-act="fail">❌ Не угадали</button></div>` : '';
    return `<div class="explainHero explain-${p.color}">
      <div class="explainTop"><div class="colorBadge ${p.color}">${info.emoji}</div><div class="colorTitle"><div class="eyebrow">ЦВЕТ КЛЕТКИ</div><h2>${esc(info.name)}</h2><div class="colorAction">${esc(info.action)}</div></div><div class="timerRing" id="timerRing" style="--left:100"><span id="timerNum">90</span><small>сек</small></div></div>
      <div class="timerBarWrap"><div id="timerBar" class="timerBar" style="width:100%"></div></div>
      ${wordBlock}${canvasBlock}${answerBlock}
      <p class="microRule">${esc(info.hint)}</p>
    </div>`;
  }
  return '';
}
let danySel = [], danySelRound = -1;
function memCardHtml(id, opts){
  const c = memCard(id); const sel = opts && opts.selected ? ' sel' : '';
  const inner = `<img class="memImg" src="${esc(c.img||'')}" alt="Карта воспоминаний" draggable="false" loading="lazy">`; 
  if (opts && opts.button) return `<button type="button" class="memCard${sel}" data-act="danyPick" data-id="${esc(id)}">${inner}</button>`;
  return `<div class="memCard${sel}">${inner}</div>`;
}
function danyIdeaHtml(d, seeSecret){
  return `<div class="ideaCard"><div class="ideaLabel">Карта идей <span>5 слов</span></div><div class="ideaWords">${d.ideaWords.map((w,i)=>`<span class="ideaWord${seeSecret && i===d.secretIdx ? ' secret' : ''}">${i+1}. ${esc(w)}</span>`).join('')}</div>${seeSecret ? `<div class="danySecret"><span>ТВОЁ ТАЙНОЕ СЛОВО</span><b>${esc(d.ideaWords[d.secretIdx]||'')}</b></div>` : '<p class="muted small">Тайный номер видит только активный игрок.</p>'}</div>`;
}
function danyRulesHtml(open){
  return `<details class="card rules"${open ? ' open' : ''}><summary>Как играть в «Дэни»</summary><div class="rulesBody">
    <div class="ruleRow"><span class="ruleChip crimson">РОЛИ</span><span>Среди вас один Дэни, остальные — его альтернативные личности. Дэни виден только себе. Он мешает угадать и старается не выдать себя.</span></div>
    <div class="ruleRow"><span class="ruleChip blue">ХОД</span><span>Активный игрок видит 5 слов идеи и тайный номер слова. Он выбирает карты воспоминаний и показывает их всем. Говорить активному нельзя.</span></div>
    <div class="ruleRow"><span class="ruleChip green">РАЗГАДКА</span><span>Все спорят в Discord. Решающий игрок (следующий по кругу) называет слово. Верно → +1 к победе; ошибка → +1 к провалу.</span></div>
    <div class="ruleRow"><span class="ruleChip yellow">КОНЕЦ</span><span>6 верных ответов — личности победили. 3 ошибки — решающий раунд: все голосуют, кто Дэни. Угадали Дэни — победил Дэни, иначе — личности.</span></div>
  </div></details>`;
}
function danyStepsHtml(phase){
  const idx = phase==='dany_build'?0 : phase==='dany_guess'?1 : phase==='dany_reveal'?2 : 3;
  const labels=['Подсказка','Разговор','Вердикт','Голос'];
  return `<div class="danySteps">${labels.map((l,i)=>`<div class="danyStep${i===idx?' on':''}${i<idx?' past':''}"><span>${i+1}</span><b>${l}</b></div>`).join('')}</div>`;
}
function danyPipsHtml(total, done){
  let out=''; for(let i=0;i<total;i++) out += `<i class="dPip${i<done?' on':''}"></i>`;
  return `<span class="danyPips">${out}</span>`;
}
function renderDany(){
  const d = state.dany; if (!d) return;
  const active = state.players.find(p=>p.id===d.activeId) || state.players[0];
  const judge = state.players.find(p=>p.id===d.judgeId) || state.players[0];
  const isHost = state.hostId===session.id;
  if (danySelRound !== d.round) { danySel = []; danySelRound = d.round; }
  let stage = '';
  if (state.phase === 'dany_build') {
    const isActive = session.id === d.activeId;
    if (isActive) {
      const hand = (d.hand||[]).map(id=>memCardHtml(id,{button:true,selected:danySel.includes(id)})).join('');
      stage = `<div class="stageHead"><div class="eyebrow">ШАГ 1 · ПОДСКАЗКА</div><h2>Ты — активная личность</h2><p class="hint">Собери подсказку из карт воспоминаний. Выбери карты, которые намекают на тайное слово. Говорить и подсказывать словами нельзя.</p></div>${danyIdeaHtml(d,true)}<div class="handHead"><h3>Карты воспоминаний</h3><span class="handCount">${danySel.length} выбрано</span></div><div class="memGrid">${hand}</div><button class="btn primary big" data-act="danyShow" ${danySel.length ? '' : 'disabled'}>Показать карты всем →</button><p class="microRule">Можно выбрать от 1 до 7 карт. Нажми на карту ещё раз, чтобы снять выбор.</p>`;
    } else {
      stage = `<div class="stageHead"><div class="eyebrow">ШАГ 1 · ПОДСКАЗКА</div><h2>Ходит ${esc(active.name)}</h2><p class="hint">${esc(active.name)} выбирает карты воспоминаний. Подождите немного…</p></div>${danyIdeaHtml(d,false)}<div class="waitingBox"><div class="waitingIcon">🖼️</div><div><b>Готовим подсказку</b><span>Карты появятся на столе, как только активный игрок закончит.</span></div></div><p class="microRule">Активный игрок молчит. Решающий — ${esc(judge.name)} — позже назовёт слово.</p>`;
    }
  } else if (state.phase === 'dany_guess') {
    const chosen = (d.chosen||[]).map(id=>memCardHtml(id)).join('');
    const mineJudge = session.id===d.judgeId;
    const words = d.ideaWords.map((w,i)=>mineJudge ? `<button class="ideaVote" data-act="danyGuess" data-idx="${i}"><span class="voteNo">${i+1}</span>${esc(w)}</button>` : `<span class="ideaWord">${i+1}. ${esc(w)}</span>`).join('');
    stage = `<div class="stageHead"><div class="eyebrow">ШАГ 2 · РАЗГОВОР</div><h2>Слово за столом</h2><p class="hint">${esc(active.name)} показывает карты воспоминаний. Обсуждайте в Discord. ${mineJudge ? 'Ты — решающий: нажми слово, которое считаешь верным.' : 'Ответ называет решающий — ' + esc(judge.name) + '.'}</p></div><div class="danyTable">${chosen}</div><div class="wordPickTitle"><span>${mineJudge ? 'ТВОЙ ФИНАЛЬНЫЙ ОТВЕТ' : 'ПЯТЬ СЛОВ ИДЕИ'}</span><span class="muted small">${mineJudge ? 'решение окончательное' : 'решающий: ' + esc(judge.name)}</span></div><div class="ideaVoteGrid">${words}</div><p class="microRule">Активный игрок не говорит и не подсказывает словами.</p>`;
  } else if (state.phase === 'dany_reveal') {
    const ok = d.guessIdx===d.secretIdx;
    stage = `<div class="outcome ${ok ? 'ok' : 'miss'}"><span class="outcomeIcon">${ok ? '✓' : '✕'}</span><div><div class="eyebrow">${ok ? 'ВЕРНО' : 'НЕВЕРНО'}</div><h2>${ok ? 'Личности выиграли раунд' : 'Раунд упущен'}</h2></div></div><p class="hint">Решающий назвал: <b>${esc(d.ideaWords[d.guessIdx]||'—')}</b>. Загаданное слово: <b>${esc(d.ideaWords[d.secretIdx]||'—')}</b>.</p><div class="danyTable">${(d.chosen||[]).map(id=>memCardHtml(id)).join('')}</div>${isHost ? `<button class="btn primary big" data-act="danyNext">Следующий раунд →</button>` : '<p class="muted small">Ждём, пока хозяин комнаты начнёт следующий раунд.</p>'}`;
  } else if (state.phase === 'dany_final') {
    const votes = Object.keys(d.votes||{}).length;
    const btns = state.players.filter(p=>p.id!==session.id).map(p=>`<button class="ideaVote ${d.myVote===p.id ? 'selected' : ''}" data-act="danyVote" data-target="${esc(p.id)}">${esc(p.name)}</button>`).join('');
    stage = `<div class="stageHead"><div class="eyebrow">ФИНАЛЬНЫЙ РАУНД</div><h2>Кто из вас Дэни?</h2><p class="hint">Обсудите в Discord и проголосуйте. Игрок, на которого укажет большинство, раскрывает роль. Угадаете Дэни — победит Дэни, иначе — личности.</p></div><div class="voteProgress"><span>Голосов: ${votes} / ${state.players.length}</span><span class="voteBar"><i style="width:${Math.round(votes/state.players.length*100)}%"></i></span></div><div class="voteGrid">${btns}</div><p class="microRule">${d.myVote ? 'Твой голос: ' + esc((state.players.find(p=>p.id===d.myVote)||{}).name||'') : 'Выбери одного игрока — голос можно поменять до конца голосования.'}</p>`;
  } else if (state.phase === 'dany_end') {
    const fr = d.finalResult || {};
    const dn = state.players.find(p=>p.id===d.danyId);
    let head = '', sub = '';
    if (fr.type === 'success') { head = 'Альтернативные личности победили!'; sub = '6 верных ответов — они остаются в голове Дэни.'; }
    else if (fr.danyWon) { head = 'Дэни победил!'; sub = 'Личности указали не на того. Дэни остался один.'; }
    else { head = 'Альтернативные личности победили!'; sub = 'Они вычислили Дэни и остаются в голове.'; }
    stage = `<div class="winnerBox">${confettiHtml(38)}<div class="trophy">${fr.type === 'success' ? '🏆' : (fr.danyWon ? '😈' : '🏆')}</div><div class="eyebrow">ФИНАЛ</div><h2>${head}</h2><p class="hint">${sub}</p>${dn ? `<p class="danyRevealName">Дэни был(а): <b>${esc(dn.name)}</b></p>` : ''}<p class="muted small">Верно: ${d.success}/6 · Ошибок: ${d.fail}/3</p><div class="endBtns">${isHost ? '<button class="btn primary" data-act="again">↻ Ещё партию Дэни</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин комнаты может начать ещё раз.</span>'}</div></div>`;
  }
  const role = d.youAreDany ? `<span class="roleSeal">😈</span><div><span class="eyebrow">ТВОЯ РОЛЬ</span><b>ДЭНИ</b><small>Мешай личностям, не выдавай себя и останься в голове до конца.</small></div>` : `<span class="roleSeal">🙂</span><div><span class="eyebrow">ТВОЯ РОЛЬ</span><b>АЛЬТЕРНАТИВНАЯ ЛИЧНОСТЬ</b><small>Угадай слово вместе с другими. Но среди вас есть Дэни.</small></div>`;
  app.innerHTML = `<div class="screen danyScreen">
    <header class="gameTop"><div class="gameTopBrand"><span class="gameTopDie">🕵️</span><div><div class="eyebrow">КОМНАТА ${esc(state.code)} · ДЭНИ</div><div class="gameTopName">Голоса в голове</div></div></div><div class="roomActions"><button class="btn ghost small" data-act="copy">📋 Ссылка</button><button class="btn ghost small" data-act="leave">Выйти</button></div></header>
    ${danyStepsHtml(state.phase)}
    <div class="danyHead"><div class="danyStat"><b>${d.success}<small>/6</small></b><span>верно</span>${danyPipsHtml(6,d.success)}</div><div class="danyStat"><b>${d.fail}<small>/3</small></b><span>ошибок</span>${danyPipsHtml(3,d.fail)}</div><div class="danyStat"><b>${d.round}</b><span>раунд</span></div></div>
    <div class="danyRole ${d.youAreDany ? 'danyRole--dany' : ''}">${role}</div>
    <div class="danyTurn"><span class="whoChip"><span class="whoLabel">АКТИВНЫЙ</span><b>${esc(active.name)}</b></span><span class="whoArrow">→</span><span class="whoChip whoJudge"><span class="whoLabel">РЕШАЮЩИЙ</span><b>${esc(judge.name)}</b></span></div>
    <section class="card turnPanel danyPanel ${state.phase}">${stage}</section>
    ${danyRulesHtml(false)}
  </div>`;
}
function renderGame(){
  const atStart = state.players.filter(p=>p.pos===0).map(p=>esc(p.name)).join(', ');
  const curName = state.phase === 'ended' ? '' : (state.players[state.turn]?.name || '');
  app.innerHTML = `<div class="screen colorScreen">
    <header class="gameTop"><div class="gameTopBrand"><span class="gameTopDie">🎨</span><div><div class="eyebrow">КОМНАТА ${esc(state.code)}</div><div class="gameTopName">Цветная</div></div></div><div class="roomActions"><button class="btn ghost small" data-act="copy">📋 Ссылка</button><button class="btn ghost small" data-act="leave">Выйти</button></div></header>
    <div class="gameMetaBar"><span class="metaPill">🎯 Финиш — клетка ${state.finish || 25}</span><span class="metaPill">${state.phase==='ended' ? 'Партия завершена' : 'Ходит: ' + esc(curName)}</span>${atStart ? '<span class="metaPill">На старте: ' + atStart + '</span>' : ''}</div>
    <div class="playersRow">${playersHtml()}</div>
    <div class="gameLayout">
      <section class="boardCol"><div class="board">${boardCellsHtml()}</div><p class="boardCaption">Спираль ведёт от СТАРТА к ФИНИШУ в центре. Цвет клетки = способ объяснения.</p></section>
      <section class="playCol"><div class="card turnPanel">${turnHtml()}</div></section>
    </div>
    ${rulesHtml(false)}
  </div>`;
  afterRender();
}
function afterRender(){
  updateTimer();
  if (state.phase === 'explain' && state.pending && state.pending.color === 'blue') {
    const c = document.getElementById('drawCanvas');
    if (c) attachCanvas(c);
  }
  drawCanvasFromState();
}

function normPoint(c, e){ const r = c.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; }
function flushPoints(){ if (!pointBuf.length) return; const pts = pointBuf.splice(0); flushTimer = null; doAction('draw', {op:'pts', pts}); }
function attachCanvas(c){
  const mine = state.pending && state.pending.byId === session.id;
  if (!mine) return;
  c.addEventListener('pointerdown', e => { e.preventDefault(); ptrDown = true; try { c.setPointerCapture(e.pointerId) } catch {} const p = normPoint(c, e); doAction('draw', {op:'start', x:p[0], y:p[1]}); });
  c.addEventListener('pointermove', e => { if (!ptrDown) return; const p = normPoint(c, e); pointBuf.push([+p[0].toFixed(3), +p[1].toFixed(3)]); if (!flushTimer) flushTimer = setTimeout(flushPoints, 30); });
  const end = e => { if (!ptrDown) return; ptrDown = false; flushPoints(); try { c.releasePointerCapture(e.pointerId) } catch {} };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}
function drawCanvasFromState(){
  const c = document.getElementById('drawCanvas'); if (!c) return;
  const ctx = c.getContext('2d'); if (!ctx) return;
  const W = c.width, H = c.height;
  ctx.fillStyle = '#f7f3ea'; ctx.fillRect(0,0,W,H);
  ctx.strokeStyle = '#1d2433'; ctx.lineWidth = 8; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const stroke of (state.draw || [])) {
    if (!stroke || !stroke.length) continue;
    ctx.beginPath(); ctx.moveTo(stroke[0][0]*W, stroke[0][1]*H);
    for (let i=1;i<stroke.length;i++) ctx.lineTo(stroke[i][0]*W, stroke[i][1]*H);
    ctx.stroke();
  }
}
function applyDrawEvent(ev){ if(!state||!state.pending||state.pending.color!=='blue'||!ev) return; let d=Array.isArray(state.draw)?state.draw.slice():[]; if(ev.op==='start') d.push([[ev.x,ev.y]]); else if(ev.op==='pts'&&Array.isArray(ev.pts)){ if(!d.length) d.push([]); for(const p of ev.pts) d[d.length-1].push(p); } else if(ev.op==='clear') d=[]; else if(ev.op==='undo') d.pop(); state={...state,draw:d}; drawCanvasFromState(); }
function updateTimer(){
  const el = document.getElementById('timerNum'); if (!el) return;
  if (state.phase !== 'explain' || !state.pending) return;
  const left = Math.max(0, (state.pending.deadline - Date.now()) / 1000);
  el.textContent = String(Math.ceil(left));
  const pct = Math.max(0, Math.min(100, (left / 90) * 100));
  const bar = document.getElementById('timerBar'); if (bar) bar.style.width = pct + '%';
  const ring = document.getElementById('timerRing'); if (ring) { ring.style.setProperty('--left', String(pct)); ring.classList.toggle('danger', left <= 15); }
}
async function copyLink(){
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(session.code);
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована'); } catch { window.prompt('Скопируй ссылку:', link); }
}

function rollDiceAnimated(){
  if (diceAnimating) return; diceAnimating = true;
  const ov = document.createElement('div'); ov.className = 'diceOverlay';
  const wrap = document.createElement('div'); wrap.className = 'diceSlam';
  wrap.innerHTML = '<div class="diceCaption">Бросаем кубик…</div><div class="dieBig">' + dieFaceHtml(5) + '</div>';
  ov.appendChild(wrap); document.body.appendChild(ov);
  let n = 1 + Math.floor(Math.random()*6);
  const d = wrap.querySelector('.dieBig'); const iv = setInterval(()=>{ n = n % 6 + 1; d.innerHTML = dieFaceHtml(n); }, 70);
  setTimeout(()=>{ clearInterval(iv); ov.remove(); diceAnimating = false; doAction('roll'); }, 900);
}
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  if (a === 'copy') return copyLink();
  if (a === 'leave') return leaveRoom();
  if (a === 'drawClear') return doAction('draw', {op:'clear'});
  if (a === 'drawUndo') return doAction('draw', {op:'undo'});
  if (a === 'kick') { if (confirm('Убрать игрока из лобби?')) doAction('kick', {playerId:t.dataset.id}); return; }
  if (a === 'roll') return rollDiceAnimated();
  if (a === 'voteGame') return doAction('voteGame', {game:t.dataset.game});
  if (a === 'danyPick') { const id=t.dataset.id; if (danySel.includes(id)) danySel=danySel.filter(x=>x!==id); else if (danySel.length<7) danySel.push(id); renderDany(); return; }
  if (a === 'danyShow') return doAction('danyShow', {cards:danySel.slice()});
  if (a === 'danyGuess') return doAction('danyGuess', {idx:Number(t.dataset.idx)});
  if (a === 'danyNext') return doAction('danyNext');
  if (a === 'danyVote') return doAction('danyVote', {target:t.dataset.target});
  if (a === 'start' || a === 'ok' || a === 'fail' || a === 'skip' || a === 'again' || a === 'lobby') return doAction(a);
});

setInterval(updateTimer, 250);

async function boot(){
  try { WORDS = await (await fetch('words.json')).json(); } catch(e) { console.error(e); toast('Не загрузились слова'); }
  try { session = JSON.parse(sessionStorage.getItem('stol-session') || 'null'); } catch { session = null; }
  const rp = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  if (session && session.id && session.code && (!rp || rp === session.code) && !session.host) { renderHome(rp || session.code); connectGuest(session.code); return; }
  if (!session && rp) {
    let hs=null; try{ hs=JSON.parse(localStorage.getItem('stol-host-save:'+rp)||'null'); }catch{}
    if (hs && hs.code===rp && hs.hostId && Array.isArray(hs.players)) { const hp=hs.players.find(p=>p.id===hs.hostId); session={code:rp,id:hs.hostId,name:hp?hp.name:'Хозяин',host:true}; sessionStorage.setItem('stol-session',JSON.stringify(session)); history.replaceState(null,'','?room='+encodeURIComponent(rp)); startHost(rp, session.id, session.name); return; }
  }
  if (session && session.host && (!rp || rp === session.code)) {
    let hs=null; try{ hs=JSON.parse(localStorage.getItem('stol-host-save:'+session.code)||'null'); }catch{}
    if (hs && hs.code===session.code && hs.hostId===session.id && Array.isArray(hs.players)) { history.replaceState(null,'','?room='+encodeURIComponent(session.code)); startHost(session.code, session.id, session.name); return; }
    sessionStorage.removeItem('stol-session'); session=null; toast('Сохранённая комната не найдена — создай новую.');
  }
  if (rp && session && session.code !== rp) { const oldCode=session.code; session = null; sessionStorage.removeItem('stol-session'); try{ localStorage.removeItem('stol-host-save:'+oldCode); }catch{} }
  try{ localStorage.removeItem('stol-session'); localStorage.removeItem('stol-host-save'); }catch{} // tidy legacy shared keys
  renderHome(rp);
}
boot();
