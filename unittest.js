/* Unit-test the netcode client in isolation with a mocked DOM/WebSocket. */
const fs=require('fs'), vm=require('vm');
const code=fs.readFileSync('netclient.js','utf8');

function mkCtx(search){
  const listeners={};
  const sent=[];
  let sockRef=null;
  const ctx={
    console,
    performance:{now:()=>Date.now()},
    location:{search,protocol:'http:',host:'x',href:'',pathname:'/play.html',origin:'http://x'},
    localStorage:{getItem:()=>null,setItem:()=>{}},
    URLSearchParams,
    setTimeout,setInterval,clearTimeout,clearInterval,
    Blob:function(){},URL:{createObjectURL:()=>'blob:x'},
    Worker:function(){this.postMessage=()=>{};},
    document:{
      hidden:false,
      body:{appendChild(){}},
      addEventListener(t,f){(listeners[t]=listeners[t]||[]).push(f)},
      getElementById:()=>null,
      createElement:()=>({style:{},appendChild(){},setAttribute(){}}),
    },
    window:{addEventListener(){}},
    WebSocket:function(){ sockRef=this; this.readyState=1;
      this.send=d=>sent.push(JSON.parse(d)); this.close=()=>{}; },
  };
  ctx.window=Object.assign(ctx.window,{});
  vm.createContext(ctx);
  vm.runInContext(code,ctx);
  return {ctx,sent,fire:(t)=> (listeners[t]||[]).forEach(f=>f()), sock:()=>sockRef};
}

// ---- 1. solo mode
let t=mkCtx('?mode=solo');
console.log('solo: isHost',t.ctx.NET.isHost,'isGuest',t.ctx.NET.isGuest,'solo',t.ctx.NET.solo,
  t.ctx.NET.solo&&!t.ctx.NET.isGuest?'PASS':'FAIL');
console.log('solo hostInputs -> [local,null]:',
  JSON.stringify(t.ctx.NET.hostInputs({moveX:1}))==='[{"moveX":1},null]'?'PASS':'FAIL');

// ---- 2. host mode: remote input lands in slot 1
t=mkCtx('?room=AAA&name=Alice');
const s=t.sock();
s.onmessage({data:JSON.stringify({t:'joined',role:'host',team:0,room:'AAA'})});
console.log('host role:',t.ctx.NET.isHost&&t.ctx.NET.myTeam===0?'PASS':'FAIL');
s.onmessage({data:JSON.stringify({t:'i',d:{moveX:-1,sprint:true}})});
const hi=t.ctx.NET.hostInputs({moveX:0.5});
console.log('hostInputs:',JSON.stringify(hi));
console.log('  local at team0:',hi[0].moveX===0.5?'PASS':'FAIL');
console.log('  remote guest input at team1:',hi[1]&&hi[1].moveX===-1&&hi[1].sprint===true?'PASS':'FAIL');

// ---- 3. guest mode: team 1, sends input upstream
t=mkCtx('?room=BBB&name=Bob');
const s2=t.sock();
s2.onmessage({data:JSON.stringify({t:'joined',role:'guest',team:1,room:'BBB'})});
console.log('guest role:',t.ctx.NET.isGuest&&t.ctx.NET.myTeam===1?'PASS':'FAIL');
t.sent.length=0;
t.ctx.NET.sendInput({moveX:0.7,moveZ:-0.2,sprint:true,passHeld:true});
const up=t.sent.find(m=>m.t==='i');
console.log('guest upstream input:',up?JSON.stringify(up.d):'none',
  up&&up.d.moveX===0.7&&up.d.sprint===true&&up.d.passHeld===true?'PASS':'FAIL');

// ---- 4. config sets shared seed on both
t=mkCtx('?room=CCC&name=X');
const s3=t.sock();
s3.onmessage({data:JSON.stringify({t:'joined',role:'guest',team:1})});
s3.onmessage({data:JSON.stringify({t:'config',seed:4242,home:'RVR',away:'NTH',competition:'PRIME LEAGUE',peer:'Alice'})});
console.log('NETCFG seed/team/humans:',t.ctx.NETCFG.seed,t.ctx.NETCFG.team,JSON.stringify(t.ctx.NETCFG.humans),
  t.ctx.NETCFG.seed===4242&&t.ctx.NETCFG.team===1&&t.ctx.NETCFG.humans[0]&&t.ctx.NETCFG.humans[1]?'PASS':'FAIL');

// ---- 5. guest snapshot interpolation writes into a match-like object
const g={players:Array.from({length:22},()=>({x:0,z:0,facing:0,speed:0,animKick:0,stamina:1,_slideTackle:0})),
  ball:{x:0,y:0,z:0,vx:0,vz:0},scoreA:0,scoreB:0,phase:'kickoff',period:1,realElapsed:0,
  controlledIds:[-1,-1],charges:[{active:false,value:0,kind:'pass'},{active:false,value:0,kind:'pass'}],
  events:[],userTeam:1,controlledId:-1,charge:null,_syncLocal(){this.controlledId=this.controlledIds[this.userTeam];this.charge=this.charges[this.userTeam]}};
const P=[]; for(let i=0;i<22;i++) P.push(5,6,0.5,2,0,0.9,0);
const snap={p:P,b:[10,1,-4,3,2],sc:[2,1],ph:'play',pe:1,re:12.5,ci:[7,18],
  ch:[[0,0,'pass'],[1,0.6,'shoot']],ev:[{type:'goal',data:{team:0}}],ts:1};
s3.onmessage({data:JSON.stringify({t:'s',d:snap})});
t.ctx.NET.applySnapshot(g);
console.log('snapshot -> player0',g.players[0].x,g.players[0].z,'ball',g.ball.x,g.ball.z,
  'score',g.scoreA,g.scoreB,'phase',g.phase);
console.log('  applied:',g.players[0].x===5&&g.ball.x===10&&g.scoreA===2&&g.phase==='play'?'PASS':'FAIL');
console.log('  controlledIds relayed:',g.controlledIds[0]===7&&g.controlledIds[1]===18?'PASS':'FAIL');
console.log('  charge relayed:',g.charges[1].active&&g.charges[1].value===0.6&&g.charges[1].kind==='shoot'?'PASS':'FAIL');
console.log('  event relayed to HUD queue:',g.events.length===1&&g.events[0].type==='goal'?'PASS':'FAIL');
console.log('  _syncLocal picked team1 view:',g.controlledId===18?'PASS':'FAIL');
