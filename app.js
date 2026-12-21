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


const MQTT_URLS = ['wss://broker.emqx.io:8084/mqtt','wss://broker.hivemq.com:8884/mqtt','wss://test.mosquitto.org:8081/mqtt','wss://broker.connectmq.com:8084/mqtt'];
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
function hostStateFor(viewerId){ const r=hostRoom; return {code:r.code, hostId:r.hostId, game:r.game, gameVotes:r.gameVotes||{}, teamOf:r.teamOf||{}, teamScore:r.teamScore||[0,0], teamPos:r.teamPos||[0,0], winnerTeam:r.winnerTeam??null, mini:r.mini||null, phase:r.phase, turn:r.turn, die:r.die, winnerId:r.winnerId, players:r.players.map(p=>({id:p.id,name:p.name,pos:p.pos,score:p.score,connected:!r.away||!r.away[p.id]})), pending:r.pending?{byId:r.pending.byId,color:r.pending.color,deadline:r.pending.deadline,team:r.pending.team,word:r.pending.byId===viewerId?r.pending.word:null}:null, lastResult:r.lastResult, draw:r.draw, board:r.board, finish:25, turnMs:90000, dany:r.dany?danyPublic(viewerId):null}; }
const GAME_IDS=['colors','dany','quiz','anagram','memory'];
const QUIZ_BANK=[{"q":"Столица Австралии?","a":["Сидней","Канберра","Мельбурн","Перт"],"ok":"Канберра"},{"q":"Сколько планет в Солнечной системе?","a":["7","8","9","10"],"ok":"8"},{"q":"Кто написал роман «Война и мир»?","a":["Фёдор Достоевский","Лев Толстой","Александр Пушкин","Антон Чехов"],"ok":"Лев Толстой"},{"q":"Какой орган перекачивает кровь?","a":["Печень","Мозг","Сердце","Лёгкие"],"ok":"Сердце"},{"q":"Какой океан самый большой?","a":["Атлантический","Индийский","Северный Ледовитый","Тихий"],"ok":"Тихий"},{"q":"Где находится Эйфелева башня?","a":["Лондон","Париж","Рим","Берлин"],"ok":"Париж"},{"q":"Кто первым совершил полёт в космос?","a":["Нил Армстронг","Юрий Гагарин","Валентина Терешкова","Герман Титов"],"ok":"Юрий Гагарин"},{"q":"Какой газ необходим человеку для дыхания?","a":["Азот","Углекислый газ","Кислород","Гелий"],"ok":"Кислород"},{"q":"Сколько цветов в радуге?","a":["5","6","7","9"],"ok":"7"},{"q":"Какое животное самое высокое?","a":["Слон","Жираф","Кит","Верблюд"],"ok":"Жираф"},{"q":"Столица Японии?","a":["Киото","Осака","Токио","Сеул"],"ok":"Токио"},{"q":"Кто написал картину «Чёрный квадрат»?","a":["Василий Кандинский","Казимир Малевич","Илья Репин","Марк Шагал"],"ok":"Казимир Малевич"},{"q":"Какой континент самый холодный?","a":["Африка","Евразия","Антарктида","Австралия"],"ok":"Антарктида"},{"q":"Сколько минут в двух часах?","a":["90","100","120","140"],"ok":"120"},{"q":"Какой цвет получится при смешении синего и жёлтого?","a":["Зелёный","Фиолетовый","Оранжевый","Коричневый"],"ok":"Зелёный"},{"q":"Кто написал «Муху-Цокотуху»?","a":["Агния Барто","Корней Чуковский","Самуил Маршак","Сергей Михалков"],"ok":"Корней Чуковский"},{"q":"На каком инструменте играл Паганини?","a":["Скрипка","Фортепиано","Флейта","Виолончель"],"ok":"Скрипка"},{"q":"Какая планета ближе всех к Солнцу?","a":["Венера","Земля","Меркурий","Марс"],"ok":"Меркурий"},{"q":"Какая птица самая маленькая в мире?","a":["Колибри","Воробей","Стрекоза","Зимородок"],"ok":"Колибри"},{"q":"Какой месяц самый короткий?","a":["Январь","Февраль","Март","Апрель"],"ok":"Февраль"},{"q":"Столица Канады?","a":["Торонто","Ванкувер","Монреаль","Оттава"],"ok":"Оттава"},{"q":"Какой металл жидкий при комнатной температуре?","a":["Свинец","Ртуть","Олово","Цинк"],"ok":"Ртуть"},{"q":"Кто написал трагедию «Ромео и Джульетта»?","a":["Шекспир","Гёте","Данте","Мольер"],"ok":"Шекспир"},{"q":"Сколько ног у паука?","a":["6","8","10","12"],"ok":"8"},{"q":"В какой стране находятся руины Мачу-Пикчу?","a":["Мексика","Перу","Чили","Бразилия"],"ok":"Перу"},{"q":"Самый большой материк?","a":["Африка","Северная Америка","Евразия","Азия"],"ok":"Евразия"},{"q":"Что измеряет барометр?","a":["Температуру","Атмосферное давление","Влажность","Скорость ветра"],"ok":"Атмосферное давление"},{"q":"Какой газ составляет около 78% атмосферы Земли?","a":["Кислород","Азот","Углекислый газ","Аргон"],"ok":"Азот"},{"q":"Кто написал «Приключения Буратино»?","a":["Лев Толстой","Алексей Толстой","Корней Чуковский","Николай Носов"],"ok":"Алексей Толстой"},{"q":"Сколько дней в високосном году?","a":["365","366","364","367"],"ok":"366"},{"q":"Столица Италии?","a":["Милан","Венеция","Рим","Неаполь"],"ok":"Рим"},{"q":"Какой год был первым годом XXI века?","a":["2000","2001","1999","2002"],"ok":"2001"}];
const ANA_WORDS=["молоко","ракета","космос","музыка","картина","карусель","апельсин","клавиша","батарейка","деревня","подушка","чемодан","пирожок","футболист","волшебник","пуговица","лестница","ромашка","снегирь","мороженое","телевизор","самокат","парусник","карандаш","виноград","самолёт","путешествие","фейерверк","холодильник","фотоаппарат","библиотека","сочинение","велосипед","радуга","акула","пианино","капитан"];
const MEMORY_CARDS=[
{id:'d01',img:'cards2/d01.png',title:'Глаз и ключ'},{id:'d02',img:'cards2/d02.png',title:'Луна и дверь'},{id:'d03',img:'cards2/d03.png',title:'Рыба и корона'},{id:'d04',img:'cards2/d04.png',title:'Ладонь и звезда'},{id:'d05',img:'cards2/d05.png',title:'Часы и цветок'},{id:'d06',img:'cards2/d06.png',title:'Ножницы и лампочка'},{id:'d07',img:'cards2/d07.png',title:'Ухо и пламя'},{id:'d08',img:'cards2/d08.png',title:'Кораблик и будильник'},{id:'d09',img:'cards2/d09.png',title:'Шар и черепаха'},{id:'d10',img:'cards2/d10.png',title:'Зонт и волны'},{id:'d11',img:'cards2/d11.png',title:'Лестница в облаках'},{id:'d12',img:'cards2/d12.png',title:'Сердце и замок'},{id:'d13',img:'cards2/d13.png',title:'Улитка и ракета'},{id:'d14',img:'cards2/d14.png',title:'Птица и карта'},{id:'d15',img:'cards2/d15.png',title:'Кот и рыба'},{id:'d16',img:'cards2/d16.png',title:'Снег и солнце'},{id:'d17',img:'cards2/d17.png',title:'Якорь и перо'},{id:'d18',img:'cards2/d18.png',title:'Наушники и звонок'},{id:'d19',img:'cards2/d19.png',title:'Кость и цветок'},{id:'d20',img:'cards2/d20.png',title:'Перо и корона'},{id:'d21',img:'cards2/d21.png',title:'Звонок и дверь'},{id:'d22',img:'cards2/d22.png',title:'Карандаш и облако'},{id:'d23',img:'cards2/d23.png',title:'Яблоко и жук'},{id:'d24',img:'cards2/d24.png',title:'Вишня и ракета'},{id:'d25',img:'cards2/d25.png',title:'Сосна и луна'},{id:'d26',img:'cards2/d26.png',title:'Палатка и звезда'},{id:'d27',img:'cards2/d27.png',title:'Поезд и ключ'},{id:'d28',img:'cards2/d28.png',title:'Лестница и время'},{id:'d29',img:'cards2/d29.png',title:'Камера и глаз'},{id:'d30',img:'cards2/d30.png',title:'Книга и птица'},{id:'d31',img:'cards2/d31.png',title:'Телефон и призрак'},{id:'d32',img:'cards2/d32.png',title:'Компас и сердце'},{id:'d33',img:'cards2/d33.png',title:'Замок и кролик'},{id:'d34',img:'cards2/d34.png',title:'Карта и компас'},{id:'d35',img:'cards2/d35.png',title:'Солнце и зонт'},{id:'d36',img:'cards2/d36.png',title:'Дождь и росток'},{id:'d37',img:'cards2/d37.png',title:'Череп и цветок'},{id:'d38',img:'cards2/d38.png',title:'Очки и луна'},{id:'d39',img:'cards2/d39.png',title:'Торт и ключ'},{id:'d40',img:'cards2/d40.png',title:'Мороженое и солнце'},{id:'d41',img:'cards2/d41.png',title:'Кофе и часы'},{id:'d42',img:'cards2/d42.png',title:'Попкорн и глаз'},{id:'d43',img:'cards2/d43.png',title:'Подарок и кот'},{id:'d44',img:'cards2/d44.png',title:'Музыка и рыба'},{id:'d45',img:'cards2/d45.png',title:'Микрофон и корона'},{id:'d46',img:'cards2/d46.png',title:'Фонарик и белка'},{id:'d47',img:'cards2/d47.png',title:'Компас и перо'},{id:'d48',img:'cards2/d48.png',title:'Ключ и дверь'},{id:'d49',img:'cards2/d49.png',title:'Корона и якорь'},{id:'d50',img:'cards2/d50.png',title:'Рыба и воздушный шар'},{id:'d51',img:'cards2/d51.png',title:'Черепаха и ракета'},{id:'d52',img:'cards2/d52.png',title:'Призрак и колокольчик'},{id:'d53',img:'cards2/d53.png',title:'Росток и ножницы'},{id:'d54',img:'cards2/d54.png',title:'След и корона'},{id:'d55',img:'cards2/d55.png',title:'Кость и луна'},{id:'d56',img:'cards2/d56.png',title:'Торт и звезда'},{id:'d57',img:'cards2/d57.png',title:'Лестница и звезда'},{id:'d58',img:'cards2/d58.png',title:'Лист и часы'},{id:'d59',img:'cards2/d59.png',title:'Вишня и ключ'},{id:'d60',img:'cards2/d60.png',title:'Кролик и луна'},{id:'d61',img:'cards2/d61.png',title:'Дом и ракета'},{id:'d62',img:'cards2/d62.png',title:'Музыка и луна'},{id:'d63',img:'cards2/d63.png',title:'Колокольчик и кролик'},{id:'d64',img:'cards2/d64.png',title:'Часы и цветок'},{id:'d65',img:'cards2/d65.png',title:'Карта и ключ'},{id:'d66',img:'cards2/d66.png',title:'Солнце и рыба'},{id:'d67',img:'cards2/d67.png',title:'Корона и птица'},{id:'d68',img:'cards2/d68.png',title:'Корабль и луна'},{id:'d69',img:'cards2/d69.png',title:'Камера и призрак'},{id:'d70',img:'cards2/d70.png',title:'Перо и облако'},{id:'d71',img:'cards2/d71.png',title:'Сердце и ключ'},{id:'d72',img:'cards2/d72.png',title:'Очки и ключ'},{id:'d73',img:'cards2/d73.png',title:'Следы и луна'},{id:'d74',img:'cards2/d74.png',title:'Подарок и рыба'},{id:'d75',img:'cards2/d75.png',title:'Лист и ракета'},{id:'d76',img:'cards2/d76.png',title:'Колокольчик и сердце'},{id:'d77',img:'cards2/d77.png',title:'Яблоко и ключ'},{id:'d78',img:'cards2/d78.png',title:'Черепаха и облако'},{id:'d79',img:'cards2/d79.png',title:'Корона и цветок'},{id:'d80',img:'cards2/d80.png',title:'Глаз и призрак'}];
function memCard(id){ return MEMORY_CARDS.find(c=>c.id===id)||{id,img:''}; }
function danyPublic(viewerId){ const r=hostRoom; const d=r.dany; if(!d) return null; const n=r.players.length; const active=r.players[d.activeIdx], judge=r.players[(d.activeIdx+1)%n]; const reveal=(r.phase==='dany_reveal'||r.phase==='dany_end'); return {activeId:active.id,judgeId:judge.id,success:d.success,fail:d.fail,round:d.round,ideaWords:d.ideaWords,chosen:d.chosen,layout:d.layout||[],hand:viewerId===active.id?d.hand:null,secretIdx:(viewerId===active.id||reveal)?d.secretIdx:null,youAreDany:viewerId===d.danyId,danyId:(r.phase==='dany_end'?d.danyId:null),guessIdx:d.guessIdx,votes:d.votes,myVote:d.votes[viewerId]||null,finalResult:d.finalResult||null}; }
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
function danyDeal(r){ const d=r.dany; d.ideaWords=[...DANY_IDEAS[Math.floor(Math.random()*DANY_IDEAS.length)]]; d.secretIdx=Math.floor(Math.random()*5); d.hand=shuffleArr(MEMORY_CARDS.map(c=>c.id)).slice(0,7); d.chosen=[]; d.layout=[]; d.guessIdx=null; d.votes={}; r.phase='dany_build'; }
function danyStart(r){ const d={danyId:r.players[Math.floor(Math.random()*r.players.length)].id,activeIdx:Math.floor(Math.random()*r.players.length),success:0,fail:0,round:1,finalResult:null}; r.dany=d; r.die=null; r.pending=null; r.draw=[]; r.winnerId=null; r.lastResult=null; hostClearTimer(); danyDeal(r); return ''; }
function danyTally(r){ const d=r.dany; const tally={}; for(const v of Object.values(d.votes)) tally[v]=(tally[v]||0)+1; let best=null,max=0,tie=false; for(const [id,c] of Object.entries(tally)){ if(c>max){best=id;max=c;tie=false;} else if(c===max) tie=true; } const danyWon = tie ? true : best===d.danyId; d.finalResult={type:'final',danyId:d.danyId,votedOut:best,tie,danyWon}; r.phase='dany_end'; }
function hostClearTimer(){ if(hostTimer){ clearTimeout(hostTimer); hostTimer=null; } }
function hostPickWord(color){ const r=hostRoom; const list=(WORDS && WORDS[color]) || ['СЛОВО']; let bag=r.wordBags[color]; if(!bag||!bag.length){ bag=shuffleArr(list.map((_,i)=>i)); r.wordBags[color]=bag; } return list[bag.pop()]; }
function hostFinish(ok){ const r=hostRoom; const pend=r.pending; if(!pend) return; const who=r.players.find(p=>p.id===pend.byId); r.lastResult={ok,word:pend.word,color:pend.color,byId:pend.byId,byName:who?who.name:''}; if(ok&&who){ who.score++; if(who.pos<r.finish) who.pos++; if(who.pos>=r.finish){ r.winnerId=who.id; r.phase='ended'; r.pending=null; r.die=null; r.draw=[]; hostClearTimer(); return; } } r.phase='roll'; r.turn=(r.turn+1)%r.players.length; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); }
function teamName(i){ return i===0 ? 'Команда A' : 'Команда B'; }
function hostInitTeams(r){ r.teamOf={}; r.players.forEach((p,i)=>r.teamOf[p.id]=i%2); r.teamScore=[0,0]; r.teamPos=[0,0]; r.winnerTeam=null; }
function hostNextTeamPlayer(r){
  const oldId=r.players[r.turn]?.id; const oldT=r.teamOf[oldId] ?? 0; const other=1-oldT;
  let members=r.players.filter(p=>r.teamOf[p.id]===other); if(!members.length) members=r.players;
  const pool=members.length>1 ? members.filter(p=>p.id!==oldId) : members;
  r.turn=r.players.indexOf(pool[Math.floor(Math.random()*pool.length)]);
}
function hostColorTurnEnd(r, ok, winTeam){
  const p=r.pending; if(!p) return;
  const who=r.players.find(x=>x.id===p.byId);
  r.lastResult={ok:!!ok, draw:!ok, word:p.word, color:p.color, byId:p.byId, byName:who?who.name:'', team:winTeam, steal:r.phase==='steal'};
  if(ok && winTeam!==null && winTeam!==undefined) r.teamScore[winTeam]=(r.teamScore[winTeam]||0)+1;
  r.phase='roll'; hostNextTeamPlayer(r); r.die=null; r.pending=null; r.draw=[]; hostClearTimer();
}
function hostBeginSteal(){ const r=hostRoom; if(!r||r.phase!=='explain'||!r.pending) return; r.phase='steal'; r.pending.deadline=Date.now()+60000; hostArmTimer(); }
function hostColorTimeout(){ const r=hostRoom; if(!r||!r.pending) return; if(r.phase==='explain') hostBeginSteal(); else if(r.phase==='steal') hostColorTurnEnd(r,false,null); hostBroadcast(); }
function hostArmTimer(){ hostClearTimer(); if(!hostRoom||!hostRoom.pending) return; const ms=Math.max(0,hostRoom.pending.deadline-Date.now()); hostTimer=setTimeout(()=>{ if(hostRoom && hostRoom.pending) hostColorTimeout(); }, ms); }
function lobbyGameResult(r){ const v=r.gameVotes||{}; const cnt={}; for(const id of GAME_IDS) cnt[id]=0; for(const p of r.players){ const x=v[p.id]; if(x&&cnt[x]!==undefined) cnt[x]++; } let best=null,max=0,tie=false; for(const id of GAME_IDS){ if(cnt[id]>max){max=cnt[id];best=id;tie=false;} else if(cnt[id]===max&&cnt[id]>0) tie=true; } if(!best) return r.game||'colors'; if(tie) return v[r.hostId]||best; return best; }
function normAna(w){ return String(w||'').toLowerCase().replace(/ё/g,'е').replace(/[^a-zа-я]/g,''); }
function shuffleLetters(word){ const ar=[...word]; if(ar.length<2) return word; for(let k=0;k<30;k++){ shuffleArr(ar); if(ar.join('')!==word) break; } return ar.join(''); }
function quizStart(r){
  const list=shuffleArr(QUIZ_BANK.map(q=>{ const ord=shuffleArr(q.a.map((_,i)=>i)); const ci=q.a.indexOf(q.ok); return {q:q.q,a:ord.map(i=>q.a[i]),c:ord.indexOf(ci)}; })).slice(0,10);
  r.mini={list,i:0,scores:{},answered:null,tried:[],answerIdx:null}; r.phase='quiz_q'; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); return '';
}
function quizNext(r){ const m=r.mini; if(!m) return; if(m.i+1>=m.list.length){ r.phase='quiz_end'; } else { m.i++; m.answered=null; m.tried=[]; m.answerIdx=null; r.phase='quiz_q'; } }
function anaDeal(r){ const m=r.mini; m.letters=shuffleLetters(m.list[m.i]); m.solvedBy=null; }
function anaStart(r){ r.mini={list:shuffleArr(ANA_WORDS.slice()).slice(0,10),i:0,scores:{},letters:'',solvedBy:null}; anaDeal(r); r.phase='ana_play'; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); return ''; }
function anaNext(r){ const m=r.mini; if(!m) return; if(r.phase==='ana_play'){ r.phase='ana_reveal'; return; } if(r.phase==='ana_reveal'){ if(m.i+1>=m.list.length){ r.phase='ana_end'; } else { m.i++; anaDeal(r); r.phase='ana_play'; } } }
function memStart(r){
  const pick=shuffleArr(MEMORY_CARDS.map(c=>c.id)).slice(0,8); const cards=shuffleArr(pick.concat(pick));
  r.mini={cards,matched:Array(16).fill(false),open:[],scores:{},turn:0,lock:false}; r.phase='mem_play'; r.die=null; r.pending=null; r.draw=[]; hostClearTimer(); return '';
}
function hostAct(msg){
  const r=hostRoom; if(!r) return 'Нет комнаты';
  const pid=String(msg.playerId||''); const player=r.players.find(p=>p.id===pid); if(!player) return 'Вы не в этой комнате';
  const cur=r.players[r.turn];
  switch(msg.type){
    case 'voteGame': if(r.phase!=='lobby') return 'Игра уже идёт'; if(!GAME_IDS.includes(msg.game)) return 'Нет такой игры'; r.gameVotes=r.gameVotes||{}; r.gameVotes[pid]=msg.game; r.game=lobbyGameResult(r); return '';
    case 'setGame': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase!=='lobby') return 'Игра уже идёт'; if(msg.game==='colors'||msg.game==='dany') r.game=msg.game; return '';
    case 'danyShow': { const d=r.dany; if(!d||r.phase!=='dany_build') return 'Сейчас нельзя'; if(pid!==r.players[d.activeIdx].id) return 'Карты выбирает только активный игрок'; if(!Array.isArray(msg.cards)) return 'Нет карт'; const cards=[...new Set(msg.cards.filter(x=>d.hand.includes(x)))]; if(!cards.length) return 'Выбери хотя бы одну карту'; if(Array.isArray(msg.layout)) d.layout=msg.layout.filter(x=>cards.includes(x.id)).map(x=>({id:x.id,x:Math.max(0,Math.min(100,Number(x.x)||50)),y:Math.max(0,Math.min(100,Number(x.y)||50)),rot:((Number(x.rot)||0)%360+360)%360,flip:!!x.flip})); else d.layout=cards.map((id,i)=>({id,x:24+i*12,y:50,rot:0,flip:false})); if(!d.layout.length) d.layout=cards.map((id,i)=>({id,x:24+i*12,y:50,rot:0,flip:false})); d.chosen=d.layout.map(x=>x.id); r.phase='dany_guess'; return ''; }
    case 'danyGuess': { const d=r.dany; if(!d||r.phase!=='dany_guess') return 'Сейчас нельзя'; if(pid!==r.players[(d.activeIdx+1)%r.players.length].id) return 'Ответ называет только решающий'; const idx=Number(msg.idx); if(!Number.isInteger(idx)||idx<0||idx>4) return 'Некорректный ответ'; d.guessIdx=idx; if(idx===d.secretIdx) d.success++; else d.fail++; if(d.success>=6){ r.phase='dany_end'; d.finalResult={type:'success',danyId:d.danyId}; } else if(d.fail>=3){ r.phase='dany_final'; d.votes={}; } else r.phase='dany_reveal'; return ''; }
    case 'danyNext': { const d=r.dany; if(!d||r.phase!=='dany_reveal') return 'Сейчас нельзя'; if(pid!==r.hostId) return 'Только хозяин комнаты'; d.activeIdx=(d.activeIdx+1)%r.players.length; d.round++; danyDeal(r); return ''; }
    case 'danyVote': { const d=r.dany; if(!d||r.phase!=='dany_final') return 'Сейчас нельзя'; if(!r.players.some(p=>p.id===msg.target)) return 'Нет такого игрока'; d.votes[pid]=msg.target; if(Object.keys(d.votes).length>=r.players.length) danyTally(r); return ''; }
    case 'start': if(pid!==r.hostId) return 'Начать может только хозяин комнаты'; if(r.players.length<2) return 'Нужно хотя бы 2 игрока'; r.game=lobbyGameResult(r); if(r.game==='dany') return danyStart(r); if(r.game==='quiz') return quizStart(r); if(r.game==='anagram') return anaStart(r); if(r.game==='memory') return memStart(r); for(const p of r.players){p.pos=0;p.score=0;} hostInitTeams(r); r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'roll': { if(r.phase!=='roll') return 'Сейчас нельзя бросать кубик'; const myTeam=r.teamOf[pid], curTeam=r.teamOf[cur.id]; if(myTeam===undefined) return 'Ты не в команде'; if(myTeam!==curTeam) return 'Сейчас ходит другая команда'; const die=1+Math.floor(Math.random()*6); r.die=die; const pos=Math.min(r.finish, (r.teamPos[curTeam]||0)+die); r.teamPos[curTeam]=pos; if(pos>=r.finish){ r.winnerTeam=curTeam; r.phase='ended'; r.pending=null; r.draw=[]; hostClearTimer(); return ''; } const color=r.board[pos-1]; r.pending={byId:cur.id,color,word:hostPickWord(color),deadline:Date.now()+60000,team:curTeam}; r.phase='explain'; r.draw=[]; hostArmTimer(); return ''; }
    case 'ok': { if((r.phase!=='explain'&&r.phase!=='steal')||!r.pending) return 'Сейчас нечего угадывать'; const t=r.teamOf[pid]; const allowed=r.phase==='explain' ? t===r.pending.team : t!==r.pending.team; if(!allowed) return r.phase==='explain'?'Сейчас угадывает своя команда':'Сейчас перехватывает другая команда'; hostColorTurnEnd(r,true,t); return ''; }
    case 'fail': { if((r.phase!=='explain'&&r.phase!=='steal')||!r.pending) return 'Сейчас нечего угадывать'; const t=r.teamOf[pid]; const allowed=r.phase==='explain' ? t===r.pending.team : t!==r.pending.team; if(!allowed && pid!==r.hostId) return 'Сейчас это может сделать только отвечающая команда или хозяин'; if(r.phase==='explain') hostBeginSteal(); else hostColorTurnEnd(r,false,null); return ''; }
    case 'skip': if(pid!==r.hostId) return 'Пропустить может только хозяин'; if(r.phase==='explain'||r.phase==='steal'){ if(r.phase==='explain') hostBeginSteal(); else hostColorTurnEnd(r,false,null); return ''; } if(r.phase==='roll'){ hostNextTeamPlayer(r); r.die=null; return ''; } return 'Сейчас нечего пропускать';
    case 'again': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.game==='dany'){ if(r.phase!=='dany_end') return 'Игра ещё идёт'; return danyStart(r); } if(r.game==='quiz' && r.phase==='quiz_end') return quizStart(r); if(r.game==='anagram' && r.phase==='ana_end') return anaStart(r); if(r.game==='memory' && r.phase==='mem_end') return memStart(r); if(r.phase!=='ended') return 'Игра ещё идёт'; for(const p of r.players){p.pos=0;p.score=0;} hostInitTeams(r); r.phase='roll'; r.turn=Math.floor(Math.random()*r.players.length); r.die=null; r.pending=null; r.winnerId=null; r.lastResult=null; r.draw=[]; r.wordBags={}; return '';
    case 'lobby': if(pid!==r.hostId) return 'Только хозяин комнаты'; if(r.phase==='lobby') return ''; r.phase='lobby'; r.dany=null; r.mini=null; r.gameVotes={}; r.turn=0; r.die=null; r.pending=null; r.winnerId=null; r.winnerTeam=null; r.lastResult=null; r.draw=[]; hostClearTimer(); for(const p of r.players){p.pos=0;p.score=0;} return '';
    case 'quizAnswer': { const m=r.mini; if(!m||r.phase!=='quiz_q'||m.answered) return ''; if(m.tried.includes(pid)) return ''; const idx=Number(msg.idx); const q=m.list[m.i]; if(!Number.isInteger(idx)||idx<0||idx>=4) return ''; if(idx===q.c){ m.scores[pid]=(m.scores[pid]||0)+1; m.answered=pid; m.answerIdx=idx; r.phase='quiz_reveal'; } else m.tried.push(pid); return ''; }
    case 'quizNext': { if(pid!==r.hostId) return 'Только хозяин комнаты'; if(!r.mini||(r.phase!=='quiz_q'&&r.phase!=='quiz_reveal')) return 'Сейчас нельзя'; quizNext(r); return ''; }
    case 'anaGuess': { const m=r.mini; if(!m||r.phase!=='ana_play') return ''; const ok=normAna(m.list[m.i]); if(normAna(msg.text)===ok){ m.scores[pid]=(m.scores[pid]||0)+1; m.solvedBy=pid; r.phase='ana_reveal'; } return ''; }
    case 'anaNext': { if(pid!==r.hostId) return 'Только хозяин комнаты'; if(!r.mini||(r.phase!=='ana_play'&&r.phase!=='ana_reveal')) return 'Сейчас нельзя'; anaNext(r); return ''; }
    case 'memFlip': { const m=r.mini; if(!m||r.phase!=='mem_play'||m.lock) return ''; if(pid!==r.players[m.turn].id) return 'Сейчас ходит другой игрок'; const idx=Number(msg.idx); if(!Number.isInteger(idx)||idx<0||idx>=16||m.matched[idx]||m.open.includes(idx)) return ''; m.open.push(idx); if(m.open.length===2){ const a0=m.open[0], b0=m.open[1]; const turnId=r.players[m.turn].id; if(m.cards[a0]===m.cards[b0]){ m.matched[a0]=true; m.matched[b0]=true; m.open=[]; m.scores[turnId]=(m.scores[turnId]||0)+1; if(m.matched.every(Boolean)) r.phase='mem_end'; } else { m.lock=true; setTimeout(()=>{ if(hostRoom && hostRoom.mini===m){ m.open=[]; m.lock=false; m.turn=(m.turn+1)%r.players.length; hostBroadcast(); } },1500); } } return ''; }
    case 'draw': if((r.phase!=='explain'&&r.phase!=='steal')||!r.pending||r.pending.color!=='blue') return ''; if(r.pending.byId!==pid) return ''; const x=Number(msg.x), y=Number(msg.y); if(msg.op==='start') r.draw.push([[x,y]]); else if(msg.op==='pts'&&Array.isArray(msg.pts)){ if(!r.draw.length) r.draw.push([]); for(const p of msg.pts) r.draw[r.draw.length-1].push(p); } else if(msg.op==='clear') r.draw=[]; else if(msg.op==='undo') r.draw.pop(); return '';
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
  setTimeout(()=>{ if(!hostInit) toast(mqttClient&&mqttClient.connected ? 'Связь есть, ждём ответа сервера комнаты…' : 'Не удалось связаться с серверами комнат. Проверь интернет и обнови страницу.'); }, 5000);
  mqttClient.on('connect',()=>{ mqttClient.subscribe(topics.act,{qos:1}); if(!hostInit){ hostInit=true; toast(resumedHost ? 'Комната восстановлена — можно продолжать' : 'Комната создана — ссылку можно копировать'); } hostBroadcast(); });
  mqttClient.on('message',(t,payload)=>{ if(leaving||!hostRoom||!session) return; if(t!==topics.act) return; let msg=null; try{msg=JSON.parse(payload.toString())}catch{return} if(!msg||typeof msg!=='object') return;
    if(msg.type==='join'){ const id=String(msg.playerId||''); const nm=String(msg.name||'Игрок').trim().slice(0,20)||'Игрок'; if(!id) return; const ex=hostRoom.players.find(x=>x.id===id); if(ex){ ex.name=nm; } else if(hostRoom.phase==='lobby' && hostRoom.players.length<4){ hostRoom.players.push({id,name:nm,pos:0,score:0}); } else { hostPublishDeny(id, hostRoom.phase!=='lobby' ? 'Игра уже идёт — попроси новую комнату' : 'В комнате уже 4 игрока'); return; } hostBroadcast(); return; }
    const err=hostAct(msg); if(err) console.warn('act',err);
    if(msg.type==='draw'){ const allowed=hostRoom && hostRoom.phase==='explain' && hostRoom.pending && hostRoom.pending.color==='blue' && hostRoom.pending.byId===msg.playerId; if(allowed){ hostPublishDraw(msg); ingestState(hostStateFor(session.id)); } }
    else hostBroadcast(); });
  mqttClient.on('error',e=>console.warn('MQTT',e.message));
  if(resumedHost && hostRoom.pending && (hostRoom.phase==='explain' || hostRoom.phase==='steal')){ if(hostRoom.pending.deadline<=Date.now()) hostColorTimeout(); else hostArmTimer(); }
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
        <div class="field"><label for="jcode">Код комнаты</label><input id="jcode" class="codeField" maxlength="4" placeholder="ABCD" value="${esc(prefillCode||'')}" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Код комнаты"></div>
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
  return JSON.stringify([s.phase, s.turn, s.die, s.winnerId, s.lastResult, s.game, s.gameVotes, s.mini, s.teamOf, s.teamScore, s.teamPos, s.winnerTeam, s.dany, s.players.map(p=>[p.id,p.name,p.pos,p.score,p.connected]), s.pending && [s.pending.byId, s.pending.color, s.pending.deadline, s.pending.word]]);
}
function ingestState(s){ removeJoinStatus();

  state = s; const sig = stateSig(s);
  if (sig !== lastSig) { lastSig = sig; render(); }
  drawCanvasFromState(); updateTimer();
}

