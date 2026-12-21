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
function hostStateFor(viewerId){ const r=hostRoom; return {code:r.code, hostId:r.hostId, game:r.game, phase:r.phase, turn:r.turn, die:r.die, winnerId:r.winnerId, players:r.players.map(p=>({id:p.id,name:p.name,pos:p.pos,score:p.score,connected:!r.away||!r.away[p.id]})), pending:r.pending?{byId:r.pending.byId,color:r.pending.color,deadline:r.pending.deadline,word:r.pending.byId===viewerId?r.pending.word:null}:null, lastResult:r.lastResult, draw:r.draw, board:r.board, finish:25, turnMs:90000, dany:r.dany?danyPublic(viewerId):null}; }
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
function hostAct(msg){
  const r=hostRoom; if(!r) return 'Нет комнаты';
  const pid=String(msg.playerId||''); const player=r.players.find(p=>p.id===pid); if(!player) return 'Вы не в этой комнате';
  const cur=r.players[r.turn];
  switch(msg.type){
    case 'setGame': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase!=='lobby') return 'Игра уже идёт'; if(msg.game==='colors'||msg.game==='dany') r.game=msg.game; return '';
    case 'danyShow': { const d=r.dany; if(!d||r.phase!=='dany_build') return 'Сейчас нельзя'; if(pid!==r.players[d.activeIdx].id) return 'Карты выбирает только активный игрок'; if(!Array.isArray(msg.cards)) return 'Нет карт'; const cards=[...new Set(msg.cards.filter(x=>d.hand.includes(x)))]; if(!cards.length) return 'Выбери хотя бы одну карту'; d.chosen=cards; r.phase='dany_guess'; return ''; }
    case 'danyGuess': { const d=r.dany; if(!d||r.phase!=='dany_guess') return 'Сейчас нельзя'; if(pid!==r.players[(d.activeIdx+1)%r.players.length].id) return 'Ответ называет только решающий'; const idx=Number(msg.idx); if(!Number.isInteger(idx)||idx<0||idx>4) return 'Некорректный ответ'; d.guessIdx=idx; if(idx===d.secretIdx) d.success++; else d.fail++; if(d.success>=6){ r.phase='dany_end'; d.finalResult={type:'success',danyId:d.danyId}; } else if(d.fail>=3){ r.phase='dany_final'; d.votes={}; } else r.phase='dany_reveal'; return ''; }
    case 'danyNext': { const d=r.dany; if(!d||r.phase!=='dany_reveal') return 'Сейчас нельзя'; if(pid!==r.hostId) return 'Только хозяин комнаты'; d.activeIdx=(d.activeIdx+1)%r.players.length; d.round++; danyDeal(r); return ''; }
    case 'danyVote': { const d=r.dany; if(!d||r.phase!=='dany_final') return 'Сейчас нельзя'; if(!r.players.some(p=>p.id===msg.target)) return 'Нет такого игрока'; d.votes[pid]=msg.target; if(Object.keys(d.votes).length>=r.players.length) danyTally(r); return ''; }
    case 'start': if(pid!==r.hostId) return 'Начать может только хозяин комнаты'; if(r.players.length<2) return 'Нужно хотя бы 2 игрока'; if(r.game==='dany') return danyStart(r); for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'roll': { if(r.phase!=='roll') return 'Сейчас нельзя бросать кубик'; if(cur.id!==pid) return 'Сейчас не ваш ход'; const die=1+Math.floor(Math.random()*6); r.die=die; player.pos=Math.min(r.finish, player.pos+die); if(player.pos>=r.finish){ r.winnerId=player.id; r.phase='ended'; return ''; } const color=r.board[player.pos-1]; r.pending={byId:player.id,color,word:hostPickWord(color),deadline:Date.now()+90000}; r.phase='explain'; r.draw=[]; hostArmTimer(); return ''; }
    case 'ok': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может подтвердить'; hostFinish(true); return '';
    case 'fail': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может это сделать'; hostFinish(false); return '';
    case 'skip': if(pid!==r.hostId && pid!==cur.id) return 'Пропустить может хозяин или текущий игрок'; if(r.phase==='explain'){hostFinish(false); return '';} if(r.phase==='roll'){ r.turn=(r.turn+1)%r.players.length; r.die=null; return ''; } return 'Сейчас нечего пропускать';
    case 'again': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.game==='dany'){ if(r.phase!=='dany_end') return 'Игра ещё идёт'; return danyStart(r); } if(r.phase!=='ended') return 'Игра ещё идёт'; for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'lobby': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase==='lobby') return ''; r.phase='lobby'; r.dany=null; r.turn=0; r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; hostClearTimer(); for(const p of r.players){p.pos=0;p.score=0;} return '';
    case 'draw': if(r.phase!=='explain'||!r.pending||r.pending.color!=='blue') return ''; if(r.pending.byId!==pid) return ''; const x=Number(msg.x), y=Number(msg.y); if(msg.op==='start') r.draw.push([[x,y]]); else if(msg.op==='pts'&&Array.isArray(msg.pts)){ if(!r.draw.length) r.draw.push([]); for(const p of msg.pts) r.draw[r.draw.length-1].push(p); } else if(msg.op==='clear') r.draw=[]; else if(msg.op==='undo') r.draw.pop(); return '';
    case 'kick': if(pid!==r.hostId||r.phase!=='lobby') return 'Нельзя'; const idx=r.players.findIndex(p=>p.id===msg.playerId); if(idx>=0&&r.players[idx].id!==pid) r.players.splice(idx,1); return '';
    case 'leave': if(pid===r.hostId) return ''; if(r.phase==='lobby'){ r.players=r.players.filter(p=>p.id!==pid); } else { r.away=r.away||{}; r.away[pid]=true; } return '';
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
  hostRoom = resumedHost ? savedHost : {code,hostId,game:'colors',players:[{id:hostId,name,pos:0,score:0}],phase:'lobby',turn:0,die:null,pending:null,winnerId:null,lastResult:null,draw:[],finish:25,board:Array.from({length:25},(_,i)=>COLORS[i%5]),wordBags:{}};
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
  app.innerHTML = `<section class="hero">
    <div class="logo">🎲</div><h1>Стол</h1>
    <p>Настолки на четверых. Голос — в Discord, поле — здесь. Создай комнату и скинь ссылку.</p>
    <div class="legend"><span><b>🎨</b> рисуй</span><span><b>💡</b> одно слово</span><span><b>💬</b> словами</span><span><b>🧩</b> шарада</span><span><b>🔊</b> звуками</span></div>
  </section>
  <div class="home-grid">
    <form id="createForm" class="card"><h2>Создать комнату</h2>
      <div class="field"><label for="cname">Как тебя зовут</label><input id="cname" maxlength="20" placeholder="Имя" value="${esc(savedName)}" autocomplete="nickname"></div>
      <button class="btn primary big" type="submit">Создать комнату →</button>
      <p class="lobbyNote">Ты станешь хозяином комнаты. Ссылку дам скопировать.</p>
    </form>
    <form id="joinForm" class="card"><h2>Присоединиться</h2>
      <div class="field"><label for="jcode">Код комнаты</label><input id="jcode" maxlength="4" placeholder="ABCD" value="${esc(prefillCode||'')}" style="text-transform:uppercase;letter-spacing:.18em;font-weight:800"></div>
      <div class="field"><label for="jname">Как тебя зовут</label><input id="jname" maxlength="20" placeholder="Имя" value="${esc(savedName)}"></div>
      <button class="btn big" type="submit">Войти в комнату</button>
    </form>
  </div>
  <div class="home-rules">${rulesHtml(false)}</div>
  <p class="home-small">Играем вчетвером (можно 2–4). Слова — из большого русского набора.</p>`;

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
  return JSON.stringify([s.phase, s.turn, s.die, s.winnerId, s.lastResult, s.game, s.dany, s.players.map(p=>[p.id,p.name,p.pos,p.score,p.connected]), s.pending && [s.pending.byId, s.pending.color, s.pending.deadline, s.pending.word]]);
}
function ingestState(s){ removeJoinStatus();

  state = s; const sig = stateSig(s);
  if (sig !== lastSig) { lastSig = sig; render(); }
  drawCanvasFromState(); updateTimer();
}

