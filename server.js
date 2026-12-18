// Yasir Gun Fight 3D v2 - Server + Bots (koi npm install nahi chahiye, sirf Node.js)
// Chalao: node server.js   phir browser me http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg' };
const BOUND = 78;

// Colliders [x,z,w,d,h] - client me bhi yahi hain (buildings + crates + walls)
const BOXES = [
  [-40,-40,14,12,7],[35,-45,16,12,8],[-45,30,12,14,6],[45,40,14,14,9],
  [0,-62,18,12,7],[0,62,16,12,8],[-64,0,12,16,7],[64,-8,12,14,6],
  [-20,-16,10,10,5.5],[24,20,10,10,6],[-18,48,12,10,6],[52,-58,12,10,7],
  [-58,-62,12,10,6],[18,-28,9,9,5],
  [0,0,3,3,1.3],[4,2,2.4,2.4,1.3],[-5,-3,2.4,2.4,1.3],[12,-8,4,2,1.6],
  [-12,10,4,2,1.6],[30,2,3,3,1.3],[-32,-8,3,3,1.3],[8,38,4,2,1.6],
  [-8,-38,4,2,1.6],[58,22,3,3,1.3],[-58,52,3,3,1.3],[40,-18,2.4,2.4,1.3],
  [-38,8,2.4,2.4,1.3],[14,58,3,3,1.3],[-14,-58,3,3,1.3],[68,58,4,2,1.6],
  [-68,-30,4,2,1.6],[0,24,6,1.6,1.8],[0,-24,6,1.6,1.8]
];
const SPAWNS = [[-70,-70],[70,-70],[-70,70],[70,70],[0,-74],[0,74],[-74,20],[74,55],[-74,-48],[74,-70]];
const COLORS = [0xff4757,0x1e90ff,0x2ed573,0xffa502,0xeccc68,0xff6b81,0x7bed9f,0x70a1ff,0x5352ed,0xff7f50,0x00d2d3,0xff9f43];
const WEAPONS = {
  rifle:  { body:18, head:36,  rate:105 },
  pistol: { body:24, head:48,  rate:280 },
  sniper: { body:72, head:150, rate:1350 }
};
const PICKUP_POINTS = [
  [6,6,'med'],[-6,-8,'ammo'],[16,12,'med'],[-16,-24,'ammo'],[34,30,'med'],
  [-34,42,'ammo'],[54,-30,'med'],[-54,-20,'ammo'],[10,-48,'med'],[-10,34,'ammo'],
  [66,10,'med'],[-66,64,'ammo'],[26,-62,'med'],[-26,66,'ammo']
];
const pickups = PICKUP_POINTS.map((p,i)=>({id:i,x:p[0],z:p[1],type:p[2],active:true}));

// Zone (PUBG jaisa circle)
const ZONE_STAGES = [115, 82, 56, 36, 22, 13];
let zone = { x:0, z:0, r:ZONE_STAGES[0], stage:0, nextIn:50 };
let zoneFrom = { x:0, z:0, r:ZONE_STAGES[0] };
let zoneTo = null, zoneT = 0;

const players = new Map(); // real + bots
let nextId = 1;

function broadcast(obj, exceptId){
  const s = JSON.stringify(obj);
  for(const p of players.values()) if(p.id!==exceptId && p.name && !p.isBot) sendFrame(p.sock,s);
}
function publicPlayer(p){ return {id:p.id,name:p.name,color:p.color,x:p.x,y:p.y,z:p.z,yaw:p.yaw,hp:p.hp,kills:p.kills,deaths:p.deaths,alive:p.alive,bot:!!p.isBot}; }
function scoreboard(){ return [...players.values()].filter(p=>p.name).map(p=>({id:p.id,name:p.name,kills:p.kills,deaths:p.deaths,bot:!!p.isBot})).sort((a,b)=>b.kills-a.kills); }
function realCount(){ return [...players.values()].filter(p=>!p.isBot&&p.name).length; }