function render(){ if (!state) return; if (state.phase === 'lobby') renderLobby(); else if (state.game === 'dany') renderDany(); else if (state.game === 'quiz') renderQuiz(); else if (state.game === 'anagram') renderAnagram(); else if (state.game === 'memory') renderMemory(); else renderGame(); }

function lobbyGameHtml(){
  const g = state.game || 'colors';
  const votes = state.gameVotes || {};
  const total = state.players.length;
  const cast = state.players.filter(p=>votes[p.id]).length;
  const myVote = votes[session.id] || null;
  const GAMES = {
    colors: {icon:'🎨', kicker:'ВЕЧЕРИНКА', title:'Цветная', desc:'Кубик ведёт фишку по спирали. Цвет клетки подсказывает, как объяснять слово.', tags:'<span class="gcTag blue">рисунок</span><span class="gcTag yellow">одно слово</span><span class="gcTag green">слова</span><span class="gcTag red">шарада</span><span class="gcTag crimson">звуки</span>'},
    dany: {icon:'🕵️', kicker:'ДЕТЕКТИВ', title:'Дэни', desc:'Один из вас — Дэни. Остальные собирают подсказку из картин-воспоминаний и ищут предателя.', tags:'<span class="gcTag danyTag">роли</span><span class="gcTag danyTag">картины</span><span class="gcTag danyTag">голосование</span>'}
 ,
    quiz: {icon:'❓', kicker:'ЭРУДИЦИЯ', title:'Викторина', desc:'Вопрос и четыре варианта. Кто первым нажмёт правильный ответ — забирает очко.', tags:'<span class="gcTag yellow">вопросы</span><span class="gcTag blue">быстрее всех</span>'},
    anagram: {icon:'🔤', kicker:'СЛОВА', title:'Буквы', desc:'Перемешанные буквы. Кто быстрее соберёт слово и впишет его — получает очко.', tags:'<span class="gcTag green">анаграмма</span><span class="gcTag yellow">ввод слова</span>'},
    memory: {icon:'🧠', kicker:'ПАМЯТЬ', title:'Мемори', desc:'16 карт, 8 пар. Открывай по две, запоминай картинки и находи пары.', tags:'<span class="gcTag crimson">память</span><span class="gcTag danyTag">картины</span>'}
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
  const actTeam=cur && state.teamOf ? state.teamOf[cur.id] : -1;
  const tp=state.teamPos||[0,0];
  return state.board.map((col, i) => {
    const n = i + 1; const at=[0,1].filter(t=>tp[t]===n);
    const pawns = at.map(t=>`<span class="pawn teamPawn teamPawn${t}" title="${teamName(t)}">${t===0?'A':'B'}</span>`).join('');
    const tag = i===0 ? '<span class="cellTag">СТАРТ</span>' : (i===state.board.length-1 ? '<span class="cellTag">ФИНИШ</span>' : '');
    const [rr,cc]=pos[i]; const isCur = at.includes(actTeam);
    return `<div class="cell ${col}${at.length?' hasPawn':''}${isCur?' currentCell':''}" style="grid-row:${rr+1};grid-column:${cc+1}"><span class="cellNum">${n}</span>${tag}<div class="cellPawns">${pawns}</div></div>`;
  }).join('');
}

function playersHtml(){
  const cur = state.phase === 'ended' ? null : state.players[state.turn];
  const activeTeam = cur && state.teamOf ? state.teamOf[cur.id] : 0;
  return [0,1].map(t=>{
    const members = state.players.filter(p=>(state.teamOf?.[p.id] ?? (state.players.indexOf(p)%2))===t);
    const avs = members.map(p=>`<span class="teamAva" style="--pc:${PLAYER_COLORS[state.players.indexOf(p)%4]}" title="${esc(p.name)}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span>`).join('');
    const score=(state.teamScore&&state.teamScore[t])||0; const pos=(state.teamPos&&state.teamPos[t])||0;
    const pct=Math.max(0,Math.min(100,Math.round(pos/(state.finish||25)*100)));
    return `<div class="teamCard teamCard${t} ${t===activeTeam?'active':''}"><div class="teamHead"><span class="teamName">${teamName(t)}</span>${t===activeTeam?'<span class="teamTurnBadge">ходит</span>':''}</div><div class="teamBody"><div class="teamMembers">${avs||'<span class="muted small">пусто</span>'}</div><div class="teamScore"><b>${score}</b><span>очк.</span></div></div><div class="teamFoot"><span>клетка ${pos} / ${state.finish||25}</span><span class="teamBar"><i style="width:${pct}%"></i></span></div></div>`;
  }).join('');
}
function lastResultHtml(){
  if(!state.lastResult) return '';
  const r=state.lastResult;
  const tn=(r.team===0||r.team===1)?teamName(r.team):'';
  const detail=r.ok ? `Угадала ${tn} · слово «${esc(r.word)}» · объяснял(а) ${esc(r.byName)}` : `Никто не угадал · слово «${esc(r.word)}» — ничья в раунде`;
  return `<div class="lastResult ${r.ok?'ok':'miss'}"><span class="lrIcon">${r.ok?'✓':'='}</span><div class="lrBody"><b>${r.ok?'Раунд взят!':'Ничья в раунде'}</b><span>${detail}</span></div></div>`;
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
  const activeTeam = state.teamOf ? state.teamOf[cur.id] : 0;
  const myTeam = state.teamOf ? state.teamOf[session.id] : 0;
  if (state.phase === 'ended') {
    const wTeam = state.winnerTeam ?? 0; const isHost = state.hostId === session.id;
    const rows = [0,1].map(t=>{
      const mem = state.players.filter(p=>state.teamOf[p.id]===t).map(p=>esc(p.name)).join(', ');
      return `<div class="resultTeam ${t===wTeam?'win':''}"><div class="rtName">${teamName(t)}${t===wTeam?' <em>🏆</em>':''}</div><div class="rtMembers">${mem}</div><div class="rtScore"><b>${state.teamScore[t]||0}</b><small>очк.</small></div></div>`;
    }).join('');
    return `<div class="winnerBox">${confettiHtml(34)}<div class="trophy">🏆</div><div class="eyebrow">ПОБЕДА</div><h2>${teamName(wTeam)} <em>забирает партию!</em></h2><div class="teamResults">${rows}</div>${lastResultHtml()}<div class="endBtns">${isHost ? '<button class="btn primary" data-act="again">↻ Играть ещё</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин комнаты может начать ещё раз.</span>'}</div></div>`;
  }
  if (state.phase === 'roll') {
    if (myTeam === activeTeam) return `<div class="turnHero"><div class="eyebrow">ХОДИТ ${teamName(activeTeam).toUpperCase()}</div><h2>Бросайте кубик!</h2><p class="hint">Любой игрок вашей команды может нажать. Фишка команды пойдёт вперёд, клетка подскажет цвет и способ объяснения.</p><div class="diceShow">${dieFaceHtml(5)}</div><button class="btn primary big dice" data-act="roll">🎲 Бросить кубик</button>${lastResultHtml()}</div>`;
    return `<div class="turnHero waitHero"><div class="eyebrow">СЕЙЧАС ХОДИТ</div><div class="bigTeamTag teamTag${activeTeam}">${teamName(activeTeam)}</div><p class="hint">Кубик бросает <b>${esc(cur.name)}</b> из ${teamName(activeTeam)}. Ждём…</p><div class="thinkingDots"><i></i><i></i><i></i></div>${lastResultHtml()}${state.hostId===session.id ? '<button class="btn ghost small" data-act="skip">Пропустить ход</button>' : ''}</div>`;
  }
  if (state.phase === 'explain' || state.phase === 'steal') {
    const p = state.pending; if(!p) return '';
    const steal = state.phase === 'steal'; const ansTeam = steal ? 1 - p.team : p.team; const canAnswer = myTeam === ansTeam;
    const info = COLOR_INFO[p.color] || COLOR_INFO.blue; const mine = p.byId === session.id; const who = state.players.find(x=>x.id===p.byId);
    const parts = String(p.word || '').split('-').filter(Boolean);
    const partsHtml = (mine && p.color === 'red' && parts.length > 1) ? `<div class="partsHint">Части: ${parts.map(esc).join(' + ')} → <b>${esc(p.word.replace(/-/g,''))}</b></div>` : '';
    const wordBlock = mine ? `<div class="wordCard ${p.color}"><div class="wordLabel">ТВОЁ СЛОВО</div><div class="word">${esc(p.word || '…')}</div>${partsHtml}</div>` : `<div class="waitingBox"><div class="waitingIcon">${info.emoji}</div><div><b>${esc(who ? who.name : 'Игрок')} объясняет</b><span>Слушайте, спорьте, угадывайте.</span></div></div>`;
    const canvasBlock = p.color === 'blue' ? `<div class="drawWrap"><canvas id="drawCanvas" class="drawCanvas" width="1000" height="600"></canvas>${mine ? '<div class="drawTools"><button class="btn small" data-act="drawClear">Очистить</button><button class="btn small" data-act="drawUndo">Отменить штрих</button></div>' : ''}</div>` : '';
    const answerBlock = canAnswer ? `<div class="answerBtns"><button class="btn good" data-act="ok">✅ ${teamName(ansTeam)} угадала</button><button class="btn bad" data-act="fail">✕ Не угадали</button></div>` : `<div class="waitingBox"><div class="waitingIcon">⏳</div><div><b>${teamName(ansTeam)} думает…</b><span>${steal ? 'Это перехват — у вас есть 60 секунд.' : 'У команды есть 60 секунд.'} Слушайте и обсуждайте в Discord.</span></div></div>`;
    const banner = steal ? `<div class="stealBanner"><span class="stealIcon">↪</span><div><b>ПЕРЕХВАТ!</b><span>Первая команда не угадала за 60 секунд. Теперь 60 секунд есть у ${teamName(ansTeam)}.</span></div></div>` : `<div class="teamStake"><span class="eyebrow">ОБЪЯСНЯЕТ</span><b>${teamName(p.team)}</b><span class="stakeHint">60 секунд на слово · если не угадают — перехват у другой команды</span></div>`;
    const timer=`<div class="timerRing" id="timerRing" style="--left:100"><span id="timerNum">60</span><small>сек</small></div>`;
    const dieBadge = state.die ? `<div class="dieResult" title="Выпало на кубике"><div class="dieMini">${dieFaceHtml(state.die)}</div><div><b>${state.die}</b><span>выпало</span></div></div>` : '';
    return `<div class="explainHero explain-${p.color}${steal?' isSteal':''}">${banner}<div class="explainTop"><div class="colorBadge ${p.color}">${info.emoji}</div><div class="colorTitle"><div class="eyebrow">ЦВЕТ КЛЕТКИ</div><h2>${esc(info.name)}</h2><div class="colorAction">${esc(info.action)}</div></div>${dieBadge}${timer}</div><div class="timerBarWrap"><div id="timerBar" class="timerBar" style="width:100%"></div></div>${wordBlock}${canvasBlock}${answerBlock}<p class="microRule">${esc(info.hint)}</p></div>`;
  }
  return '';
}
let danySel = [], danySelRound = -1, danyLayout = [], danyFocus = null;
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
function danyBoardHtml(layout, editable){
  const cards = (layout||[]).map((it,i)=>{
    const c=memCard(it.id);
    return `<div class="placedCard${it.flip?' flipped':''}${editable&&danyFocus===it.id?' focused':''}" data-dcid="${esc(it.id)}" style="left:${it.x}%;top:${it.y}%;z-index:${i+1};--rot:${it.rot}deg"><div class="placedInner"><div class="placedFace front"><img src="${esc(c.img||'')}" alt="" draggable="false" loading="lazy"></div><div class="placedFace back"></div></div></div>`;
  }).join('');
  return `<div class="danyBoard${editable?' editable':''}${(layout||[]).length?'':' emptyBoard'}" id="danyBoard">${cards||'<div class="danyBoardEmpty">🖼️<br>Перетащи сюда карты из руки</div>'}${editable ? '<span class="danyBoardHint">Перетаскивай · перекрывай · нажми на карту для действий</span>' : ''}</div>`;
}
function attachDanyTable(){
  const board=document.getElementById('danyBoard'); if(!board) return;
  board.querySelectorAll('.placedCard').forEach(el=>{
    el.addEventListener('pointerdown', e=>{
      e.preventDefault(); const id=el.dataset.dcid; const item=danyLayout.find(x=>x.id===id); if(!item) return;
      const br=board.getBoundingClientRect(); const px=e.clientX, py=e.clientY; const ox=item.x, oy=item.y; let moved=false;
      try{ el.setPointerCapture(e.pointerId); }catch{}
      const mv=ev=>{ const dx=(ev.clientX-px)/br.width*100, dy=(ev.clientY-py)/br.height*100; if(Math.abs(dx)>1||Math.abs(dy)>1) moved=true; item.x=Math.max(8,Math.min(92,ox+dx)); item.y=Math.max(8,Math.min(92,oy+dy)); el.style.left=item.x+'%'; el.style.top=item.y+'%'; };
      const up=()=>{ el.removeEventListener('pointermove',mv); el.removeEventListener('pointerup',up); el.removeEventListener('pointercancel',up); if(moved) danyFocus=id; else danyFocus=(danyFocus===id?null:id); renderDany(); };
      el.addEventListener('pointermove',mv); el.addEventListener('pointerup',up); el.addEventListener('pointercancel',up);
    });
  });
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
  if (danySelRound !== d.round) { danySel = []; danyLayout = []; danyFocus = null; danySelRound = d.round; }
  let stage = '';
  if (state.phase === 'dany_build') {
    const isActive = session.id === d.activeId;
    if (isActive) {
      const selIds = danyLayout.map(x=>x.id);
      const hand = (d.hand||[]).map(id=>memCardHtml(id,{button:true,selected:selIds.includes(id)})).join('');
      const editbar = danyFocus ? `<div class="danyEditBar"><span class="editLabel">Карта выбрана</span><button class="btn small" data-act="danyRotate" data-dir="-1">↺ −15°</button><button class="btn small" data-act="danyRotate" data-dir="1">↻ +15°</button><button class="btn small" data-act="danyFlip">🔄 Перевернуть</button><button class="btn small" data-act="danyRemove">✕ Убрать</button></div>` : '@<div class="danyEditBar"><span class="muted small">Нажми на карту на столе, чтобы повернуть, перевернуть или убрать её.</span></div>'.slice(1);
      stage = `<div class="stageHead"><div class="eyebrow">ШАГ 1 · ПОДСКАЗКА</div><h2>Ты — активная личность</h2><p class="hint">Собери подсказку из карт воспоминаний. Выбери карты, которые намекают на тайное слово. Говорить и подсказывать словами нельзя.</p></div>${danyIdeaHtml(d,true)}<div class="handHead"><h3>Стол подсказки</h3><span class="handCount">${danyLayout.length} карт на столе</span></div>${danyBoardHtml(danyLayout,true)}${editbar}<div class="handHead"><h3>Рука</h3><span class="muted small">Нажми на карту — она появится на столе. Ещё раз — убрать.</span></div><div class="memGrid handGrid">${hand}</div><button class="btn primary big" data-act="danyShow" ${danyLayout.length ? '' : 'disabled'}>Показать карты всем →</button><p class="microRule">Перетаскивай карты по столу и перекрывай друг друга — так можно закрыть часть рисунка. Поворот — ±15°, переворот покажет рубашку.</p>`;

    } else {
      stage = `<div class="stageHead"><div class="eyebrow">ШАГ 1 · ПОДСКАЗКА</div><h2>Ходит ${esc(active.name)}</h2><p class="hint">${esc(active.name)} выбирает карты воспоминаний. Подождите немного…</p></div>${danyIdeaHtml(d,false)}<div class="waitingBox"><div class="waitingIcon">🖼️</div><div><b>Готовим подсказку</b><span>Карты появятся на столе, как только активный игрок закончит.</span></div></div><p class="microRule">Активный игрок молчит. Решающий — ${esc(judge.name)} — позже назовёт слово.</p>`;
    }
  } else if (state.phase === 'dany_guess') {
    const chosenBoard = danyBoardHtml(d.layout || [], false);
    const mineJudge = session.id===d.judgeId;
    const words = d.ideaWords.map((w,i)=>mineJudge ? `<button class="ideaVote" data-act="danyGuess" data-idx="${i}"><span class="voteNo">${i+1}</span>${esc(w)}</button>` : `<span class="ideaWord">${i+1}. ${esc(w)}</span>`).join('');
    stage = `<div class="stageHead"><div class="eyebrow">ШАГ 2 · РАЗГОВОР</div><h2>Слово за столом</h2><p class="hint">${esc(active.name)} показывает карты воспоминаний. Обсуждайте в Discord. ${mineJudge ? 'Ты — решающий: нажми слово, которое считаешь верным.' : 'Ответ называет решающий — ' + esc(judge.name) + '.'}</p></div>${chosenBoard}<div class="wordPickTitle"><span>${mineJudge ? 'ТВОЙ ФИНАЛЬНЫЙ ОТВЕТ' : 'ПЯТЬ СЛОВ ИДЕИ'}</span><span class="muted small">${mineJudge ? 'решение окончательное' : 'решающий: ' + esc(judge.name)}</span></div><div class="ideaVoteGrid">${words}</div><p class="microRule">Активный игрок не говорит и не подсказывает словами.</p>`;
  } else if (state.phase === 'dany_reveal') {
    const ok = d.guessIdx===d.secretIdx;
    stage = `<div class="outcome ${ok ? 'ok' : 'miss'}"><span class="outcomeIcon">${ok ? '✓' : '✕'}</span><div><div class="eyebrow">${ok ? 'ВЕРНО' : 'НЕВЕРНО'}</div><h2>${ok ? 'Личности выиграли раунд' : 'Раунд упущен'}</h2></div></div><p class="hint">Решающий назвал: <b>${esc(d.ideaWords[d.guessIdx]||'—')}</b>. Загаданное слово: <b>${esc(d.ideaWords[d.secretIdx]||'—')}</b>.</p>${danyBoardHtml(d.layout || [], false)}${isHost ? `<button class="btn primary big" data-act="danyNext">Следующий раунд →</button>` : '<p class="muted small">Ждём, пока хозяин комнаты начнёт следующий раунд.</p>'}`;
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
  if(state.phase==='dany_build' && session.id===d.activeId) attachDanyTable();
}
function miniHeaderHtml(icon,title){
  return `<header class="gameTop"><div class="gameTopBrand"><span class="gameTopDie">${icon}</span><div><div class="eyebrow">КОМНАТА ${esc(state.code)} · МИНИ-ИГРА</div><div class="gameTopName">${title}</div></div></div><div class="roomActions"><button class="btn ghost small" data-act="copy">📋 Ссылка</button><button class="btn ghost small" data-act="leave">Выйти</button></div></header>`;
}
function miniScoresHtml(scores, highlightId){
  return '<div class="miniScores">' + state.players.map((p,i)=>`<div class="miniScore${p.id===highlightId?' hi':''}"><span class="avatar" style="--pc:${PLAYER_COLORS[i%4]}">${esc((p.name||'?').slice(0,1).toUpperCase())}</span><span>${esc(p.name)}</span><b>${scores[p.id]||0}</b></div>`).join('') + '</div>';
}
function miniFinalHtml(icon,title,scores){
  const arr=state.players.map((p,i)=>({p,i,score:scores[p.id]||0})).sort((a,b)=>b.score-a.score);
  const top=arr[0].score; const winners=arr.filter(a=>a.score===top).map(a=>a.p.name);
  const head = winners.length>1 ? 'Ничья: ' + winners.map(esc).join(' и ') : esc(winners[0]) + ' побеждает!';
  const rows=arr.map(a=>`<div class="miniFinalRow"><span class="avatar" style="--pc:${PLAYER_COLORS[a.i%4]}">${esc((a.p.name||'?').slice(0,1).toUpperCase())}</span><b>${esc(a.p.name)}</b><span class="miniFinalScore">${a.score}</span></div>`).join('');
  return `<div class="screen miniScreen">${miniHeaderHtml(icon,title)}<div class="winnerBox">${confettiHtml(32)}<div class="trophy">🏆</div><div class="eyebrow">ИТОГ ИГРЫ</div><h2>${head}</h2><div class="miniFinalList">${rows}</div><div class="endBtns">${state.hostId===session.id ? '<button class="btn primary" data-act="again">↻ Ещё раз</button><button class="btn" data-act="lobby">В лобби</button>' : '<span class="muted small">Хозяин может начать ещё раз.</span>'}</div></div></div>`;
}
function renderQuiz(){
  const m=state.mini; if(!m) return;
  if(state.phase==='quiz_end'){ app.innerHTML=miniFinalHtml('❓','Викторина',m.scores); return; }
  const q=m.list[m.i]; const rev=state.phase==='quiz_reveal'; const ansP=state.players.find(p=>p.id===m.answered); const mineTried=m.tried.includes(session.id);
  const opts=q.a.map((x,i)=>{ const correct=rev&&i===q.c; const dis=rev||mineTried||!!m.answered; return `<button class="quizOption${correct?' correct':''}" data-act="quizAnswer" data-idx="${i}" ${dis?'disabled':''}><span class="optLetter">${['А','Б','В','Г'][i]}</span>${esc(x)}</button>`; }).join('');
  const isHost=state.hostId===session.id;
  app.innerHTML=`<div class="screen miniScreen">${miniHeaderHtml('❓','Викторина')}<div class="miniMeta"><span class="metaPill">Вопрос ${m.i+1} / ${m.list.length}</span><span class="metaPill">Кто первый — тот и герой</span></div><section class="card quizCard"><div class="eyebrow">КТО БЫСТРЕЕ ОТВЕТИТ</div><h2 class="quizQuestion">${esc(q.q)}</h2><div class="quizOptions">${opts}</div>${rev ? `<div class="quizResult"><b>${ansP?esc(ansP.name):'Кто-то'} ответил(а) первым!</b> Правильный ответ: ${esc(q.a[q.c])}</div>` : mineTried ? '<p class="miniNotice">Твой ответ неверный — ждём остальных.</p>' : '<p class="microRule">Нажми на ответ. Ошибся — ждёшь следующий вопрос.</p>'}${isHost ? `<button class="btn primary big" data-act="quizNext">${rev?'Следующий вопрос →':'Пропустить вопрос →'}</button>` : ''}</section>${miniScoresHtml(m.scores,m.answered)}</div>`;
}
function renderAnagram(){
  const m=state.mini; if(!m) return;
  if(state.phase==='ana_end'){ app.innerHTML=miniFinalHtml('🔤','Буквы',m.scores); return; }
  const word=m.list[m.i]; const rev=state.phase==='ana_reveal'; const solver=state.players.find(p=>p.id===m.solvedBy); const isHost=state.hostId===session.id;
  const tiles=[...m.letters].map(ch=>`<span class="letterTile">${esc(ch.toUpperCase())}</span>`).join('');
  app.innerHTML=`<div class="screen miniScreen">${miniHeaderHtml('🔤','Буквы')}<div class="miniMeta"><span class="metaPill">Слово ${m.i+1} / ${m.list.length}</span><span class="metaPill">Кто быстрее соберёт слово?</span></div><section class="card quizCard anagramCard"><div class="eyebrow">СОБЕРИ СЛОВО ИЗ БУКВ</div><div class="letterTiles">${tiles}</div>${rev ? `<div class="quizResult"><b>${solver?esc(solver.name)+' — молодец!':'Никто не успел.'}</b> Слово: ${esc(word)}</div>` : `<form id="anaForm" class="anaForm" autocomplete="off"><input id="anaInput" maxlength="30" placeholder="Впиши слово…" aria-label="Твой ответ"><button class="btn primary" type="submit">Ответить</button></form><p class="microRule">Кто первый напишет правильное слово — получает очко. Ё = Е.</p>`}${isHost ? `<button class="btn primary big" data-act="anaNext">${rev?'Следующее слово →':'Показать ответ →'}</button>` : ''}</section>${miniScoresHtml(m.scores,m.solvedBy)}</div>`;
}
function renderMemory(){
  const m=state.mini; if(!m) return;
  if(state.phase==='mem_end'){ app.innerHTML=miniFinalHtml('🧠','Мемори',m.scores); return; }
  const turnP=state.players[m.turn]||state.players[0];
  const tiles=m.cards.map((id,i)=>{ const isOpen=m.open.includes(i)||m.matched[i]; const c=memCard(id); return `<button class="memTile${isOpen?' open':''}${m.matched[i]?' paired':''}" data-act="memFlip" data-idx="${i}" ${(isOpen||turnP.id!==session.id)?'disabled':''}><img src="${isOpen?esc(c.img):'cards2/back.svg'}" alt="" draggable="false" loading="lazy"></button>`; }).join('');
  const pairs=m.matched.filter(Boolean).length/2;
  app.innerHTML=`<div class="screen miniScreen">${miniHeaderHtml('🧠','Мемори')}<div class="miniMeta"><span class="metaPill">Пар найдено: ${pairs} / 8</span><span class="metaPill">Ходит: ${esc(turnP.name)}</span></div><section class="card quizCard memoryCard"><div class="eyebrow">ОТКРОЙ ДВЕ КАРТЫ</div><h2>Найди пару</h2><div class="memBoard">${tiles}</div>${m.lock?'<p class="miniNotice">Смотрим, что открылось…</p>':`<p class="microRule">Пара — ещё один ход, нет — ход переходит дальше. Ходит <b>${esc(turnP.name)}</b>.</p>`}</section>${miniScoresHtml(m.scores,turnP.id)}</div>`;
}
function renderGame(){
  const atStart = state.players.filter(p=>p.pos===0).map(p=>esc(p.name)).join(', ');
  const curName = state.phase === 'ended' ? '' : (state.teamOf ? teamName(state.teamOf[state.players[state.turn]?.id] ?? 0) : (state.players[state.turn]?.name || ''));
  app.innerHTML = `<div class="screen colorScreen">
    <header class="gameTop"><div class="gameTopBrand"><span class="gameTopDie">🎨</span><div><div class="eyebrow">КОМНАТА ${esc(state.code)}</div><div class="gameTopName">Цветная</div></div></div><div class="roomActions"><button class="btn ghost small" data-act="copy">📋 Ссылка</button><button class="btn ghost small" data-act="leave">Выйти</button></div></header>
    <div class="gameMetaBar"><span class="metaPill">🎯 Финиш — клетка ${state.finish || 25}</span><span class="metaPill">${state.phase==='ended' ? 'Партия завершена' : 'Команда: ' + esc(curName)}</span>${atStart ? '<span class="metaPill">На старте: ' + atStart + '</span>' : ''}</div>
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
  const pct = Math.max(0, Math.min(100, (left / 60) * 100));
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
  if (a === 'quizAnswer') return doAction('quizAnswer', {idx: Number(t.dataset.idx)});
  if (a === 'quizNext' || a === 'anaNext' || a === 'memFlip') return doAction(a, a==='memFlip'?{idx:Number(t.dataset.idx)}:undefined);
  if (a === 'danyPick') { const id=t.dataset.id; if (danySel.includes(id)) { danySel=danySel.filter(x=>x!==id); danyLayout=danyLayout.filter(x=>x.id!==id); if(danyFocus===id) danyFocus=null; } else if (danySel.length<7) { danySel.push(id); const slot=[[34,46],[64,42],[50,26],[25,68],[73,68],[53,64],[45,52]][Math.min(danyLayout.length,6)]; danyLayout.push({id,x:slot[0],y:slot[1],rot:0,flip:false}); danyFocus=id; } renderDany(); return; }
  if (a === 'danyRotate') { const f=danyLayout.find(x=>x.id===danyFocus); if(f){ f.rot=(f.rot+Number(t.dataset.dir)*15+360)%360; renderDany(); } return; }
  if (a === 'danyFlip') { const f=danyLayout.find(x=>x.id===danyFocus); if(f){ f.flip=!f.flip; renderDany(); } return; }
  if (a === 'danyRemove') { if(danyFocus){ danySel=danySel.filter(x=>x!==danyFocus); danyLayout=danyLayout.filter(x=>x.id!==danyFocus); danyFocus=null; renderDany(); } return; }
  if (a === 'danyShow') return doAction('danyShow', {cards:danyLayout.map(x=>x.id), layout:danyLayout});
  if (a === 'danyGuess') return doAction('danyGuess', {idx:Number(t.dataset.idx)});
  if (a === 'danyNext') return doAction('danyNext');
  if (a === 'danyVote') return doAction('danyVote', {target:t.dataset.target});
  if (a === 'start' || a === 'ok' || a === 'fail' || a === 'skip' || a === 'again' || a === 'lobby') return doAction(a);
});

document.addEventListener('submit', e=>{ if(e.target && e.target.id==='anaForm'){ e.preventDefault(); const v=(document.getElementById('anaInput')?.value||'').trim(); if(!v) return; if(state && state.game==='anagram' && state.mini && state.phase==='ana_play'){ const want=normAna(state.mini.list[state.mini.i]); if(normAna(v)!==want){ toast('Не то слово — попробуй ещё'); return; } } doAction('anaGuess',{text:v}); } });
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