function render(){ if (!state) return; if (state.phase === 'lobby') renderLobby(); else if (state.game === 'dany') renderDany(); else renderGame(); }

function lobbyGameHtml(){
  const isHost = state.hostId === session.id;
  const g = state.game || 'colors';
  const GAMES = { colors: {icon:'🎨', title:'Цветная', desc:'Кубик, спиральное поле из 25 клеток, 5 цветов и слова.'}, dany: {icon:'🕵️', title:'Дэни', desc:'Детектив: один Дэни среди личностей, карты воспоминаний и голосование.'} };
  const cards = Object.entries(GAMES).map(([id,x])=>`<button type="button" class="gameChoice ${g===id ? 'active' : ''}" data-act="setGame" data-game="${id}" ${isHost ? '' : 'disabled'}><span class="gcIcon">${x.icon}</span><b>${x.title}</b><small>${x.desc}</small></button>`).join('');
  return '<div class="gameChoices">' + cards + '</div>' + (isHost ? '<p class="lobbyNote">Хозяин комнаты выбирает игру — нажми на карточку.</p>' : '<p class="lobbyNote">Хозяин выбрал: ' + esc(g === 'dany' ? 'Дэни' : 'Цветная') + '</p>');
}
function renderLobby(){
  const isHost = state.hostId === session.id;
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(state.code);
  app.innerHTML = `<section class="card lobbyPanel">
    <div class="roombar"><div><div class="muted small">Комната</div><div class="code">${esc(state.code)}</div></div>
      <button class="btn" data-act="copy">📋 Скопировать ссылку</button> <button class="btn ghost" data-act="leave">Выйти</button></div>
    <div class="shareBox"><code>${esc(link)}</code><span class="muted small">Кидай в голосовой чат Discord — друзья откроют ссылку и введут имя.</span></div>
    <h2>Игроки <span class="count">${state.players.length}/4</span></h2>
    <div class="playerList">${state.players.map((p,i)=>{
      const host = p.id === state.hostId;
      return `<div class="plobby"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><span class="name">${esc(p.name)}</span>${host?'<span class="tag">хозяин</span>':''}${!p.connected?'<span class="offline">нет связи</span>':''}${isHost&&!host?`<button class="kick" data-act="kick" data-id="${esc(p.id)}" title="Убрать из лобби">×</button>`:''}</div>`;
    }).join('')}</div>
    ${lobbyGameHtml()}
    ${isHost ? `<button class="btn primary big" data-act="start" ${state.players.length<2?'disabled':''}>${state.game==='dany'?'Начать «Дэни»':'Начать «Цветную»'}</button><p class="lobbyNote">${state.players.length<2?'Нужно хотя бы 2 игрока — ждём друзей.':'Поехали! Первый ход — случайный.'}</p>` : '<p class="lobbyNote">Ждём, пока хозяин комнаты начнёт игру.</p>'}
  </section>${rulesHtml(false)}`;
}

