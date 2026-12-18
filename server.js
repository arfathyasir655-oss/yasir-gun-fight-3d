// Yasir Gun Fight 3D - Server (koi npm install nahi chahiye, sirf Node.js)
// Chalao: node server.js   phir browser me http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg' };

// Arena boxes [x,z,w,d,h] - client me bhi yahi hain
const BOXES = [
  [0,0,6,6,3],[-14,-14,5,5,4],[14,-14,5,5,4],[-14,14,5,5,4],[14,14,5,5,4],
  [0,-22,10,3,2.5],[0,22,10,3,2.5],[-22,0,3,10,2.5],[22,0,3,10,2.5],
  [-8,8,3,3,1.6],[8,-8,3,3,1.6],[-8,-8,3,3,1.6],[8,8,3,3,1.6]
];
const SPAWNS = [[-26,-26],[26,-26],[-26,26],[26,26],[0,-28],[0,28],[-28,0],[28,0]];
const COLORS = [0xff4757,0x1e90ff,0x2ed573,0xffa502,0xeccc68,0xff6b81,0x7bed9f,0x70a1ff,0x5352ed,0xff7f50];

const server = http.createServer((req,res)=>{
  let url = req.url.split('?')[0];
  if(url==='/') url='/index.html';
  const file = path.join(PUBLIC, path.normalize(url));
  if(!file.startsWith(PUBLIC)){ res.writeHead(403); return res.end(); }
  fs.readFile(file,(e,data)=>{
    if(e){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});
    res.end(data);
  });
});

// ---- WebSocket (pure Node, no library) ----
function acceptKey(key){
  return crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function sendFrame(sock, text){
  const data = Buffer.from(text);
  let header;
  if(data.length<126){ header=Buffer.from([0x81,data.length]); }
  else if(data.length<65536){ header=Buffer.alloc(4); header[0]=0x81; header[1]=126; header.writeUInt16BE(data.length,2); }
  else { header=Buffer.alloc(10); header[0]=0x81; header[1]=127; header.writeBigUInt64BE(BigInt(data.length),2); }
  try{ sock.write(Buffer.concat([header,data])); }catch(e){}
}
const players = new Map(); // id -> {id,name,color,x,y,z,yaw,pitch,hp,kills,deaths,alive,sock}
let nextId = 1;

function broadcast(obj, exceptId){
  const s = JSON.stringify(obj);
  for(const p of players.values()) if(p.id!==exceptId) sendFrame(p.sock,s);
}
function publicPlayer(p){ return {id:p.id,name:p.name,color:p.color,x:p.x,y:p.y,z:p.z,yaw:p.yaw,hp:p.hp,kills:p.kills,deaths:p.deaths,alive:p.alive}; }
function scoreboard(){ return [...players.values()].map(p=>({id:p.id,name:p.name,kills:p.kills,deaths:p.deaths})).sort((a,b)=>b.kills-a.kills); }

function rayBox(o,d,b){ // slab test, returns t or Infinity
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

function handleMessage(p, msg){
  let m; try{ m=JSON.parse(msg); }catch(e){ return; }
  if(m.t==='join'){
    p.name = String(m.name||'Player').slice(0,16) || 'Player';
    const s = SPAWNS[(p.id-1)%SPAWNS.length];
    p.x=s[0]; p.z=s[1]; p.y=0;
    sendFrame(p.sock, JSON.stringify({t:'welcome',id:p.id,players:[...players.values()].map(publicPlayer),scores:scoreboard()}));
    broadcast({t:'join',player:publicPlayer(p),scores:scoreboard()}, p.id);
    console.log('JOIN:',p.name,'('+players.size+' players)');
  }
  else if(m.t==='move' && p.alive){
    p.x=Math.max(-31,Math.min(31,+m.x||0)); p.z=Math.max(-31,Math.min(31,+m.z||0));
    p.y=Math.max(0,Math.min(6,+m.y||0)); p.yaw=+m.yaw||0;
    broadcast({t:'move',id:p.id,x:p.x,y:p.y,z:p.z,yaw:p.yaw}, p.id);
  }
  else if(m.t==='shoot' && p.alive){
    const o=[p.x,p.y+1.6,p.z];
    let d=[+m.dx||0,+m.dy||0,+m.dz||0];
    const len=Math.hypot(...d)||1; d=d.map(v=>v/len);
    broadcast({t:'shot',id:p.id,from:o,dir:d}, p.id);
    // sabse qareeb box
    let boxT=Infinity; for(const b of BOXES) boxT=Math.min(boxT,rayBox(o,d,b));
    // sabse qareeb player (sphere center y+1, r=0.65; head y+1.65 r=0.35)
    let best=null,bestT=Infinity,head=false;
    for(const q of players.values()){
      if(q.id===p.id||!q.alive) continue;
      for(const [cy,r,isHead] of [[q.y+1.0,0.65,false],[q.y+1.65,0.35,true]]){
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
      const dmg = head?50:25;
      best.hp-=dmg;
      sendFrame(p.sock, JSON.stringify({t:'hit',target:best.id,head}));
      if(best.hp<=0){
        best.hp=0; best.alive=false; best.deaths++; p.kills++;
        broadcast({t:'kill',killer:p.name,victim:best.name,victimId:best.id,head,scores:scoreboard()});
        console.log('KILL:',p.name,'->',best.name,head?'(HEADSHOT)':'');
        setTimeout(()=>{
          if(!players.has(best.id)) return;
          const s=SPAWNS[Math.floor(Math.random()*SPAWNS.length)];
          best.x=s[0]; best.z=s[1]; best.y=0; best.hp=100; best.alive=true;
          broadcast({t:'respawn',player:publicPlayer(best)});
        },3000);
      } else {
        broadcast({t:'hp',id:best.id,hp:best.hp});
      }
    }
  }
  else if(m.t==='chat'){
    broadcast({t:'chat',name:p.name,text:String(m.text||'').slice(0,120)});
  }
}

server.on('upgrade',(req,sock)=>{
  const key=req.headers['sec-websocket-key'];
  if(!key){ sock.destroy(); return; }
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+acceptKey(key)+'\r\n\r\n');
  const id=nextId++;
  const p={id,name:'Player'+id,color:COLORS[(id-1)%COLORS.length],x:0,y:0,z:0,yaw:0,hp:100,kills:0,deaths:0,alive:true,sock};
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
      if(op===9){ // ping -> pong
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
    if(players.delete(id)){ broadcast({t:'leave',id,scores:scoreboard()}); console.log('LEAVE:',p.name); }
  };
  sock.on('close',cleanup); sock.on('error',cleanup);
});

server.listen(PORT,'0.0.0.0',()=>{
  console.log('========================================');
  console.log('  YASIR GUN FIGHT 3D - Server chal raha hai!');
  console.log('========================================');
  console.log('  Apne PC par khelo:  http://localhost:'+PORT);
  const nets=os.networkInterfaces();
  for(const name in nets) for(const n of nets[name])
    if(n.family==='IPv4'&&!n.internal)
      console.log('  Dost (same WiFi):    http://'+n.address+':'+PORT);
  console.log('  Band karne ke liye: Ctrl+C');
  console.log('========================================');
});
