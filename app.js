const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const COLORS = ['blue','yellow','green','red','crimson'];
const COLOR_INFO = {
  blue: {name:'Синий', emoji:'🎨', action:'РИСУЙ', hint:'Нарисуй слово. Нельзя буквы и цифры.'},
  yellow: {name:'Жёлтый', emoji:'💡', action:'ОДНО СЛОВО', hint:'Подскажи одним словом-ассоциацией.'},
  green: {name:'Зелёный', emoji:'💬', action:'ОБЪЯСНЯЙ СЛОВАМИ', hint:'Объясни словами. Не называй само слово и однокоренные.'},
  red: {name:'Красный', emoji:'🧩', action:'ШАРАДА', hint:'Объясни части слова по очереди, не называя его целиком.'},
  crimson: {name:'Малиновый', emoji:'🤸', action:'ПАНТОМИМА', hint:'Покажи слово жестами. Молча.'},
};
const PLAYER_COLORS = ['#ff8585','#6ab7ff','#ffd166','#7fe0a5'];
let session = null, state = null, es = null, lastSig = '';
let mqttClient = null, hostRoom = null, hostTimer = null, hostInit = false, WORDS = null, topics = null;
let toastTimer = null;
let ptrDown = false, pointBuf = [], flushTimer = null;

function esc(s){ return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function toast(msg){ toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(()=>toastEl.classList.remove('show'), 2800); }
function newId(){ return (crypto.randomUUID && crypto.randomUUID()) || ('p' + Math.random().toString(36).slice(2) + Date.now()); }


const MQTT_URL = 'wss://broker.emqx.io:8084/mqtt';
function makeCode(){ const A='ABCDEFGHJKLMNPQRSTUVWXYZ'; let c=''; for(let i=0;i<4;i++) c += A[Math.floor(Math.random()*A.length)]; return c; }
function baseTopics(code){ return {state:'stol2026/'+code+'/state', act:'stol2026/'+code+'/act', word:'stol2026/'+code+'/word', deny:'stol2026/'+code+'/deny'}; }
function shuffleArr(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function hostStateFor(viewerId){ const r=hostRoom; return {code:r.code, hostId:r.hostId, phase:r.phase, turn:r.turn, die:r.die, winnerId:r.winnerId, players:r.players.map(p=>({id:p.id,name:p.name,pos:p.pos,score:p.score,connected:true})), pending:r.pending?{byId:r.pending.byId,color:r.pending.color,deadline:r.pending.deadline,word:r.pending.byId===viewerId?r.pending.word:null}:null, lastResult:r.lastResult, draw:r.draw, board:r.board, finish:30, turnMs:60000}; }
function hostClearTimer(){ if(hostTimer){ clearTimeout(hostTimer); hostTimer=null; } }
function hostPickWord(color){ const r=hostRoom; const list=(WORDS && WORDS[color]) || ['СЛОВО']; let bag=r.wordBags[color]; if(!bag||!bag.length){ bag=shuffleArr(list.map((_,i)=>i)); r.wordBags[color]=bag; } return list[bag.pop()]; }
function hostFinish(ok){ const r=hostRoom; const pend=r.pending; if(!pend) return; const who=r.players.find(p=>p.id===pend.byId); r.lastResult={ok,word:pend.word,color:pend.color,byId:pend.byId,byName:who?who.name:''}; if(ok&&who){ who.score++; if(who.pos<r.finish) who.pos++; if(who.pos>=r.finish){ r.winnerId=who.id; r.phase='ended'; r.pending=null; r.die=null; r.draw=[]; hostClearTimer(); return; } } r.phase='roll'; r.turn=(r.turn+1)%r.players.length; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); }
function hostArmTimer(){ hostClearTimer(); hostTimer=setTimeout(()=>{ if(hostRoom && hostRoom.phase==='explain' && hostRoom.pending){ hostFinish(false); hostBroadcast(); } }, 60150); }
function hostAct(msg){
  const r=hostRoom; if(!r) return 'Нет комнаты';
  const pid=String(msg.playerId||''); const player=r.players.find(p=>p.id===pid); if(!player) return 'Вы не в этой комнате';
  const cur=r.players[r.turn];
  switch(msg.type){
    case 'start': if(pid!==r.hostId) return 'Начать может только хозяин комнаты'; if(r.players.length<2) return 'Нужно хотя бы 2 игрока'; for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'roll': { if(r.phase!=='roll') return 'Сейчас нельзя бросать кубик'; if(cur.id!==pid) return 'Сейчас не ваш ход'; const die=1+Math.floor(Math.random()*6); r.die=die; player.pos=Math.min(r.finish, player.pos+die); if(player.pos>=r.finish){ r.winnerId=player.id; r.phase='ended'; return ''; } const color=r.board[player.pos-1]; r.pending={byId:player.id,color,word:hostPickWord(color),deadline:Date.now()+60000}; r.phase='explain'; r.draw=[]; hostArmTimer(); return ''; }
    case 'ok': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может подтвердить'; hostFinish(true); return '';
    case 'fail': if(r.phase!=='explain'||!r.pending) return 'Сейчас нечего угадывать'; if(r.pending.byId!==pid) return 'Только объясняющий может это сделать'; hostFinish(false); return '';
    case 'skip': if(pid!==r.hostId && pid!==cur.id) return 'Пропустить может хозяин или текущий игрок'; if(r.phase==='explain'){hostFinish(false); return '';} if(r.phase==='roll'){ r.turn=(r.turn+1)%r.players.length; r.die=null; return ''; } return 'Сейчас нечего пропускать';
    case 'again': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase!=='ended') return 'Игра ещё идёт'; for(const p of r.players){p.pos=0;p.score=0;} r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'lobby': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase==='lobby') return ''; r.phase='lobby'; r.turn=0; r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; hostClearTimer(); for(const p of r.players){p.pos=0;p.score=0;} return '';
    case 'draw': if(r.phase!=='explain'||!r.pending||r.pending.color!=='blue') return ''; if(r.pending.byId!==pid) return ''; const x=Number(msg.x), y=Number(msg.y); if(msg.op==='start') r.draw.push([[x,y]]); else if(msg.op==='pts'&&Array.isArray(msg.pts)){ if(!r.draw.length) r.draw.push([]); for(const p of msg.pts) r.draw[r.draw.length-1].push(p); } else if(msg.op==='clear') r.draw=[]; else if(msg.op==='undo') r.draw.pop(); return '';
    case 'kick': if(pid!==r.hostId||r.phase!=='lobby') return 'Нельзя'; const idx=r.players.findIndex(p=>p.id===msg.playerId); if(idx>=0&&r.players[idx].id!==pid) r.players.splice(idx,1); return '';
    default: return '';
  }
}
function hostBroadcast(){ if(!hostRoom||!mqttClient) return; mqttClient.publish(topics.state, JSON.stringify(hostStateFor(null)), {retain:true,qos:0}); if(hostRoom.pending) mqttClient.publish(topics.word+'/'+hostRoom.pending.byId, hostRoom.pending.word, {retain:true,qos:0}); ingestState(hostStateFor(session.id)); }
function hostPublishDeny(id, error){ try{ mqttClient.publish(topics.deny, JSON.stringify({id,error}), {qos:0}); }catch{} }
function startHost(code, hostId, name){
  topics=baseTopics(code); hostInit=false; hostRoom={code,hostId,players:[{id:hostId,name,pos:0,score:0}],phase:'lobby',turn:0,die:null,pending:null,winnerId:null,lastResult:null,draw:[],finish:30,board:Array.from({length:30},(_,i)=>COLORS[i%5]),wordBags:{}};
  if(mqttClient){ try{mqttClient.end(true)}catch{} }
  mqttClient=window.mqtt.connect(MQTT_URL,{clientId:'stolh_'+Math.random().toString(16).slice(2),reconnectPeriod:2000,connectTimeout:15000,keepalive:30});
  mqttClient.on('connect',()=>{ mqttClient.subscribe(topics.act,{qos:0}); if(!hostInit){ hostInit=true; toast('Комната создана — ссылку можно копировать'); } hostBroadcast(); });
  mqttClient.on('message',(t,payload)=>{ if(t!==topics.act) return; let msg=null; try{msg=JSON.parse(payload.toString())}catch{return} if(!msg||typeof msg!=='object') return;
    if(msg.type==='join'){ const id=String(msg.playerId||''); const nm=String(msg.name||'Игрок').trim().slice(0,20)||'Игрок'; if(!id) return; const ex=hostRoom.players.find(x=>x.id===id); if(ex){ ex.name=nm; } else if(hostRoom.phase==='lobby' && hostRoom.players.length<4){ hostRoom.players.push({id,name:nm,pos:0,score:0}); } else { hostPublishDeny(id, hostRoom.phase!=='lobby' ? 'Игра уже идёт — попроси новую комнату' : 'В комнате уже 4 игрока'); return; } hostBroadcast(); return; }
    const err=hostAct(msg); if(err) console.warn('act',err); hostBroadcast(); });
  mqttClient.on('error',e=>toast('Связь комнаты: '+e.message));
}
function connectGuest(code){
  topics=baseTopics(code); hostRoom=null; state=null; lastSig='';
  if(mqttClient){ try{mqttClient.end(true)}catch{} }
  mqttClient=window.mqtt.connect(MQTT_URL,{clientId:'stolg_'+Math.random().toString(16).slice(2),reconnectPeriod:2000,connectTimeout:15000,keepalive:30});
  mqttClient.on('connect',()=>{ mqttClient.subscribe([topics.state, topics.word+'/'+session.id, topics.deny],{qos:0}); mqttClient.publish(topics.act, JSON.stringify({type:'join',playerId:session.id,name:session.name}), {qos:0}); });
  mqttClient.on('message',(t,payload)=>{ const str=payload.toString();
    if(t===topics.state){ try{ ingestState(JSON.parse(str)); }catch(e){ console.warn(e); } }
    else if(t===topics.word+'/'+session.id){ if(state&&state.pending&&state.pending.byId===session.id&&state.pending.word!==str){ state={...state,pending:{...state.pending,word:str}}; ingestState(state); } }
    else if(t===topics.deny){ try{ const d=JSON.parse(str); if(d.id===session.id){ toast(d.error||'Не удалось войти'); localStorage.removeItem('stol-session'); session=null; mqttClient.end(true); mqttClient=null; renderHome(code); } }catch{} }
  });
  mqttClient.on('error',e=>toast('Связь комнаты: '+e.message));
  setTimeout(()=>{ if(!state) toast('Комната не отвечает. Проверь код или попроси у хозяина новую ссылку.'); }, 4500);
}
function doAction(type, extra){
  const msg=Object.assign({}, extra||{}, {playerId:session.id, type});
  if(session.host && hostRoom){ const err=hostAct(msg); if(err) toast(err); hostBroadcast(); }
  else if(mqttClient && mqttClient.connected){ mqttClient.publish(topics.act, JSON.stringify(msg), {qos:0}); }
  else toast('Нет связи с комнатой — подожди…');
}