function spiralPositions(){
  const n=5; const a=Array.from({length:n},()=>Array(n).fill(0)); let top=0,bottom=n-1,left=0,right=n-1,val=1;
  while(top<=bottom&&left<=right){ for(let c=left;c<=right;c++) a[top][c]=val++; top++; for(let r=top;r<=bottom;r++) a[r][right]=val++; right--; if(top<=bottom){ for(let c=right;c>=left;c--) a[bottom][c]=val++; bottom--; } if(left<=right){ for(let r=bottom;r>=top;r--) a[r][left]=val++; left++; } }
  const pos=[]; for(let r=0;r<n;r++) for(let c=0;c<n;c++) if(a[r][c]) pos[a[r][c]-1]=[r,c]; return pos;
}
function boardCellsHtml(){
  const pos=spiralPositions();
  return state.board.map((col, i) => {
    const n = i + 1; const here = state.players.filter(p => p.pos === n);
    const pawns = here.map(p => `<span class="pawn" style="--pc:${PLAYER_COLORS[state.players.indexOf(p)%4]}" title="${esc(p.name)}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span>`).join('');
    const tag = i===0 ? '<span class="cellTag">СТАРТ</span>' : (i===state.board.length-1 ? '<span class="cellTag">ФИНИШ</span>' : '');
    const [rr,cc]=pos[i];
    return `<div class="cell ${col}" style="grid-row:${rr+1};grid-column:${cc+1}"><span class="cellNum">${n}</span>${tag}<div class="cellPawns">${pawns}</div></div>`;
  }).join('');
}