function killPlayer(killer, victim, head, cause){
  victim.hp=0; victim.alive=false; victim.deaths++;
  if(killer) killer.kills++;
  broadcast({t:'kill',killer:killer?killer.name:'☠ Zone',victim:victim.name,victimId:victim.id,head:!!head,cause:cause||'gun',scores:scoreboard()});
  console.log('KILL:',killer?killer.name:'ZONE','->',victim.name,head?'(HEADSHOT)':'');
  setTimeout(()=>{
    if(!players.has(victim.id)) return;
    const s=SPAWNS[Math.floor(Math.random()*SPAWNS.length)];
    victim.x=s[0]; victim.z=s[1]; victim.y=0; victim.hp=100; victim.alive=true;
    broadcast({t:'respawn',player:publicPlayer(victim)});
  },3000);
}

// Zone loop
setInterval(()=>{
  if(zoneTo){
    zoneT += 1/20;
    const k = Math.min(1, zoneT);
    zone.x = zoneFrom.x + (zoneTo.x-zoneFrom.x)*k;
    zone.z = zoneFrom.z + (zoneTo.z-zoneFrom.z)*k;
    zone.r = zoneFrom.r + (zoneTo.r-zoneFrom.r)*k;
    if(k>=1){ zoneTo=null; zone.nextIn = 45; }
  } else if(zone.stage < ZONE_STAGES.length-1){
    zone.nextIn -= 1;
    if(zone.nextIn<=0){
      zone.stage++;
      zoneFrom = { x:zone.x, z:zone.z, r:zone.r };
      const nr = ZONE_STAGES[zone.stage];
      const maxOff = Math.max(0,(zone.r-nr)*0.7);
      zoneTo = { x:zone.x+(Math.random()*2-1)*maxOff, z:zone.z+(Math.random()*2-1)*maxOff, r:nr };
      zoneT = 0;
      broadcast({t:'zoneWarn',stage:zone.stage});
    }
  }
  broadcast({t:'zone',x:zone.x,z:zone.z,r:zone.r,nextIn:Math.max(0,zone.nextIn),shrinking:!!zoneTo});
  for(const p of [...players.values()]){
    if(!p.alive || !p.name) continue;
    if(Math.hypot(p.x-zone.x, p.z-zone.z) > zone.r){
      p.hp -= 2;
      if(p.hp<=0) killPlayer(null,p,false,'zone');
      else if(!p.isBot) sendFrame(p.sock, JSON.stringify({t:'hp',id:p.id,hp:p.hp,zone:true}));
    }
  }
},1000);

const server = http.createServer((req,res)=>{
  let url = req.url.split('?')[0];
  if(url==='/') url='/index.html';
  const file = path.join(PUBLIC, path.normalize(url));
  if(!file.startsWith(PUBLIC)){ res.writeHead(403); return res.end(); }
  fs.readFile(file,(e,data)=>{
    if(e){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});
    res.end(data);
  });
});