function rulesHtml(open){
  return `<details class="card rules"${open ? ' open' : ''}><summary>5 цветов — как объяснять</summary><div class="rulesBody">
    <div class="ruleRow"><span class="ruleChip blue">СИНИЙ</span><span>Рисуй. Без букв и цифр.</span></div>
    <div class="ruleRow"><span class="ruleChip yellow">ЖЁЛТЫЙ</span><span>Можно сказать только одно слово-подсказку.</span></div>
    <div class="ruleRow"><span class="ruleChip green">ЗЕЛЁНЫЙ</span><span>Объясняй словами. Само слово и однокоренные — нельзя.</span></div>
    <div class="ruleRow"><span class="ruleChip red">КРАСНЫЙ</span><span>Шарада: объясни части слова по отдельности. Например, конь + як = коньяк.</span></div>
    <div class="ruleRow"><span class="ruleChip crimson">МАЛИНОВЫЙ</span><span>Пантомима: покажи слово жестами и мимикой. Молча.</span></div>
    <p class="muted small" style="margin:4px 0 0">Бросай кубик → фишка идёт вперёд → клетка подсказывает цвет слова. Угадали — +1 очко и шаг вперёд. Кто первый дойдёт до клетки 30 — победил.</p>
  </div></details>`;
}

function renderHome(prefillCode){
  const savedName = localStorage.getItem('stol-name') || '';
  app.innerHTML = `<section class="hero">
    <div class="logo">🎲</div><h1>Стол</h1>
    <p>Настолки на четверых. Голос — в Discord, поле — здесь. Создай комнату и скинь ссылку.</p>
    <div class="legend"><span><b>🎨</b> рисуй</span><span><b>💡</b> одно слово</span><span><b>💬</b> словами</span><span><b>🧩</b> шарада</span><span><b>🤸</b> пантомима</span></div>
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
    localStorage.setItem('stol-session', JSON.stringify(session)); localStorage.setItem('stol-name', name);
    history.replaceState(null, '', '?room=' + encodeURIComponent(code)); startHost(code, id, name);
  });
  document.getElementById('joinForm').addEventListener('submit', e => {
    e.preventDefault(); const code = document.getElementById('jcode').value.trim().toUpperCase(); const name = (document.getElementById('jname').value || '').trim().slice(0,20) || 'Игрок';
    if (!/^[A-Z]{4}$/.test(code)) return toast('Код комнаты — 4 буквы');
    const id = newId(); session = {code, id, name};
    localStorage.setItem('stol-session', JSON.stringify(session)); localStorage.setItem('stol-name', name);
    history.replaceState(null, '', '?room=' + encodeURIComponent(code)); connectGuest(code);
  });
}

function stateSig(s){
  return JSON.stringify([s.phase, s.turn, s.die, s.winnerId, s.lastResult, s.players.map(p=>[p.id,p.name,p.pos,p.score,p.connected]), s.pending && [s.pending.byId, s.pending.color, s.pending.deadline, s.pending.word]]);
}
function ingestState(s){
  state = s; const sig = stateSig(s);
  if (sig !== lastSig) { lastSig = sig; render(); }
  drawCanvasFromState(); updateTimer();
}

function render(){ if (!state) return; if (state.phase === 'lobby') renderLobby(); else renderGame(); }

function renderLobby(){
  const isHost = state.hostId === session.id;
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(state.code);
  app.innerHTML = `<section class="card lobbyPanel">
    <div class="roombar"><div><div class="muted small">Комната</div><div class="code">${esc(state.code)}</div></div>
      <button class="btn" data-act="copy">📋 Скопировать ссылку</button></div>
    <div class="shareBox"><code>${esc(link)}</code><span class="muted small">Кидай в голосовой чат Discord — друзья откроют ссылку и введут имя.</span></div>
    <h2>Игроки <span class="count">${state.players.length}/4</span></h2>
    <div class="playerList">${state.players.map((p,i)=>{
      const host = p.id === state.hostId;
      return `<div class="plobby"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><span class="name">${esc(p.name)}</span>${host?'<span class="tag">хозяин</span>':''}${!p.connected?'<span class="offline">нет связи</span>':''}${isHost&&!host?`<button class="kick" data-act="kick" data-id="${esc(p.id)}" title="Убрать из лобби">×</button>`:''}</div>`;
    }).join('')}</div>
    <div class="card" style="padding:14px 16px;margin-bottom:14px"><b>🎨 Цветная</b><br><span class="muted small">Кубик, поле из 30 клеток, 5 цветов и слова. До 4 игроков. Голос — в Discord.</span></div>
    ${isHost ? `<button class="btn primary big" data-act="start" ${state.players.length<2?'disabled':''}>Начать игру</button><p class="lobbyNote">${state.players.length<2?'Нужно хотя бы 2 игрока — ждём друзей.':'Поехали! Первый ход — случайный.'}</p>` : '<p class="lobbyNote">Ждём, пока хозяин комнаты начнёт игру.</p>'}
  </section>${rulesHtml(false)}`;
}

function boardCellsHtml(){
  return state.board.map((col, i) => {
    const n = i + 1; const here = state.players.filter(p => p.pos === n);
    const pawns = here.map(p => `<span class="pawn" style="--pc:${PLAYER_COLORS[state.players.indexOf(p)%4]}" title="${esc(p.name)}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span>`).join('');
    return `<div class="cell ${col}"><span class="cellNum">${n}</span><div class="cellPawns">${pawns}</div></div>`;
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
    return `<h2>Ход: ${esc(cur.name)}</h2><p class="hint">Ждём, пока ${esc(cur.name)} бросит кубик.</p>${lastResultHtml()}<button class="btn ghost small" data-act="skip">Пропустить ход</button>`;
  }
  if (state.phase === 'explain' && state.pending) {
    const p = state.pending; const info = COLOR_INFO[p.color] || COLOR_INFO.blue; const mine = p.byId === session.id; const who = state.players.find(x=>x.id===p.byId);
    const parts = String(p.word || '').split('-').filter(Boolean);
    const partsHtml = (mine && p.color === 'red' && parts.length > 1) ? `<div class="muted small" style="margin-top:6px">Части: ${parts.map(esc).join(' + ')} → <b>${esc(p.word.replace(/-/g,''))}</b></div>` : '';
    const wordBlock = mine ? `<div class="wordCard ${p.color}"><div class="wordLabel">Твоё слово</div><div class="word">${esc(p.word || '…')}</div>${partsHtml}<p>${esc(info.hint)}</p></div>` : `<p class="waiting">${esc(who ? who.name : 'Игрок')} объясняет. Слушайте и угадывайте!</p>`;
    const canvasBlock = p.color === 'blue' ? `<div class="drawWrap"><canvas id="drawCanvas" class="drawCanvas" width="1000" height="600"></canvas>${mine ? '<div class="drawTools"><button class="btn small" data-act="drawClear">Очистить</button><button class="btn small" data-act="drawUndo">Отменить штрих</button></div>' : ''}</div>` : '';
    const answerBlock = mine ? `<div class="answerBtns"><button class="btn good" data-act="ok">✅ Угадали</button><button class="btn bad" data-act="fail">❌ Не угадали</button></div>` : '';
    return `<div class="explainHead"><span class="colorPill ${p.color}">${info.emoji} ${esc(info.name)} · ${esc(info.action)}</span><span class="timer">⏱ <span id="timerNum">60</span> с</span></div><div class="timerBarWrap"><div id="timerBar" class="timerBar" style="width:100%"></div></div>${wordBlock}${canvasBlock}${answerBlock}`;
  }
  return '';
}