function playersHtml(){
  const curId = state.phase === 'ended' ? null : (state.players[state.turn] && state.players[state.turn].id);
  return state.players.map((p,i)=>`<div class="pcard${p.id===curId?' current':''}"><div class="pavatar"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><span class="pname">${esc(p.name)}${p.id===session.id?' · ты':''}</span></div><span class="pmeta">${p.score} очк. · клетка ${p.pos}${p.connected?'':' · нет связи'}</span></div>`).join('');
}
function lastResultHtml(){
  if (!state.lastResult) return '';
  const r = state.lastResult;
  return `<div class="lastResult ${r.ok ? 'ok' : 'miss'}">${r.ok ? '✅ Угадали!' : '❌ Не угадали.'} Слово: <b>${esc(r.word)}</b> · объяснял(а) ${esc(r.byName)}</div>`;
}

function turnHtml(){
  const cur = state.players[state.turn] || state.players[0];
  if (state.phase === 'ended') {
    const w = state.players.find(p => p.id === state.winnerId);
    const isHost = state.hostId === session.id;
    const rows = [...state.players].sort((a,b)=>b.score-a.score || b.pos-a.pos).map(p=>`<tr><td>${esc(p.name)}</td><td>${p.score}</td><td>${p.pos}</td></tr>`).join('');
    return `<div class="winnerBox"><div class="trophy">🏆</div><h2>${esc(w ? w.name : 'Победа')}!</h2><table class="scoreTable"><thead><tr><th>Игрок</th><th>Очки</th><th>Клетка</th></tr></thead><tbody>${rows}</tbody></table>${lastResultHtml()}<div class="endBtns">${isHost ? '<button class="btn primary" data-act="again">↻ Играть ещё</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин комнаты может начать ещё раз.</span>'}</div></div>`;
  }
  if (state.phase === 'roll') {
    if (cur.id === session.id) return `<h2>Твой ход!</h2><p class="hint">Брось кубик: фишка пойдёт вперёд, клетка укажет цвет и способ объяснения.</p>${lastResultHtml()}<button class="btn primary big dice" data-act="roll">🎲 Бросить кубик</button>`;
    return `<h2>Сейчас не твой ход</h2><p class="hint">Кубик бросает <b>${esc(cur.name)}</b>. Кнопка «Бросить кубик» — только на его экране.</p>${lastResultHtml()}${state.hostId===session.id ? '<button class="btn ghost small" data-act="skip">Пропустить ход</button>' : ''}`;
  }
  if (state.phase === 'explain' && state.pending) {
    const p = state.pending; const info = COLOR_INFO[p.color] || COLOR_INFO.blue; const mine = p.byId === session.id; const who = state.players.find(x=>x.id===p.byId);
    const parts = String(p.word || '').split('-').filter(Boolean);
    const partsHtml = (mine && p.color === 'red' && parts.length > 1) ? `<div class="muted small" style="margin-top:6px">Части: ${parts.map(esc).join(' + ')} → <b>${esc(p.word.replace(/-/g,''))}</b></div>` : '';
    const wordBlock = mine ? `<div class="wordCard ${p.color}"><div class="wordLabel">Твоё слово</div><div class="word">${esc(p.word || '…')}</div>${partsHtml}<p>${esc(info.hint)}</p></div>` : `<p class="waiting">${esc(who ? who.name : 'Игрок')} объясняет. Слушайте и угадывайте!</p>`;
    const canvasBlock = p.color === 'blue' ? `<div class="drawWrap"><canvas id="drawCanvas" class="drawCanvas" width="1000" height="600"></canvas>${mine ? '<div class="drawTools"><button class="btn small" data-act="drawClear">Очистить</button><button class="btn small" data-act="drawUndo">Отменить штрих</button></div>' : ''}</div>` : '';
    const answerBlock = mine ? `<div class="answerBtns"><button class="btn good" data-act="ok">✅ Угадали</button><button class="btn bad" data-act="fail">❌ Не угадали</button></div>` : '';
    return `<div class="explainHead"><span class="colorPill ${p.color}">${info.emoji} ${esc(info.name)} · ${esc(info.action)}</span><span class="diceChip">🎲 ${state.die}</span><span class="timer">⏱ <span id="timerNum">90</span> с</span></div><div class="timerBarWrap"><div id="timerBar" class="timerBar" style="width:100%"></div></div>${wordBlock}${canvasBlock}${answerBlock}`;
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
  return `<div class="ideaCard"><div class="ideaLabel">Карта идей · 5 слов</div><div class="ideaWords">${d.ideaWords.map((w,i)=>`<span class="ideaWord${seeSecret && i===d.secretIdx ? ' secret' : ''}">${i+1}. ${esc(w)}</span>`).join('')}</div>${seeSecret ? `<p class="danySecret">Твоё тайное слово: <b>${esc(d.ideaWords[d.secretIdx]||'')}</b></p>` : '<p class="muted small">Тайное слово видит только активный игрок.</p>'}</div>`;
}
function danyRulesHtml(open){
  return `<details class="card rules"${open ? ' open' : ''}><summary>Как играть в «Дэни»</summary><div class="rulesBody">
    <div class="ruleRow"><span class="ruleChip crimson">РОЛИ</span><span>Среди вас один Дэни, остальные — его альтернативные личности. Дэни виден только себе. Он мешает угадать и старается не выдать себя.</span></div>
    <div class="ruleRow"><span class="ruleChip blue">ХОД</span><span>Активный игрок видит 5 слов идеи и тайный номер слова. Он выбирает карты воспоминаний и показывает их всем. Говорить активному нельзя.</span></div>
    <div class="ruleRow"><span class="ruleChip green">РАЗГАДКА</span><span>Все спорят в Discord. Решающий игрок (следующий по кругу) называет слово. Верно → +1 к победе; ошибка → +1 к провалу.</span></div>
    <div class="ruleRow"><span class="ruleChip yellow">КОНЕЦ</span><span>6 верных ответов — личности победили. 3 ошибки — решающий раунд: все голосуют, кто Дэни. Угадали Дэни — победил Дэни, иначе — личности.</span></div>
  </div></details>`;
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
      stage = `<h2>Ты — активная личность</h2><p class="hint">Возьми карту идеи и тайно — номер слова. Собери подсказку из карт воспоминаний: выбери их и покажи всем. Говорить и подсказывать словами нельзя.</p>${danyIdeaHtml(d,true)}<h3>Карты воспоминаний · выбрано ${danySel.length}</h3><div class="memGrid">${hand}</div><button class="btn primary big" data-act="danyShow" ${danySel.length ? '' : 'disabled'}>Показать карты всем →</button>`;
    } else {
      stage = `<h2>Ходит ${esc(active.name)}</h2><p class="hint">Он(а) готовит подсказку из карт воспоминаний. Подождите…</p>${danyIdeaHtml(d,false)}<p class="muted small">Активный игрок молчит, остальные обсуждают в Discord. Ответ назовёт решающий: ${esc(judge.name)}.</p>`;
    }
  } else if (state.phase === 'dany_guess') {
    const chosen = (d.chosen||[]).map(id=>memCardHtml(id)).join('');
    const mineJudge = session.id===d.judgeId;
    const words = d.ideaWords.map((w,i)=>mineJudge ? `<button class="ideaVote" data-act="danyGuess" data-idx="${i}">${i+1}. ${esc(w)}</button>` : `<span class="ideaWord">${i+1}. ${esc(w)}</span>`).join('');
    stage = `<h2>Обсуждайте!</h2><p class="hint">${esc(active.name)} показывает карты воспоминаний. ${mineJudge ? 'Ты — решающий: выбери слово, которое считаешь верным.' : 'Ответ называет решающий — ' + esc(judge.name) + '.'}</p><div class="danyTable">${chosen}</div><div class="ideaVoteGrid">${words}</div><p class="muted small">Активный игрок не говорит. Остальные спорят в Discord.</p>`;
  } else if (state.phase === 'dany_reveal') {
    const ok = d.guessIdx===d.secretIdx;
    stage = `<h2>${ok ? '✅ Верно!' : '❌ Неверно.'}</h2><p class="hint">Решающий назвал: <b>${esc(d.ideaWords[d.guessIdx]||'—')}</b>. Загаданное слово: <b>${esc(d.ideaWords[d.secretIdx]||'—')}</b>.</p><div class="danyTable">${(d.chosen||[]).map(id=>memCardHtml(id)).join('')}</div>${isHost ? `<button class="btn primary big" data-act="danyNext">Следующий раунд →</button>` : '<p class="muted small">Ждём, пока хозяин комнаты начнёт следующий раунд.</p>'}`;
  } else if (state.phase === 'dany_final') {
    const votes = Object.keys(d.votes||{}).length;
    const btns = state.players.filter(p=>p.id!==session.id).map(p=>`<button class="ideaVote ${d.myVote===p.id ? 'selected' : ''}" data-act="danyVote" data-target="${esc(p.id)}">${esc(p.name)}</button>`).join('');
    stage = `<h2>Решающий раунд: кто Дэни?</h2><p class="hint">Обсудите в Discord и проголосуйте. У тебя голос: ${d.myVote ? 'за ' + esc((state.players.find(p=>p.id===d.myVote)||{}).name||'') : 'ещё нет'}.</p><p class="muted small">Голосов: ${votes}/${state.players.length}</p><div class="ideaVoteGrid">${btns}</div>`;
  } else if (state.phase === 'dany_end') {
    const fr = d.finalResult || {};
    const dn = state.players.find(p=>p.id===d.danyId);
    let head = '', sub = '';
    if (fr.type === 'success') { head = '🎉 Альтернативные личности победили!'; sub = '6 верных ответов — они остаются в голове Дэни.'; }
    else if (fr.danyWon) { head = '😈 Дэни победил!'; sub = 'Личности указали не на того. Дэни остался один.'; }
    else { head = '🎉 Альтернативные личности победили!'; sub = 'Они вычислили Дэни и остаются в голове.'; }
    stage = `<div class="winnerBox"><div class="trophy">${fr.type === 'success' ? '🏆' : (fr.danyWon ? '😈' : '🏆')}</div><h2>${head}</h2><p class="hint">${sub}</p>${dn ? `<p>Дэни был(а): <b>${esc(dn.name)}</b></p>` : ''}<p class="muted small">Верно: ${d.success}/6 · Ошибок: ${d.fail}/3</p><div class="endBtns">${isHost ? '<button class="btn primary" data-act="again">↻ Ещё партию Дэни</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин комнаты может начать ещё раз.</span>'}</div></div>`;
  }
  const role = d.youAreDany ? '😈 Ты — ДЭНИ. Мешай им, но не выдавай себя.' : '🙂 Ты — альтернативная личность. Угадай слово.';
  app.innerHTML = `<div class="gameTop"><div>Комната <span class="codeSmall">${esc(state.code)}</span> · ДЭНИ</div><button class="btn ghost small" data-act="copy">📋 ссылка</button> <button class="btn ghost small" data-act="leave">Выйти</button></div>
    <div class="danyHead"><div class="danyStat"><b>${d.success}</b><span>верно из 6</span></div><div class="danyStat"><b>${d.fail}</b><span>ошибок из 3</span></div><div class="danyStat"><b>${d.round}</b><span>раунд</span></div></div>
    <div class="danyRole ${d.youAreDany ? 'danyRole--dany' : ''}">${role}</div>
    <p class="danyTurn">Активный: <b>${esc(active.name)}</b> · Решающий: <b>${esc(judge.name)}</b></p>
    <section class="card turnPanel">${stage}</section>
    ${danyRulesHtml(false)}`;
}
function renderGame(){
  const atStart = state.players.filter(p=>p.pos===0).map(p=>esc(p.name)).join(', ');
  app.innerHTML = `<div class="gameTop"><div>Комната <span class="codeSmall">${esc(state.code)}</span></div><button class="btn ghost small" data-act="copy">📋 скопировать ссылку</button> <button class="btn ghost small" data-act="leave">Выйти</button></div>
  <div class="boardTop">${atStart ? 'Старт: ' + atStart : ''}</div>
  <div class="board">${boardCellsHtml()}</div>
  <div class="playersRow">${playersHtml()}</div>
  <section class="card turnPanel">${turnHtml()}</section>
  ${rulesHtml(false)}`;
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
  const bar = document.getElementById('timerBar');
  if (bar) bar.style.width = Math.max(0, Math.min(100, (left / 90) * 100)) + '%';
}

async function copyLink(){
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(session.code);
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована'); } catch { window.prompt('Скопируй ссылку:', link); }
}

function rollDiceAnimated(){
  if (diceAnimating) return; diceAnimating = true;
  const ov = document.createElement('div'); ov.className = 'diceOverlay';
  const d = document.createElement('div'); d.className = 'dieBig'; d.textContent = '⚄'; ov.appendChild(d); document.body.appendChild(ov);
  const faces = ['⚀','⚁','⚂','⚃','⚄','⚅']; let n = Math.floor(Math.random()*6);
  const iv = setInterval(()=>{ n=(n+1)%6; d.textContent=faces[n]; }, 70);
  setTimeout(()=>{ clearInterval(iv); ov.remove(); diceAnimating=false; doAction('roll'); }, 850);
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
  if (a === 'setGame') return doAction('setGame', {game:t.dataset.game});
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
