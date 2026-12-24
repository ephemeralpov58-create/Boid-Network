"use strict";
/* Endless word survival. The Words page and this game use the same rigid-body engine. */
(()=>{
const $=id=>document.getElementById(id), overlay=$('gameOverlay'), field=$('gameField');
const bank={
 en:'planet river window garden pencil cloud bridge forest ocean camera library mountain lantern island castle mirror jump write listen dance swim build whisper climb discover laugh travel paint explore gather create imagine bright gentle silent purple curious ancient fragile brave golden tiny rapid smooth clever wild quiet elegant spiral echo archive memory gravity orbit fragment light velvet ripple shadow language horizon'.split(' '),
 es:'casa libro árbol puente montaña ventana jardín estrella camino escuela ciudad isla correr saltar escribir leer cantar bailar nadar comer vivir abrir mirar crear grande pequeño bonito rápido lento verde azul feliz triste nuevo antiguo fuerte espiral eco memoria color sombra luz'.split(' '),
 fr:'maison livre arbre pont montagne fenêtre jardin étoile chemin école ville île courir sauter écrire lire chanter danser nager manger vivre ouvrir regarder créer grand petit joli rapide lent vert bleu heureux triste nouveau ancien fort spirale écho mémoire lumière ombre'.split(' ')
};
const fontMap={mono:'"Fira Code",monospace',sans:'Arial,sans-serif',serif:'Georgia,serif'};
const physics=window.createWordPhysics(field,'word-chip',180);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const bodies=new Set();
let mode='closed', raf=0, last=0, elapsed=0, clock=0, score=0, danger=0, gesture=null, lastWord='', language='en', previousFill=0, lastHUD='';
const show=(id,on)=>{$(id).hidden=!on;};
const formatTime=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const BASE_GRAVITY=2050;
const interval=()=>Math.max(.20,1.65*Math.pow(.955,elapsed));
const level=()=>Math.min(11,1+Math.floor(elapsed/4));
function message(s){if($('gameMessage').textContent!==s)$('gameMessage').textContent=s;}
function hud(fill=previousFill){
 previousFill=fill;
 const value= Math.round(clamp(fill,0,1)*100);
 const key=[Math.floor(elapsed),score,level(),value].join(':');
 if(key===lastHUD)return;lastHUD=key;
 $('gameRound').textContent='TIME '+formatTime(elapsed);
 $('gameScore').textContent='SCORE '+score;
 $('gameSpeed').textContent='SPEED '+level();
 $('gameProgressFill').style.width=value+'%';
 $('gameMeter').setAttribute('aria-valuenow',value);
 $('gameFillLabel').textContent=value+'%';
}
function pick(){
 const pool=bank[language]||bank.en;
 let i=Math.floor(Math.random()*pool.length);if(pool[i]===lastWord)i=(i+1)%pool.length;const next=pool[i];
 return lastWord=next;
}
function hit(b){
 if(mode!=='running'||!bodies.has(b))return;
 bodies.delete(b);physics.remove(b);b.el.classList.add('leaving');b.el.inert=true;
 setTimeout(()=>b.el.remove(),300);
 score++;hud();
}
function spawn(){
 const W=field.clientWidth,H=field.clientHeight;
 if(!W||!H)return;
 const el=document.createElement('div');el.className='word-chip survival-word';
 el.setAttribute('role','button');el.tabIndex=0;
 const inner=document.createElement('div');inner.className='word-chip-inner spawned';
 const span=document.createElement('span'),dots=document.createElement('small');
 const text=pick();span.textContent=text;dots.className='survival-taps';dots.setAttribute('aria-hidden','true');dots.textContent='·';
 el.setAttribute('aria-label',text+', one tap to clear');
 inner.append(span,dots);el.append(inner);field.append(el);
 let w=el.offsetWidth,h=el.offsetHeight;
 if(w>W-6){inner.style.fontSize=Math.max(12,parseFloat(getComputedStyle(inner).fontSize)*(W-6)/w)+'px';w=el.offsetWidth;h=el.offsetHeight;}
 const b={el,inner,dots,text,w,h,x:Math.random()*Math.max(0,W-w),y:3,born:elapsed};
 bodies.add(b);
 physics.add(b);b.vel.x=(Math.random()-.5)*45;b.vel.y=Math.min(230,elapsed*1.8);
 b.omega=(Math.random()-.5)*.45;
 el.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&!e.repeat){e.preventDefault();hit(b);}});
}
physics.setCallbacks((b,e)=>{
 if(mode!=='running'){physics.cancelDrag();return;}
 gesture={b,id:e.pointerId,x:e.clientX,y:e.clientY,t:performance.now(),moved:false};
},(b,e)=>{
 const g=gesture;gesture=null;
 if(!g||g.b!==b||e.type!=='pointerup'||mode!=='running')return;
 if(!g.moved&&performance.now()-g.t<=450&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<=10)hit(b);
});
window.addEventListener('pointermove',e=>{
 if(gesture&&gesture.id===e.pointerId&&Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>10)gesture.moved=true;
},true);
function stopMotion(){
 cancelAnimationFrame(raf);raf=0;physics.cancelDrag();physics.stop();gesture=null;
}
function clear(){
 stopMotion();physics.clear();bodies.clear();field.querySelectorAll('.survival-word').forEach(el=>el.remove());
}
function screen(next){
 mode=next;
 show('gameHome',next==='home');
 show('gameInstructions',next==='instructions');
 show('gameSession',['running','paused','options','end'].includes(next));
 show('gamePaused',next==='paused');
 show('gameOptions',next==='options');
 show('gameEnd',next==='end');
 field.inert=next!=='running';$('gameSession').inert=next!=='running';
 $('gamePause').textContent=next==='paused'?'RESUME':'PAUSE';
}
function reset(){
 clear();elapsed=0;clock=0;score=0;danger=0;lastWord='';lastHUD='';previousFill=0;
 screen('running');overlay.classList.remove('survival-danger');
 physics.setGravity(BASE_GRAVITY);hud(0);message('TAP ANY WORD ONCE · HOLD TO GRAB AND THROW');
 spawn();last=performance.now();raf=requestAnimationFrame(tick);
}
function finish(){
 stopMotion();screen('end');
 $('gameEndTitle').textContent='GAME OVER';
 $('gameFinalScore').textContent='SCORE '+score+' · SURVIVED '+formatTime(elapsed);
 $('gameReplay').focus({preventScroll:true});
}
function measure(dt){
 const W=field.clientWidth,H=field.clientHeight;if(!W||!H)return;
 let area=0,top=H,settled=0;
 for(const b of bodies){
  area+=b.w*b.h;
  if(!b.held&&elapsed-b.born>1.4&&Math.abs(b.vel.y)<100){
   const edge=b.pos.y-(Math.abs(Math.sin(b.angle))*b.w+Math.abs(Math.cos(b.angle))*b.h)/2;
   top=Math.min(top,edge);settled++;
  }
 }
 const occupancy=area/(W*H);
 const height=settled>2?clamp((H-top)/(H*.9),0,1):0;
 const fill=clamp(Math.max(height,occupancy/.48),0,1);
 const crowded=(settled>=4&&top<H*.1)||occupancy>=.48||bodies.size>=150;
 danger=crowded?danger+dt:Math.max(0,danger-dt*2);
 overlay.classList.toggle('survival-danger',danger>0||fill>.86);
 message(danger>0?'PILE TOO HIGH · CLEAR WORDS NOW': 'TAP ANY WORD ONCE · HOLD TO GRAB AND THROW');
 hud(fill);
 if(danger>=2.2)finish();
}
function tick(now){
 if(mode!=='running')return;
 const dt=clamp((now-last)/1000,0,.05);last=now;
 elapsed+=dt;clock+=dt;
 physics.setGravity(Math.min(3600,BASE_GRAVITY+elapsed*45));
 if(clock>=interval()&&bodies.size<150){clock-=interval();spawn();}
 measure(dt);
 if(mode==='running')raf=requestAnimationFrame(tick);
}
function suspend(next){if(mode!=='running')return;stopMotion();screen(next);$(next==='paused'?'gameResume':'gameSettingsDone').focus({preventScroll:true});}
function resume(){if(mode!=='paused'&&mode!=='options')return;screen('running');$('gamePause').focus({preventScroll:true});last=performance.now();physics.start();raf=requestAnimationFrame(tick);}
function open(){
 if(mode!=='closed'||window.panelOpen?.()||window.settingsTransitioning)return;
 overlay.inert=false;overlay.classList.add('open');overlay.setAttribute('aria-hidden','false');
 $('app').classList.add('game-open','workspace-visible');screen('home');
 window.setStatus?.('* GAME *');$('gamePlay').focus({preventScroll:true});
}
function close(){
 clear();screen('closed');overlay.classList.remove('open','survival-danger');
 overlay.inert=true;overlay.setAttribute('aria-hidden','true');$('app').classList.remove('game-open','workspace-visible');
 if(typeof window.returnToGamesMenu==='function')window.returnToGamesMenu();
 else {window.setStatus?.('* ONLINE *');$('socialButton').focus({preventScroll:true});}
}
function apply(){
 language=$('gameLanguage').value;
 overlay.style.setProperty('--survival-color',$('gameWordColor').value);
 overlay.style.setProperty('--survival-font',fontMap[$('gameFont').value]);
 overlay.style.setProperty('--survival-board',$('gameBoardColor').value);
 overlay.dataset.glow=$('gameBorder').value;
 // Re-measure after a font change, preserving existing word centres.
 for(const b of bodies){b.w=b.el.offsetWidth;b.h=b.el.offsetHeight;b.mass=clamp(b.w*b.h/1400,1,8);b.inv=1/b.mass;b.inertia=b.mass*(b.w*b.w+b.h*b.h)/12;b.invI=1/b.inertia;}
 physics.refit();resume();
}
$('gamePlay').addEventListener('click',()=>{screen('instructions');$('gameBegin').focus();});
$('gameBegin').addEventListener('click',reset);$('gameReplay').addEventListener('click',reset);
$('gameInstructionsBack').addEventListener('click',()=>screen('home'));
['gameHomeBack','gameBack','gamePauseMenu','gameEndMenu'].forEach(id=>$(id).addEventListener('click',close));
$('gamePause').addEventListener('click',()=>suspend('paused'));
$('gameResume').addEventListener('click',resume);
$('gameSettingsButton').addEventListener('click',()=>suspend('options'));
$('gameSettingsDone').addEventListener('click',apply);
window.addEventListener('keydown',e=>{
 if(mode==='closed'||e.key!=='Escape')return;e.preventDefault();
 if(mode==='options')apply();else if(mode==='paused')resume();else if(mode==='running')suspend('paused');else if(mode==='instructions')screen('home');else close();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&mode==='running')suspend('paused');});
window.addEventListener('resize',()=>{if(mode!=='closed')physics.refit();});
window.gameIsOpen=()=>mode!=='closed';window.openGame=open;
})();