function renderGame(){
  const atStart = state.players.filter(p=>p.pos===0).map(p=>esc(p.name)).join(', ');
  app.innerHTML = `<div class="gameTop"><div>Комната <span class="codeSmall">${esc(state.code)}</span></div><button class="btn ghost small" data-act="copy">📋 скопировать ссылку</button></div>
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
  c.addEventListener('pointermove', e => { if (!ptrDown) return; const p = normPoint(c, e); pointBuf.push([+p[0].toFixed(3), +p[1].toFixed(3)]); if (!flushTimer) flushTimer = setTimeout(flushPoints, 60); });
  const end = e => { if (!ptrDown) return; ptrDown = false; flushPoints(); try { c.releasePointerCapture(e.pointerId) } catch {} };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}
function drawCanvasFromState(){
  const c = document.getElementById('drawCanvas'); if (!c) return;
  const ctx = c.getContext('2d'); if (!ctx) return;
  const W = c.width, H = c.height;
  ctx.fillStyle = '#f7f3ea'; ctx.fillRect(0,0,W,H);
  ctx.strokeStyle = '#1d2433'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const stroke of (state.draw || [])) {
    if (!stroke || !stroke.length) continue;
    ctx.beginPath(); ctx.moveTo(stroke[0][0]*W, stroke[0][1]*H);
    for (let i=1;i<stroke.length;i++) ctx.lineTo(stroke[i][0]*W, stroke[i][1]*H);
    ctx.stroke();
  }
}
function updateTimer(){
  const el = document.getElementById('timerNum'); if (!el) return;
  if (state.phase !== 'explain' || !state.pending) return;
  const left = Math.max(0, (state.pending.deadline - Date.now()) / 1000);
  el.textContent = String(Math.ceil(left));
  const bar = document.getElementById('timerBar');
  if (bar) bar.style.width = Math.max(0, Math.min(100, (left / 60) * 100)) + '%';
}

async function copyLink(){
  const link = location.origin + location.pathname + '?room=' + encodeURIComponent(session.code);
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована'); } catch { window.prompt('Скопируй ссылку:', link); }
}

document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  if (a === 'copy') return copyLink();
  if (a === 'drawClear') return doAction('draw', {op:'clear'});
  if (a === 'drawUndo') return doAction('draw', {op:'undo'});
  if (a === 'kick') { if (confirm('Убрать игрока из лобби?')) doAction('kick', {playerId:t.dataset.id}); return; }
  if (a === 'start' || a === 'roll' || a === 'ok' || a === 'fail' || a === 'skip' || a === 'again' || a === 'lobby') return doAction(a);
});

setInterval(updateTimer, 250);

async function boot(){
  try { WORDS = await (await fetch('words.json')).json(); } catch(e) { console.error(e); toast('Не загрузились слова'); }
  try { session = JSON.parse(localStorage.getItem('stol-session') || 'null'); } catch { session = null; }
  const rp = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  if (session && session.id && session.code && (!rp || rp === session.code) && !session.host) { connectGuest(session.code); return; }
  if (session && session.host) { localStorage.removeItem('stol-session'); session = null; toast('Хозяин перезагрузил вкладку — комната закрыта. Создай новую.'); }
  if (rp && session && session.code !== rp) { session = null; localStorage.removeItem('stol-session'); }
  renderHome(rp);
}
boot();