function acceptKey(key){
  return crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function sendFrame(sock, text){
  if(!sock) return;
  const data = Buffer.from(text);
  let header;
  if(data.length<126){ header=Buffer.from([0x81,data.length]); }
  else if(data.length<65536){ header=Buffer.alloc(4); header[0]=0x81; header[1]=126; header.writeUInt16BE(data.length,2); }
  else { header=Buffer.alloc(10); header[0]=0x81; header[1]=127; header.writeBigUInt64BE(BigInt(data.length),2); }
  try{ sock.write(Buffer.concat([header,data])); }catch(e){}
}

function rayBox(o,d,b){
  const min=[b[0]-b[2]/2,0,b[1]-b[3]/2], max=[b[0]+b[2]/2,b[4],b[1]+b[3]/2];
  let tmin=0,tmax=Infinity;
  for(let i=0;i<3;i++){
    if(Math.abs(d[i])<1e-8){ if(o[i]<min[i]||o[i]>max[i]) return Infinity; }
    else{
      let t1=(min[i]-o[i])/d[i], t2=(max[i]-o[i])/d[i];
      if(t1>t2)[t1,t2]=[t2,t1];
      tmin=Math.max(tmin,t1); tmax=Math.min(tmax,t2);
      if(tmin>tmax) return Infinity;
    }
  }
  return tmin;
}
function losClear(a,b){ // a,b player-like; building beech me hai?
  const o=[a.x,a.y+1.6,a.z];
  let d=[b.x-a.x,(b.y+1.2)-(a.y+1.6),b.z-a.z];
  const dist=Math.hypot(...d); d=d.map(v=>v/dist);
  let boxT=Infinity; for(const bx of BOXES) if(bx[4]>2) boxT=Math.min(boxT,rayBox(o,d,bx));
  return boxT>dist;
}
function collide(x,z){
  x=Math.max(-BOUND,Math.min(BOUND,x)); z=Math.max(-BOUND,Math.min(BOUND,z));
  for(const b of BOXES){
    const hw=b[2]/2+0.5, hd=b[3]/2+0.5;
    if(Math.abs(x-b[0])<hw && Math.abs(z-b[1])<hd){
      const px=hw-Math.abs(x-b[0]), pz=hd-Math.abs(z-b[1]);
      if(px<pz) x=b[0]+Math.sign(x-b[0]||1)*hw; else z=b[1]+Math.sign(z-b[1]||1)*hd;
    }
  }
  return [x,z];
}

// Goli chalana (real player + bot dono)
function doShoot(p, d, weaponName){
  const w = WEAPONS[weaponName] || WEAPONS.rifle;
  const o=[p.x,p.y+1.6,p.z];
  const len=Math.hypot(...d)||1; d=d.map(v=>v/len);
  broadcast({t:'shot',id:p.id,from:o,dir:d,w:weaponName||'rifle'}, p.id);
  let boxT=Infinity; for(const b of BOXES) boxT=Math.min(boxT,rayBox(o,d,b));
  let best=null,bestT=Infinity,head=false;
  for(const q of players.values()){
    if(q.id===p.id||!q.alive||!q.name) continue;
    for(const [cy,r,isHead] of [[q.y+1.0,0.68,false],[q.y+1.68,0.36,true]]){
      const oc=[o[0]-q.x,o[1]-cy,o[2]-q.z];
      const bq=oc[0]*d[0]+oc[1]*d[1]+oc[2]*d[2];
      const cq=oc[0]**2+oc[1]**2+oc[2]**2-r*r;
      const disc=bq*bq-cq;
      if(disc<0) continue;
      const t=-bq-Math.sqrt(disc);
      if(t>0.5&&t<bestT){ bestT=t; best=q; head=isHead; }
    }
  }
  if(best && bestT<boxT){
    const dmg = head?w.head:w.body;
    best.hp-=dmg;
    if(!p.isBot) sendFrame(p.sock, JSON.stringify({t:'hit',target:best.id,head,dmg}));
    if(!best.isBot) sendFrame(best.sock, JSON.stringify({t:'hurt',from:p.name}));
    if(best.hp<=0) killPlayer(p,best,head);
    else broadcast({t:'hp',id:best.id,hp:best.hp});
  }
}

// ---------------- BOTS ----------------
const BOT_NAMES = ['🤖 Sheru','🤖 Raju','🤖 Vikram','🤖 Imran','🤖 Babloo','🤖 Chotu','🤖 Munna','🤖 Gabbar'];
function addBot(){
  const used = new Set([...players.values()].map(p=>p.name));
  const name = BOT_NAMES.find(n=>!used.has(n)) || ('🤖 Bot'+nextId);
  const id = nextId++;
  const s = SPAWNS[Math.floor(Math.random()*SPAWNS.length)];
  const bot = { id, name, isBot:true, sock:null, color:COLORS[(id-1)%COLORS.length],
    x:s[0], y:0, z:s[1], yaw:Math.random()*6.28, hp:100, kills:0, deaths:0, alive:true,
    tx:s[0], tz:s[1], nextThink:0, nextShot:0, strafeDir:1, strafeUntil:0, lastShot:0 };
  players.set(id,bot);
  broadcast({t:'join',player:publicPlayer(bot),scores:scoreboard()});
  console.log('BOT JOIN:',name);
  return bot;
}
function balanceBots(){
  const real = realCount();
  const desired = Math.max(2, Math.min(7, 8-real)); // akela=7 bots, zyada dost=bots kam
  let bots = [...players.values()].filter(p=>p.isBot);
  while(bots.length < desired){ bots.push(addBot()); }
  while(bots.length > desired){
    const b = bots.pop();
    players.delete(b.id);
    broadcast({t:'leave',id:b.id,scores:scoreboard()});
    console.log('BOT LEAVE:',b.name);
  }
}
// Bot AI tick 10x/sec
setInterval(()=>{
  const now = Date.now();
  for(const bot of players.values()){
    if(!bot.isBot || !bot.alive) continue;
    // sabse qareeb dushman (real ya bot) jo dikh raha ho
    let enemy=null, enemyDist=Infinity;
    for(const q of players.values()){
      if(q.id===bot.id||!q.alive||!q.name) continue;
      const d=Math.hypot(q.x-bot.x,q.z-bot.z);
      if(d<48 && d<enemyDist && losClear(bot,q)){ enemy=q; enemyDist=d; }
    }
    let moveX=0, moveZ=0, speed=4.6;
    if(enemy){
      bot.yaw = Math.atan2(-(enemy.x-bot.x), -(enemy.z-bot.z));
      // ideal doori 13-22m rakho, side strafe karo
      const dx=(enemy.x-bot.x)/enemyDist, dz=(enemy.z-bot.z)/enemyDist;
      if(now>bot.strafeUntil){ bot.strafeDir=Math.random()<0.5?-1:1; bot.strafeUntil=now+900+Math.random()*1200; }
      let radial = enemyDist>22 ? 1 : enemyDist<11 ? -0.8 : 0;
      moveX = dx*radial + (-dz)*bot.strafeDir*0.75;
      moveZ = dz*radial + (dx)*bot.strafeDir*0.75;
      speed = 5.2;
      // goli: reaction + accuracy doori par nirbhar (balance: player ko chance mile)
      if(now>=bot.nextShot && enemyDist<46){
        bot.nextShot = now + 650 + Math.random()*650;
        const spread = 0.035 + enemyDist*0.0016; // paas zyada accurate, door kam
        const aim=[enemy.x-bot.x, (enemy.y+1.15)-(bot.y+1.6), enemy.z-bot.z];
        const l=Math.hypot(...aim);
        const d=aim.map(v=>v/l + (Math.random()*2-1)*spread);
        doShoot(bot,d,'rifle');
      }
    } else {
      // patrol / zone ki taraf
      const zd=Math.hypot(bot.x-zone.x,bot.z-zone.z);
      if(zd>zone.r*0.85){ bot.tx=zone.x+(Math.random()*2-1)*zone.r*0.4; bot.tz=zone.z+(Math.random()*2-1)*zone.r*0.4; }
      else if(Math.hypot(bot.tx-bot.x,bot.tz-bot.z)<3 || now>bot.nextThink){
        bot.nextThink=now+6000+Math.random()*6000;
        bot.tx=Math.max(-70,Math.min(70,zone.x+(Math.random()*2-1)*Math.min(zone.r,65)));
        bot.tz=Math.max(-70,Math.min(70,zone.z+(Math.random()*2-1)*Math.min(zone.r,65)));
      }
      const dx=bot.tx-bot.x, dz=bot.tz-bot.z, l=Math.hypot(dx,dz)||1;
      moveX=dx/l; moveZ=dz/l;
      bot.yaw=Math.atan2(-moveX,-moveZ);
    }
    const ml=Math.hypot(moveX,moveZ);
    if(ml>0.01){
      const nx=bot.x+moveX/ml*speed*0.1, nz=bot.z+moveZ/ml*speed*0.1;
      [bot.x,bot.z]=collide(nx,nz);
    }
    broadcast({t:'move',id:bot.id,x:bot.x,y:bot.y,z:bot.z,yaw:bot.yaw});
  }
},100);
balanceBots(); // server shuru hote hi bots taiyaar

function handleMessage(p, msg){
  let m; try{ m=JSON.parse(msg); }catch(e){ return; }
  if(m.t==='join'){
    p.name = String(m.name||'Player').slice(0,16) || 'Player';
    const s = SPAWNS[(p.id-1)%SPAWNS.length];
    p.x=s[0]; p.z=s[1]; p.y=0; p.hp=100; p.alive=true;
    balanceBots();
    sendFrame(p.sock, JSON.stringify({t:'welcome',id:p.id,
      players:[...players.values()].filter(q=>q.name).map(publicPlayer),
      scores:scoreboard(), pickups, zone:{x:zone.x,z:zone.z,r:zone.r,nextIn:zone.nextIn}}));
    broadcast({t:'join',player:publicPlayer(p),scores:scoreboard()}, p.id);
    console.log('JOIN:',p.name,'('+realCount()+' real players)');
  }
  else if(m.t==='move' && p.alive && p.name){
    p.x=Math.max(-BOUND,Math.min(BOUND,+m.x||0)); p.z=Math.max(-BOUND,Math.min(BOUND,+m.z||0));
    p.y=Math.max(0,Math.min(12,+m.y||0)); p.yaw=+m.yaw||0;
    broadcast({t:'move',id:p.id,x:p.x,y:p.y,z:p.z,yaw:p.yaw}, p.id);
  }
  else if(m.t==='shoot' && p.alive && p.name){
    const w = WEAPONS[m.w] || WEAPONS.rifle;
    const now = Date.now();
    if(now - (p.lastShot||0) < w.rate*0.8) return;
    p.lastShot = now;
    doShoot(p,[+m.dx||0,+m.dy||0,+m.dz||0],m.w||'rifle');
  }
  else if(m.t==='pickup' && p.alive && p.name){
    const pk = pickups[m.id];
    if(!pk || !pk.active) return;
    if(Math.hypot(p.x-pk.x,p.z-pk.z) > 3.5) return;
    if(pk.type==='med' && p.hp>=100) return;
    pk.active=false;
    if(pk.type==='med'){ p.hp=Math.min(100,p.hp+50); broadcast({t:'hp',id:p.id,hp:p.hp}); }
    sendFrame(p.sock, JSON.stringify({t:'pickupGot',id:pk.id,type:pk.type}));
    broadcast({t:'pickupTaken',id:pk.id}, p.id);
    setTimeout(()=>{ pk.active=true; broadcast({t:'pickupBack',id:pk.id}); },20000);
  }
  else if(m.t==='chat' && p.name){
    broadcast({t:'chat',name:p.name,text:String(m.text||'').slice(0,120)});
  }
}

server.on('upgrade',(req,sock)=>{
  const key=req.headers['sec-websocket-key'];
  if(!key){ sock.destroy(); return; }
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+acceptKey(key)+'\r\n\r\n');
  const id=nextId++;
  const p={id,name:null,isBot:false,color:COLORS[(id-1)%COLORS.length],x:0,y:0,z:0,yaw:0,hp:100,kills:0,deaths:0,alive:true,sock,lastShot:0};
  players.set(id,p);
  let buf=Buffer.alloc(0), frags=[];
  sock.on('data',chunk=>{
    buf=Buffer.concat([buf,chunk]);
    while(buf.length>=2){
      const fin=buf[0]&0x80, op=buf[0]&0x0f;
      let len=buf[1]&0x7f, off=2;
      if(len===126){ if(buf.length<4) return; len=buf.readUInt16BE(2); off=4; }
      else if(len===127){ if(buf.length<10) return; len=Number(buf.readBigUInt64BE(2)); off=10; }
      const masked=buf[1]&0x80;
      if(buf.length<off+(masked?4:0)+len) return;
      let payload=buf.slice(off+(masked?4:0), off+(masked?4:0)+len);
      if(masked){ const mask=buf.slice(off,off+4); payload=Buffer.from(payload.map((b,i)=>b^mask[i%4])); }
      buf=buf.slice(off+(masked?4:0)+len);
      if(op===8){ sock.end(); return; }
      if(op===9){
        const h=Buffer.from([0x8a,payload.length]); try{sock.write(Buffer.concat([h,payload]));}catch(e){}
        continue;
      }
      if(op===1||op===0){
        frags.push(payload);
        if(fin){ handleMessage(p,Buffer.concat(frags).toString('utf8')); frags=[]; }
      }
    }
  });
  const cleanup=()=>{
    if(players.delete(id) && p.name){ broadcast({t:'leave',id,scores:scoreboard()}); console.log('LEAVE:',p.name); balanceBots(); }
  };
  sock.on('close',cleanup); sock.on('error',cleanup);
});

server.listen(PORT,'0.0.0.0',()=>{
  console.log('========================================');
  console.log('  YASIR GUN FIGHT 3D v2 - Server + Bots chal rahe hain!');
  console.log('========================================');
  console.log('  Apne PC par khelo:  http://localhost:'+PORT);
  const nets=os.networkInterfaces();
  for(const name in nets) for(const n of nets[name])
    if(n.family==='IPv4'&&!n.internal)
      console.log('  Dost (same WiFi):    http://'+n.address+':'+PORT);
  console.log('  Band karne ke liye: Ctrl+C');
  console.log('========================================');
});
