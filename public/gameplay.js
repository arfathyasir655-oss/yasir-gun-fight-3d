// ============================================================================
// Yasir Gun Fight 3D v3 - GAMEPLAY module (Worker 2)
// Ek hi file, dono jagah chalti hai:
//   Server:  const { createServerGameplay, WEAPONS_V3 } = require('./gameplay');
//   Client:  <script src="gameplay.js"></script>  ->  window.YasirGameplay
// Features: jeep+bike drive, parachute spawn, airdrop, grenades,
//           SMG/shotgun/AK, crouch, medkit heal timer (3s), kill rewards.
// Integration ke exact diffs gameplay-notes.md me hain. v2 source edit NAHI kiya.
// ============================================================================
'use strict';

// ---------------------------------------------------------------------------
// SHARED constants (server + client dono yahi table use karte hain)
// body/head = server damage, rate = ms between shots (client + server dono),
// max = magazine, spread/kick/len = client viewmodel+feel, pellets = server.
// ---------------------------------------------------------------------------
// v3.1 balance (Musa feedback): headshot ab sach me khatarnak hai.
// Rifle/AK/Sniper/Pistol headshot = 100+ (instant kill at full 100 HP),
// rifle body 34 = 3 shots, AK body 40 = 3 shots, SMG 20 = 5 shots,
// shotgun close range 8 pellets x 18 = 144 max (one-shot close).
const WEAPONS_V3 = {
  rifle:   { label:'RIFLE 🔫',   body:34, head:120, rate:110,  max:30, spread:.010, kick:.030, len:.82, reloadMs:1300, pellets:1, pelletSpread:0 },
  pistol:  { label:'PISTOL',     body:34, head:100, rate:280,  max:12, spread:.014, kick:.038, len:.46, reloadMs:1100, pellets:1, pelletSpread:0 },
  sniper:  { label:'SNIPER 🎯',  body:85, head:200, rate:1400, max:5,  spread:.002, kick:.110, len:1.18, reloadMs:1900, pellets:1, pelletSpread:0 },
  smg:     { label:'SMG ⚡',     body:20, head:50,  rate:75,   max:40, spread:.020, kick:.018, len:.64, reloadMs:1600, pellets:1, pelletSpread:0 },
  shotgun: { label:'SHOTGUN 💥', body:18, head:25,  rate:900,  max:6,  spread:.040, kick:.130, len:1.0, reloadMs:2600, pellets:8, pelletSpread:.055 },
  ak:      { label:'AK-47 🔥',   body:40, head:120, rate:130,  max:30, spread:.016, kick:.045, len:.92, reloadMs:1800, pellets:1, pelletSpread:0 }
};
const WORDER_V3 = ['rifle','pistol','sniper','smg','shotgun','ak']; // keys 1-6

const VEHICLE_TYPES = {
  jeep: { label:'Jeep 🚗', maxSpeed:26, reverse:9,  accel:15, brake:26, turn:1.55, radius:1.7, hp:220, runOverDmg:38, runOverR:2.3 },
  bike: { label:'Bike 🏍️', maxSpeed:34, reverse:7,  accel:20, brake:30, turn:2.05, radius:0.95, hp:110, runOverDmg:26, runOverR:1.6 }
};
// Sadak par khade hain (roads: x=0, z=0, x=34, z=-34), buildings se door.
// v3 integration: map.js VEHICLE_SPAWNS (320 map) mapped to jeep/bike stats
const VEHICLE_SPAWNS = [
  { id:'veh1',  type:'jeep', name:'City Car 🚗',       x:-68,  z:-58,  yaw:0 },
  { id:'veh2',  type:'jeep', name:'Plaza Car 🚗',      x:-16,  z:-14,  yaw:Math.PI },
  { id:'veh3',  type:'jeep', name:'Hospital Van 🚐',   x:-58,  z:-68,  yaw:-Math.PI/2 },
  { id:'veh4',  type:'jeep', name:'Petrol Pump Car 🚗',x:-33,  z:6,    yaw:Math.PI/2 },
  { id:'veh5',  type:'jeep', name:'Village Buggy 🛻',  x:-106, z:92,   yaw:Math.PI/2 },
  { id:'veh6',  type:'jeep', name:'Army Truck 🚚',     x:108,  z:-44,  yaw:0 },
  { id:'veh7',  type:'jeep', name:'Farm Buggy 🛻',     x:112,  z:98,   yaw:-Math.PI/2 },
  { id:'veh8',  type:'bike', name:'Bridge Bike 🏍️',    x:82,   z:4,    yaw:-Math.PI/2 },
  { id:'veh9',  type:'jeep', name:'North Road Car 🚗', x:20,   z:-130, yaw:-Math.PI/2 },
  { id:'veh10', type:'bike', name:'South Road Bike 🏍️',x:-20,  z:124,  yaw:Math.PI/2 }
];

const GP_CONST = {
  CHUTE_HEIGHT: 60,        // spawn/respawn par itni unchai se giroge
  CHUTE_FALL: 9,           // canopy ke saath terminal velocity (m/s)
  CHUTE_DIVE_FALL: 17,     // Shift dabane par tez dive
  CHUTE_STEER: 7.5,        // hawa me WASD steering speed
  AIRDROP_FIRST_MS: 45000, // pehla airdrop 45s baad
  AIRDROP_EVERY_MS: 90000, // phir har ~90s
  AIRDROP_FALL: 6,         // crate girne ki speed
  AIRDROP_EXPIRE_MS: 60000,// zameen par pada crate 60s me gayab
  GRENADE_START: 2, GRENADE_MAX: 5,
  GRENADE_FUSE_MS: 2200, GRENADE_RADIUS: 7, GRENADE_DMG_MAX: 85, GRENADE_DMG_MIN: 15,
  MEDKIT_START: 1, MEDKIT_MAX: 3, HEAL_MS: 3000, HEAL_AMOUNT: 60,
  KILL_HEAL: 25,           // kill reward: +25 HP, ammo full, +1 grenade
  BUFF_MS: 30000, BUFF_MULT: 1.6, // airdrop "Power Mode" damage x1.6, 30s
  CROUCH_SPEED_MULT: 0.45, HEAL_SPEED_MULT: 0.35
};

// ===========================================================================
// SERVER side
// deps = { players, broadcast, sendFrame, killPlayer, doShoot, collide,
//          BOXES, BOUND, getZone:()=>zone, rayBox (optional) }
// ===========================================================================
function createServerGameplay(deps){
  const { players, broadcast, sendFrame, killPlayer, doShoot, collide, BOXES, BOUND } = deps;
  const getZone = deps.getZone || (()=>({x:0,z:0,r:70}));
  const now = ()=>Date.now();
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

  const vehicles = VEHICLE_SPAWNS.map(s=>({ ...s, sx:s.x, sz:s.z, syaw:s.yaw,
    speed:0, driverId:null, hp:VEHICLE_TYPES[s.type].hp, dead:false, respawnAt:0 }));
  const vehById = id=>vehicles.find(v=>v.id===id);
  const publicVehicle = v=>({ id:v.id, type:v.type, x:v.x, z:v.z, yaw:v.yaw,
    speed:v.speed, driverId:v.driverId, hp:v.hp, dead:v.dead, name:v.name||null });

  let airdrop = null;                       // {id,x,y,z,landed,landedAt}
  let nextAirdropAt = now() + GP_CONST.AIRDROP_FIRST_MS;
  let airdropSeq = 0;
  const publicAirdrop = ()=> airdrop ? { id:airdrop.id, x:airdrop.x, y:airdrop.y,
    z:airdrop.z, landed:airdrop.landed, fallSpeed:GP_CONST.AIRDROP_FALL,
    landY: deps.groundHeight?deps.groundHeight(airdrop.x,airdrop.z):0 } : null;

  const grenades = []; // {ownerId,x,y,z,vx,vy,vz,fuseAt}

  function send(p,obj){ if(p && !p.isBot) sendFrame(p.sock, JSON.stringify(obj)); }
  function sendInv(p){ send(p,{ t:'inv', grenades:p.grenades, medkits:p.medkits }); }
  function broadcastVeh(v,exceptId){ broadcast({ t:'vehUpdate', v:publicVehicle(v) }, exceptId); }
  function broadcastMove(p,exceptId){
    broadcast({ t:'move', id:p.id, x:p.x, y:p.y, z:p.z, yaw:p.yaw,
      crouch:!!p.crouch, chute:!!p.parachuting, inVeh:p.inVeh||null }, exceptId);
  }

  // ---- spawn / parachute ---------------------------------------------------
  function chuteSpawn(p){
    const z = getZone();
    const ang = Math.random()*Math.PI*2;
    const rad = Math.sqrt(Math.random()) * Math.min(z.r*0.8, 135);
    p.x = clamp(z.x + Math.cos(ang)*rad, -BOUND+4, BOUND-4);
    p.z = clamp(z.z + Math.sin(ang)*rad, -BOUND+4, BOUND-4);
    [p.x,p.z] = collide(p.x,p.z);          // building ke andar na giro
    p.y = GP_CONST.CHUTE_HEIGHT;
    p.parachuting = true; p.crouch = false; p.inVeh = null; p.healUntil = 0;
  }
  // join handler me ground-spawn ki jagah ye call karo (sirf real players)
  function onJoin(p){
    p.grenades = GP_CONST.GRENADE_START;
    p.medkits  = GP_CONST.MEDKIT_START;
    p.buffUntil = 0; p.lastGrenade = 0; p.lastRunOver = 0;
    chuteSpawn(p);
  }
  // killPlayer ke respawn setTimeout me ye call karo; true = human (chute),
  // false = bot (purana ground spawn hi rakho)
  function onRespawn(p){
    if(p.isBot) return false;
    p.hp = 100; p.alive = true;
    p.grenades = Math.max(p.grenades||0, 1);
    p.medkits  = Math.max(p.medkits||0, 1);
    chuteSpawn(p);
    return true;
  }
  function welcomeExtras(p){
    return { vehicles: vehicles.map(publicVehicle), airdrop: publicAirdrop(),
      me:{ grenades:p.grenades, medkits:p.medkits, chute:!!p.parachuting,
           chuteHeight:GP_CONST.CHUTE_HEIGHT } };
  }
  // publicPlayer(p) me spread karo: ...GP.publicExtras(p)
  function publicExtras(p){
    return { crouch:!!p.crouch, chute:!!p.parachuting, inVeh:p.inVeh||null };
  }
  // doShoot ke hit-sphere loop me: for(const [cy,r,isHead] of GP.hitSpheres(q))
  function hitSpheres(q){
    if(q.crouch) return [[q.y+0.72,0.70,false],[q.y+1.18,0.42,true]];
    return [[q.y+1.0,0.74,false],[q.y+1.68,0.44,true]]; // v3.1 bada hitbox
  }
  // doShoot me: const dmg = (head?w.head:w.body) * GP.damageMultiplier(p);
  function damageMultiplier(p){ return (p.buffUntil && now()<p.buffUntil) ? GP_CONST.BUFF_MULT : 1; }

  // ---- movement extras (move handler ke andar call karo) -------------------
  // return false = ye move ignore karo (gaadi chala raha hai, vehMove ayega)
  function onMove(p,m){
    if(p.inVeh) return false;
    const gy = deps.groundHeightAt ? deps.groundHeightAt(+m.x||p.x, +m.z||p.z, +m.y||0)
             : (deps.groundHeight ? deps.groundHeight(+m.x||p.x, +m.z||p.z) : 0);
    if(p.parachuting && (+m.y||0) <= gy + 0.15){
      p.parachuting = false;
      broadcast({ t:'landed', id:p.id });
    }
    p.crouch = !!m.crouch && !p.parachuting;
    return true;
  }

  // ---- shooting (shotgun pellets + naye weapons + heal cancel) -------------
  // shoot handler me: if(GP.handleShoot(p,m)) return;  (purana code fallback)
  function handleShoot(p,m){
    const w = WEAPONS_V3[m.w];
    if(!w) return false;                       // unknown weapon -> purana rasta
    if(p.inVeh || p.parachuting) return true;  // gaadi/chute me goli band
    if(p.healUntil){ p.healUntil = 0; send(p,{ t:'healCancelled', reason:'shoot' }); }
    const t = now();
    // v3.1 BUG FIX: bots-server checkShoot pehle hi rate check karke
    // p.lastShot=now set kar deta hai; yahan dobara wahi check lagane se
    // HAR player shot cancel ho jata tha (goli lagti hi nahi thi!).
    // Rate ka ek hi malik checkShoot hai, yahan dobara check nahi.
    p.lastShot = t;
    let d = [+m.dx||0, +m.dy||0, +m.dz||0];
    const len = Math.hypot(...d)||1; d = d.map(v=>v/len);
    for(let i=0;i<w.pellets;i++){
      const pd = w.pellets>1
        ? d.map(v=>v + (Math.random()*2-1)*w.pelletSpread)
        : d;
      doShoot(p, pd, m.w);   // har pellet ka alag tracer + hit check (server)
    }
    return true;
  }

  // ---- pickups: med = medkit item (instant heal nahi), ammo = +1 grenade bhi
  // return 'consumed' | 'full' ; caller active=false + broadcast + timer kare
  function tryPickup(p,pk){
    if(pk.type==='med'){
      if((p.medkits||0) >= GP_CONST.MEDKIT_MAX){ send(p,{ t:'feedMsg', text:'💊 Medkit full hai (3) — pehle H se use karo' }); return 'full'; }
      p.medkits = (p.medkits||0)+1;
    } else {
      p.grenades = Math.min(GP_CONST.GRENADE_MAX,(p.grenades||0)+1);
    }
    send(p,{ t:'pickupGot', id:pk.id, type:pk.type, grenades:p.grenades, medkits:p.medkits });
    return 'consumed';
  }

  // ---- healing (3 second channel, server authoritative) --------------------
  function healStart(p){
    if(!p.alive || p.inVeh || p.parachuting) return;
    if(p.healUntil) return;
    if((p.medkits||0) <= 0){ send(p,{ t:'feedMsg', text:'💊 Medkit nahi hai! Safed wala box uthao' }); return; }
    if(p.hp >= 100){ send(p,{ t:'feedMsg', text:'❤️ HP full hai, heal ki zaroorat nahi' }); return; }
    p.healUntil = now() + GP_CONST.HEAL_MS;
    send(p,{ t:'healOk', ms:GP_CONST.HEAL_MS });
  }
  function healCancel(p,reason){
    if(!p.healUntil) return;
    p.healUntil = 0;
    send(p,{ t:'healCancelled', reason:reason||'cancel' });
  }

  // ---- kill rewards + death cleanup ----------------------------------------
  // killPlayer ke andar kills++ ke baad: GP.onKill(killer, victim);
  function onKill(killer, victim){
    victim.healUntil = 0; victim.crouch = false;
    if(victim.inVeh) releaseVehicle(victim, true);
    if(killer && killer!==victim && killer.alive){
      killer.hp = Math.min(100, killer.hp + GP_CONST.KILL_HEAL);
      killer.grenades = Math.min(GP_CONST.GRENADE_MAX,(killer.grenades||0)+1);
      broadcast({ t:'hp', id:killer.id, hp:killer.hp });
      send(killer,{ t:'reward', kind:'kill', hp:killer.hp,
        grenades:killer.grenades, medkits:killer.medkits, ammoFull:true });
    }
  }
  function onLeave(p){ if(p.inVeh) releaseVehicle(p,true); p.healUntil=0; }

  // ---- vehicles -------------------------------------------------------------
  function releaseVehicle(p, silent){
    const v = vehById(p.inVeh);
    p.inVeh = null;
    if(v && v.driverId===p.id){
      v.driverId = null; v.speed = 0;
      if(!silent) broadcastVeh(v);
      else broadcastVeh(v);
    }
    return v;
  }
  function vehEnter(p,id){
    const v = vehById(id);
    if(!v || v.dead || !p.alive || p.parachuting || p.inVeh) return;
    if(v.driverId){ send(p,{ t:'vehDenied', reason:'occupied' }); return; }
    if(Math.hypot(p.x-v.x, p.z-v.z) > 5.5){ send(p,{ t:'vehDenied', reason:'far' }); return; }
    healCancel(p,'vehicle');
    v.driverId = p.id; p.inVeh = v.id; p.crouch = false;
    p.x = v.x; p.z = v.z; p.y = deps.groundHeight?deps.groundHeight(v.x,v.z):0; p.yaw = v.yaw;
    send(p,{ t:'vehEnterOk', v:publicVehicle(v) });
    broadcastVeh(v, p.id);
    broadcastMove(p, p.id);
  }
  function vehExit(p){
    const v = vehById(p.inVeh);
    if(!v){ p.inVeh=null; return; }
    // gaadi ke side me utro (perpendicular), building me ghusne se bachao
    const side = Math.random()<0.5 ? 1 : -1;
    let x = v.x + Math.cos(v.yaw)*2.4*side;
    let z = v.z - Math.sin(v.yaw)*2.4*side;
    [x,z] = collide(x,z);
    releaseVehicle(p);
    p.x = x; p.z = z; p.y = deps.groundHeight?deps.groundHeight(x,z):0;
    send(p,{ t:'vehExitOk', x:p.x, z:p.z, y:p.y });
    broadcastMove(p, p.id);
  }
  function vehMove(p,m){
    const v = vehById(p.inVeh);
    if(!v || v.driverId!==p.id || !p.alive) return;
    let x = clamp(+m.x||v.x,-BOUND,BOUND), z = clamp(+m.z||v.z,-BOUND,BOUND);
    // anti-teleport: ek message me 4m se zyada jump clamp karo (20 msg/s)
    const dx=x-v.x, dz=z-v.z, dist=Math.hypot(dx,dz);
    if(dist>4){ x=v.x+dx/dist*4; z=v.z+dz/dist*4; }
    v.x=x; v.z=z; v.yaw=+m.yaw||0;
    v.speed = clamp(+m.speed||0, -VEHICLE_TYPES[v.type].reverse-2, VEHICLE_TYPES[v.type].maxSpeed+2);
    p.x=v.x; p.z=v.z; p.y=deps.groundHeight?deps.groundHeight(v.x,v.z):0; p.yaw=v.yaw;
    broadcastVeh(v, p.id);
    broadcastMove(p, p.id);
    // run-over: tez gaadi se takkar = damage (1s cooldown per victim)
    const T = VEHICLE_TYPES[v.type];
    if(Math.abs(v.speed) > 8 && (!deps.canFight || deps.canFight())){
      for(const q of players.values()){
        if(q.id===p.id || !q.alive || !q.name || q.inVeh || q.parachuting) continue;
        if(deps.canDamage && !deps.canDamage(p,q)) continue; // squad: team-mate ko nahi
        if(now()-(q.lastRunOver||0) < 1000) continue;
        if(Math.hypot(q.x-v.x,q.z-v.z) < T.runOverR){
          q.lastRunOver = now();
          q.hp -= T.runOverDmg;
          send(q,{ t:'hurt', from:p.name });
          send(p,{ t:'hit', target:q.id, head:false, dmg:T.runOverDmg });
          if(q.hp<=0) killPlayer(p,q,false,'vehicle');
          else broadcast({ t:'hp', id:q.id, hp:q.hp });
        }
      }
    }
  }
  function damageVehicle(v,dmg,attacker){
    if(v.dead) return;
    v.hp -= dmg;
    if(v.hp > 0){ broadcastVeh(v); return; }
    // gaadi phat gayi!
    v.dead = true; v.hp = 0; v.speed = 0; v.respawnAt = now()+20000;
    broadcast({ t:'explosion', x:v.x, y:0.8, z:v.z, big:true });
    const driver = v.driverId ? players.get(v.driverId) : null;
    if(driver){
      releaseVehicle(driver);
      driver.x = v.x+2.6; driver.z = v.z; [driver.x,driver.z]=collide(driver.x,driver.z);
      driver.hp -= 50;
      send(driver,{ t:'hurt', from:'💥 Gaadi blast' });
      broadcastMove(driver, driver.id);
      driver.y = deps.groundHeight?deps.groundHeight(driver.x,driver.z):0;
      send(driver,{ t:'vehExitOk', x:driver.x, z:driver.z, y:driver.y, exploded:true });
      if(driver.hp<=0) killPlayer(attacker&&attacker!==driver?attacker:null, driver, false, 'vehicle');
      else broadcast({ t:'hp', id:driver.id, hp:driver.hp });
    }
    broadcastVeh(v);
  }

  // ---- grenades (server simulated, AoE) -------------------------------------
  function throwGrenade(p,m){
    if(deps.canFight && !deps.canFight()) return;
    if(!p.alive || p.inVeh || p.parachuting) return;
    if((p.grenades||0) <= 0){ send(p,{ t:'feedMsg', text:'💣 Grenade khatam! Ammo box ya kill se milega' }); return; }
    if(now()-(p.lastGrenade||0) < 800) return;
    p.lastGrenade = now();
    healCancel(p,'grenade');
    p.grenades--;
    let d=[+m.dx||0, clamp(+m.dy||0,-0.25,1), +m.dz||0];
    const len=Math.hypot(...d)||1; d=d.map(v=>v/len);
    const g={ ownerId:p.id, x:p.x, y:p.y+1.6, z:p.z,
      vx:d[0]*22, vy:d[1]*22+5, vz:d[2]*22, fuseAt:now()+GP_CONST.GRENADE_FUSE_MS };
    grenades.push(g);
    broadcast({ t:'grenadeThrow', id:p.id, from:[g.x,g.y,g.z],
      vel:[g.vx,g.vy,g.vz], fuseMs:GP_CONST.GRENADE_FUSE_MS });
    sendInv(p);
  }
  function explodeGrenade(g){
    broadcast({ t:'explosion', x:g.x, y:g.y, z:g.z, big:false });
    const owner = players.get(g.ownerId) || null;
    const R = GP_CONST.GRENADE_RADIUS;
    for(const q of [...players.values()]){
      if(!q.alive || !q.name) continue;
      if(owner && q!==owner && deps.canDamage && !deps.canDamage(owner,q)) continue;
      const dist = Math.hypot(q.x-g.x, (q.y+1)-g.y, q.z-g.z);
      if(dist > R) continue;
      let dmg = GP_CONST.GRENADE_DMG_MIN +
        (GP_CONST.GRENADE_DMG_MAX-GP_CONST.GRENADE_DMG_MIN) * (1 - dist/R);
      // building beech me ho to aadha damage
      if(deps.rayBox && dist>0.5){
        const o=[g.x,g.y,g.z];
        const d=[(q.x-g.x)/dist, ((q.y+1)-g.y)/dist, (q.z-g.z)/dist];
        let boxT=Infinity;
        for(const b of BOXES) if(b[4]>2) boxT=Math.min(boxT, deps.rayBox(o,d,b));
        if(boxT < dist) dmg *= 0.5;
      }
      dmg = Math.round(dmg);
      q.hp -= dmg;
      send(q,{ t:'hurt', from: owner?owner.name:'💣 Grenade' });
      if(owner && owner!==q) send(owner,{ t:'hit', target:q.id, head:false, dmg });
      if(q.hp<=0) killPlayer(owner && owner!==q ? owner : null, q, false, 'grenade');
      else broadcast({ t:'hp', id:q.id, hp:q.hp });
    }
    for(const v of vehicles){
      if(v.dead) continue;
      const dist = Math.hypot(v.x-g.x, v.z-g.z);
      if(dist < R+1) damageVehicle(v, Math.round(70*(1-dist/(R+1)))+10, owner);
    }
  }
  function stepGrenades(dt){
    for(let i=grenades.length-1;i>=0;i--){
      const g=grenades[i];
      g.vy -= 18*dt;
      g.x += g.vx*dt; g.y += g.vy*dt; g.z += g.vz*dt;
      // zameen / crate / building ki chhat par bounce
      let floor=(deps.groundHeight?deps.groundHeight(g.x,g.z):0)+0.18;
      for(const b of BOXES)
        if(Math.abs(g.x-b[0])<=b[2]/2 && Math.abs(g.z-b[1])<=b[3]/2 && g.y>=b[4]-0.4 && (b[5]||0)<=g.y+0.4)
          floor=Math.max(floor,b[4]+0.18);
      if(g.y<floor && g.vy<0){
        g.y=floor; g.vy*=-0.45; g.vx*=0.7; g.vz*=0.7;
        if(Math.abs(g.vy)<1.4){ g.vy=0; g.vx*=0.82; g.vz*=0.82; } // ludhakna
      }
      // deewar se takkar: bahar dhakelo + velocity palto
      for(const b of BOXES){
        if(b[4]<=1.4 || (b[5]||0)>=g.y+0.2) continue; // bridge/canopy ke neeche se guzar sakta hai
        const hw=b[2]/2+0.18, hd=b[3]/2+0.18;
        if(Math.abs(g.x-b[0])<hw && Math.abs(g.z-b[1])<hd && g.y<b[4]){
          const px=hw-Math.abs(g.x-b[0]), pz=hd-Math.abs(g.z-b[1]);
          if(px<pz){ g.x=b[0]+Math.sign(g.x-b[0]||1)*hw; g.vx*=-0.45; }
          else     { g.z=b[1]+Math.sign(g.z-b[1]||1)*hd; g.vz*=-0.45; }
        }
      }
      g.x=clamp(g.x,-BOUND,BOUND); g.z=clamp(g.z,-BOUND,BOUND);
      if(now()>=g.fuseAt){ grenades.splice(i,1); explodeGrenade(g); }
    }
  }

  // ---- airdrop (best loot: full HP/ammo, +3 grenade, +1 medkit, Power Mode) -
  function spawnAirdrop(){
    const z=getZone();
    const ang=Math.random()*Math.PI*2;
    const rad=Math.sqrt(Math.random())*Math.min(z.r*0.75,120);
    let x=clamp(z.x+Math.cos(ang)*rad,-BOUND+5,BOUND-5);
    let z2=clamp(z.z+Math.sin(ang)*rad,-BOUND+5,BOUND-5);
    [x,z2]=collide(x,z2);
    airdrop={ id:++airdropSeq, x, y:55, z:z2, landed:false, landedAt:0 };
    broadcast({ t:'airdropSpawn', drop:publicAirdrop() });
    console.log('AIRDROP:', Math.round(x), Math.round(z2));
  }
  function airdropLoot(p,id){
    if(!airdrop || airdrop.id!==id || !airdrop.landed || !p.alive || p.inVeh) return;
    if(Math.hypot(p.x-airdrop.x,p.z-airdrop.z) > 4) return;
    if(Math.abs((p.y||0)-airdrop.y) > 4.5) return;
    const dropId=airdrop.id; airdrop=null;
    nextAirdropAt = now() + GP_CONST.AIRDROP_EVERY_MS;
    p.hp=100;
    p.grenades=Math.min(GP_CONST.GRENADE_MAX,(p.grenades||0)+3);
    p.medkits =Math.min(GP_CONST.MEDKIT_MAX,(p.medkits||0)+1);
    p.buffUntil = now() + GP_CONST.BUFF_MS;
    broadcast({ t:'hp', id:p.id, hp:p.hp });
    broadcast({ t:'airdropTaken', id:dropId, by:p.name });
    send(p,{ t:'reward', kind:'airdrop', hp:p.hp, grenades:p.grenades,
      medkits:p.medkits, ammoFull:true, buffMs:GP_CONST.BUFF_MS });
  }

  // ---- tick (khud 20x/sec chalta hai; deps.noAutoTick se band kar sakte ho) -
  function tick(dt){
    stepGrenades(dt);
    const t=now();
    // heal complete
    for(const p of players.values()){
      if(p.healUntil && t>=p.healUntil){
        p.healUntil=0;
        if(p.alive && (p.medkits||0)>0){
          p.medkits--;
          p.hp=Math.min(100,p.hp+GP_CONST.HEAL_AMOUNT);
          broadcast({ t:'hp', id:p.id, hp:p.hp });
          send(p,{ t:'healDone', hp:p.hp, medkits:p.medkits, grenades:p.grenades });
        }
      }
    }
    // airdrop schedule / girna / expire
    if(!airdrop && t>=nextAirdropAt) spawnAirdrop();
    if(airdrop && !airdrop.landed){
      airdrop.y -= GP_CONST.AIRDROP_FALL*dt;
      const gy=deps.groundHeight?deps.groundHeight(airdrop.x,airdrop.z):0;
      if(airdrop.y<=gy){ airdrop.y=gy; airdrop.landed=true; airdrop.landedAt=t;
        broadcast({ t:'airdropLanded', id:airdrop.id, x:airdrop.x, y:airdrop.y, z:airdrop.z }); }
    } else if(airdrop && t-airdrop.landedAt > GP_CONST.AIRDROP_EXPIRE_MS){
      broadcast({ t:'airdropGone', id:airdrop.id });
      airdrop=null; nextAirdropAt=t+GP_CONST.AIRDROP_EVERY_MS;
    }
    // gaadi respawn
    for(const v of vehicles){
      if(v.dead && t>=v.respawnAt){
        v.dead=false; v.hp=VEHICLE_TYPES[v.type].hp;
        v.x=v.sx; v.z=v.sz; v.yaw=v.syaw; v.speed=0; v.driverId=null;
        broadcastVeh(v);
      }
    }
  }
  let timer=null;
  if(!deps.noAutoTick) timer=setInterval(()=>tick(0.05),50);

  // ---- message router: handleMessage ke shuru me if(GP.handleMessage(p,m)) return;
  function handleMessage(p,m){
    if(!p.name) return false;
    switch(m.t){
      case 'vehEnter': vehEnter(p,m.id); return true;
      case 'vehExit':  vehExit(p); return true;
      case 'vehMove':  vehMove(p,m); return true;
      case 'grenade':  throwGrenade(p,m); return true;
      case 'healStart': healStart(p); return true;
      case 'healCancel': healCancel(p,'manual'); return true;
      case 'airdropLoot': airdropLoot(p,m.id); return true;
      default: return false;
    }
  }

  function resetAirdropTimer(){
    if(airdrop){ broadcast({ t:'airdropGone', id:airdrop.id }); airdrop=null; }
    nextAirdropAt = now() + GP_CONST.AIRDROP_FIRST_MS;
  }
  return { handleMessage, handleShoot, onJoin, onRespawn, onLeave, onKill, resetAirdropTimer,
    onMove, tryPickup, welcomeExtras, publicExtras, hitSpheres,
    damageMultiplier, tick, stop:()=>{ if(timer)clearInterval(timer); },
    vehicles, WEAPONS:WEAPONS_V3 };
}

// ===========================================================================
// CLIENT side
// deps = { THREE, scene, camera, keys, joyVec, others, pickupMeshes, isTouch,
//   getState:()=>({px,py,pz,yaw,pitch,vy,onGround,alive,playing,weapon,hp,ads}),
//   setState:(partial)=>{...},   // px/py/pz/yaw/vy/onGround wapas likhne ke liye
//   send:(obj)=>{}, feed:(html)=>{}, setHp:(v)=>{}, setAmmo:()=>{},
//   ammo, refillAmmo:()=>{}, groundY:(x,z,y)=>n, sfx, beep, noiseBurst }
// Main loop me:  if(!GP.update(dt,elapsed)) stepPlayer(dt);
//                ...camera set karne ke BAAD GP.applyCamera(dt);
//                speed par GP.speedMultiplier(), tryShoot me GP.blocksShooting()
// ===========================================================================
function createClientGameplay(deps){
  const THREE=deps.THREE, scene=deps.scene, camera=deps.camera;
  const keys=deps.keys||{}, joyVec=deps.joyVec||{x:0,y:0,mag:0};
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const send=deps.send, feed=deps.feed||(()=>{});
  const BOUND=deps.BOUND||156;

  const state={
    driving:null,          // {id,type,speed,yaw}
    chute:{ active:false },
    crouch:false, eyeDrop:0,
    heal:{ active:false, startedAt:0, ms:GP_CONST.HEAL_MS },
    grenades:GP_CONST.GRENADE_START, medkits:GP_CONST.MEDKIT_START,
    buffUntil:0, shake:0, vehSendT:0, lootSendT:0
  };
  const vehicles=new Map();  // id -> {data,group,wheels,steerWheels,tx,tz,tyaw}
  let airdrop=null;          // {data,group,canopy,smoke,landed}
  const projectiles=[];      // grenade visuals
  const effects=[];          // explosion particles/flashes
  const touchDrive={gas:false,brake:false,left:false,right:false};

  // ---------- HUD elements (JS se bante hain, HTML edit nahi chahiye) -------
  const style=document.createElement('style');
  style.textContent=`
    #gp-prompt{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:25;
      background:rgba(0,0,0,.65);border:2px solid #ffd60a;color:#fff;font-weight:900;
      padding:9px 18px;border-radius:12px;font-size:16px;display:none;text-align:center;pointer-events:none}
    #gp-inv{position:fixed;right:16px;bottom:86px;z-index:20;font-size:17px;font-weight:900;
      text-shadow:0 2px 4px #000;text-align:right;pointer-events:none}
    #gp-heal{position:fixed;left:50%;bottom:150px;transform:translateX(-50%);z-index:25;width:min(300px,60vw);
      display:none;text-align:center;font-weight:900;text-shadow:0 1px 3px #000}
    #gp-healbar{height:14px;background:rgba(0,0,0,.55);border:2px solid #fff;border-radius:8px;overflow:hidden;margin-top:4px}
    #gp-healfill{height:100%;width:0;background:linear-gradient(90deg,#2ed573,#7bed9f)}
    #gp-buff{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:20;display:none;
      background:rgba(120,60,0,.75);border:2px solid #ffb703;color:#ffd60a;font-weight:900;
      padding:5px 16px;border-radius:20px;font-size:15px;pointer-events:none}
    .gpbtn{display:none;position:fixed;z-index:31;border-radius:50%;border:2px solid rgba(255,255,255,.75);
      background:rgba(0,0,0,.4);color:#fff;font-weight:900;align-items:center;justify-content:center;
      text-align:center;font-size:12px;width:58px;height:58px}
    @media (pointer:coarse){.gpbtn{display:flex}}
    #gp-bcrouch{left:16px;bottom:168px}#gp-bgren{left:84px;bottom:168px}#gp-bheal{left:152px;bottom:168px}
    #gp-benter{left:50%;bottom:140px;transform:translateX(-50%);width:auto;height:52px;border-radius:14px;
      padding:0 22px;font-size:16px;background:rgba(255,183,3,.75);color:#1a1000;display:none}
    @media (pointer:coarse){#gp-benter.on{display:flex}}
    .gpdrive{display:none!important}
    body.gp-driving .gpdrive{display:flex!important}
    body.gp-driving #joy,body.gp-driving #bfire,body.gp-driving #bjump,
    body.gp-driving #bads,body.gp-driving #bwep,body.gp-driving #breload,
    body.gp-driving #gp-bcrouch,body.gp-driving #gp-bgren,body.gp-driving #gp-bheal{display:none!important}
    #gp-dleft{left:22px;bottom:34px;width:76px;height:76px;font-size:26px}
    #gp-dright{left:116px;bottom:34px;width:76px;height:76px;font-size:26px}
    #gp-dgas{right:24px;bottom:118px;width:84px;height:84px;font-size:15px;background:rgba(46,213,115,.55)}
    #gp-dbrake{right:124px;bottom:30px;width:76px;height:76px;font-size:14px;background:rgba(255,60,60,.55)}`;
  document.head.appendChild(style);
  const mk=(id,html,cls)=>{const d=document.createElement('div');d.id=id;
    if(cls)d.className=cls; d.innerHTML=html; document.body.appendChild(d); return d;};
  const promptEl=mk('gp-prompt','');
  const invEl=mk('gp-inv','');
  const healEl=mk('gp-heal','💊 Heal ho raha hai... hilna mat!<div id="gp-healbar"><div id="gp-healfill"></div></div>');
  const healFill=healEl.querySelector('#gp-healfill');
  const buffEl=mk('gp-buff','');
  const enterBtn=mk('gp-benter','🚗 CHALAO','gpbtn');
  function refreshInv(){
    invEl.innerHTML='💣 x'+state.grenades+' &nbsp;💊 x'+state.medkits+
      (deps.isTouch?'':'<br><span style="font-size:12px;opacity:.85">G grenade · H heal · C crouch · F gaadi</span>');
  }
  refreshInv();
  function bindTouch(el,down,up){
    el.addEventListener('touchstart',e=>{e.preventDefault();e.stopPropagation();down();},{passive:false});
    if(up){ el.addEventListener('touchend',e=>{e.preventDefault();up();},{passive:false});
            el.addEventListener('touchcancel',()=>up()); }
  }
  bindTouch(mk('gp-bcrouch','🧎<br>CROUCH','gpbtn'),()=>toggleCrouch());
  bindTouch(mk('gp-bgren','💣<br>GRENADE','gpbtn'),()=>throwGrenade());
  bindTouch(mk('gp-bheal','💊<br>HEAL','gpbtn'),()=>startHeal());
  bindTouch(enterBtn,()=>toggleVehicle());
  bindTouch(mk('gp-dleft','◀','gpbtn gpdrive'),()=>touchDrive.left=true,()=>touchDrive.left=false);
  bindTouch(mk('gp-dright','▶','gpbtn gpdrive'),()=>touchDrive.right=true,()=>touchDrive.right=false);
  bindTouch(mk('gp-dgas','⬆<br>GAS','gpbtn gpdrive'),()=>touchDrive.gas=true,()=>touchDrive.gas=false);
  bindTouch(mk('gp-dbrake','⬇<br>BRAKE','gpbtn gpdrive'),()=>touchDrive.brake=true,()=>touchDrive.brake=false);

  // ---------- vehicle meshes (simple boxes/cylinders, Lambert) ---------------
  const mat=c=>new THREE.MeshLambertMaterial({color:c});
  function box(w,h,d,c,x,y,z,parent){const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat(c));
    m.position.set(x,y,z);m.castShadow=true;parent.add(m);return m;}
  function makeWheel(r,w){const g=new THREE.Group();
    const tyre=new THREE.Mesh(new THREE.CylinderGeometry(r,r,w,14),mat(0x1a1a1a));
    tyre.rotation.z=Math.PI/2;tyre.castShadow=true;g.add(tyre);
    const hub=new THREE.Mesh(new THREE.CylinderGeometry(r*.45,r*.45,w+.02,10),mat(0xcfd6dd));
    hub.rotation.z=Math.PI/2;g.add(hub);return g;}
  function buildVehicleMesh(type){
    const g=new THREE.Group(), wheels=[], steerWheels=[];
    if(type==='jeep'){
      box(1.9,.62,4.1,0x3f6212,0,.72,0,g);                 // body (army green)
      box(1.94,.3,1.1,0x365314,0,.98,-1.45,g);             // bonnet
      box(1.7,.72,1.9,0x2c2417,0,1.32,.45,g);              // cabin
      const glass=box(1.6,.55,.08,0x9fd8ff,0,1.42,-.55,g); glass.rotation.x=-.18;
      box(1.7,.1,2.0,0x1c1917,0,1.74,.45,g);               // roof
      box(2.0,.34,.18,0x22262b,0,.5,-2.12,g);              // bumper
      for(const sx of[-1,1]){
        const hl=new THREE.Mesh(new THREE.SphereGeometry(.13,10,8),
          new THREE.MeshBasicMaterial({color:0xfff6b0}));
        hl.position.set(sx*.68,.86,-2.08);g.add(hl);
        box(.16,.5,4.0,0x22262b,sx*1.0,.42,0,g);           // side steps
      }
      const spare=makeWheel(.42,.24);spare.position.set(0,1.0,2.18);spare.rotation.y=Math.PI/2;g.add(spare);
      for(const [x,z,steer] of [[-.95,-1.45,1],[.95,-1.45,1],[-.95,1.45,0],[.95,1.45,0]]){
        const pivot=new THREE.Group();pivot.position.set(x,.44,z);
        const w=makeWheel(.44,.32);pivot.add(w);g.add(pivot);
        wheels.push(w);if(steer)steerWheels.push(pivot);
      }
    } else { // bike
      box(.34,.42,1.7,0xb91c1c,0,.72,.05,g);               // tank+body (laal)
      box(.4,.16,.85,0x1c1917,0,.98,.55,g);                // seat
      box(.3,.5,.5,0x374151,0,.48,.1,g);                   // engine
      const fork=box(.09,1.0,.09,0x9aa3ab,0,.72,-.82,g);fork.rotation.x=.42;
      const bar=box(.72,.07,.07,0x22262b,0,1.16,-.62,g);   // handlebar
      const hl=new THREE.Mesh(new THREE.SphereGeometry(.12,10,8),
        new THREE.MeshBasicMaterial({color:0xfff6b0}));
      hl.position.set(0,.92,-.95);g.add(hl);
      const exh=new THREE.Mesh(new THREE.CylinderGeometry(.07,.07,.9,8),mat(0xcfd6dd));
      exh.rotation.x=Math.PI/2;exh.position.set(.24,.42,.55);g.add(exh);
      for(const [z,steer] of [[-.95,1],[.85,0]]){
        const pivot=new THREE.Group();pivot.position.set(0,.42,z);
        const w=makeWheel(.42,.16);pivot.add(w);g.add(pivot);
        wheels.push(w);if(steer)steerWheels.push(pivot);
      }
    }
    g.traverse(o=>{o.castShadow=true;});
    scene.add(g);
    return {group:g,wheels,steerWheels};
  }
  function upsertVehicle(v){
    let rec=vehicles.get(v.id);
    if(!rec){
      const built=buildVehicleMesh(v.type);
      rec={ data:v, group:built.group, wheels:built.wheels,
        steerWheels:built.steerWheels, tx:v.x, tz:v.z, tyaw:v.yaw, wheelSpin:0 };
      rec.group.position.set(v.x,0,v.z);
      vehicles.set(v.id,rec);
    }
    rec.data=v; rec.tx=v.x; rec.tz=v.z; rec.tyaw=v.yaw;
    rec.group.visible=!v.dead;
    return rec;
  }

  // ---------- parachute canopy (apna + dusro ke liye) -------------------------
  function buildCanopy(scale){
    const g=new THREE.Group();
    const dome=new THREE.Mesh(
      new THREE.SphereGeometry(2.6,16,8,0,Math.PI*2,0,Math.PI*.5),
      new THREE.MeshLambertMaterial({color:0xff7f50,side:THREE.DoubleSide}));
    dome.scale.y=.55;dome.castShadow=true;g.add(dome);
    const stripe=new THREE.Mesh(
      new THREE.SphereGeometry(2.62,16,8,0,Math.PI*.5,0,Math.PI*.5),
      new THREE.MeshLambertMaterial({color:0xffffff,side:THREE.DoubleSide}));
    stripe.scale.y=.55;g.add(stripe);
    const lineMat=new THREE.LineBasicMaterial({color:0x333333});
    for(let i=0;i<6;i++){
      const a=i/6*Math.PI*2;
      const geo=new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(Math.cos(a)*2.45,0,Math.sin(a)*2.45),
        new THREE.Vector3(0,-2.9,0)]);
      g.add(new THREE.Line(geo,lineMat));
    }
    g.scale.setScalar(scale||1);
    return g;
  }
  const myCanopy=buildCanopy(1); myCanopy.visible=false; scene.add(myCanopy);

  // ---------- airdrop mesh -----------------------------------------------------
  function buildAirdrop(drop){
    if(airdrop) scene.remove(airdrop.group);
    const g=new THREE.Group();
    box(1.5,1.2,1.5,0xb91c1c,0,.6,0,g);                    // laal crate
    box(1.56,.22,1.56,0x7f1d1d,0,1.28,0,g);
    box(.24,1.24,1.54,0xffd60a,0,.6,0,g);                  // sunehri patti
    box(1.54,1.24,.24,0xffd60a,0,.6,0,g);
    const canopy=buildCanopy(1.15); canopy.position.y=4.1; g.add(canopy);
    const smoke=new THREE.Mesh(new THREE.CylinderGeometry(.55,1.1,26,10,1,true),
      new THREE.MeshBasicMaterial({color:0xff3333,transparent:true,opacity:.16,
        side:THREE.DoubleSide,depthWrite:false}));
    smoke.position.y=13; smoke.visible=false; g.add(smoke);
    const light=new THREE.PointLight(0xff4444,0,18); light.position.y=2; g.add(light);
    g.position.set(drop.x,drop.y,drop.z);
    scene.add(g);
    airdrop={ data:drop, group:g, canopy, smoke, light,
      landed:!!drop.landed, y:drop.y, landY:(drop.landY!=null?drop.landY:0) };
  }
  function removeAirdrop(){ if(airdrop){ scene.remove(airdrop.group); airdrop=null; } }

  // ---------- explosion effect --------------------------------------------------
  function explosionFX(x,y,z,big){
    const N=big?90:55, pos=new Float32Array(N*3), vel=[];
    for(let i=0;i<N;i++){
      pos[i*3]=x;pos[i*3+1]=y;pos[i*3+2]=z;
      const a=Math.random()*Math.PI*2, e=Math.random()*Math.PI-Math.PI/2;
      const sp=(big?15:11)*(0.35+Math.random());
      vel.push([Math.cos(a)*Math.cos(e)*sp, Math.abs(Math.sin(e))*sp+4, Math.sin(a)*Math.cos(e)*sp]);
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
    const pts=new THREE.Points(geo,new THREE.PointsMaterial({
      color:0xffa502,size:big?.42:.3,transparent:true,opacity:1}));
    scene.add(pts);
    const flash=new THREE.Mesh(new THREE.SphereGeometry(big?2.6:1.8,14,12),
      new THREE.MeshBasicMaterial({color:0xffcc33,transparent:true,opacity:.85}));
    flash.position.set(x,y,z);scene.add(flash);
    const light=new THREE.PointLight(0xff8833,big?9:6,26);
    light.position.set(x,y+1,z);scene.add(light);
    effects.push({pts,vel,flash,light,life:0,max:big?1.1:.85});
    const s=deps.getState();
    const d=Math.hypot(s.px-x,s.pz-z);
    if(deps.noiseBurst) deps.noiseBurst(.7,220,clamp(.9-d*.014,.05,.9));
    if(deps.beep) deps.beep(55,.6,clamp(.8-d*.012,.04,.8),'sine',30);
    if(d<16) state.shake=Math.min(1,state.shake+(1-d/16)*(big?1:.7));
  }

  // ---------- actions ------------------------------------------------------------
  function nearestVehicle(){
    const s=deps.getState(); let best=null,bd=4.6;
    for(const rec of vehicles.values()){
      if(rec.data.dead || rec.data.driverId) continue;
      const d=Math.hypot(s.px-rec.group.position.x,s.pz-rec.group.position.z);
      if(d<bd){bd=d;best=rec;}
    }
    return best;
  }
  function toggleVehicle(){
    const s=deps.getState();
    if(!s.playing||!s.alive||state.chute.active) return;
    if(state.driving){ send({t:'vehExit'}); return; }   // server vehExitOk bhejega
    const rec=nearestVehicle();
    if(rec) send({t:'vehEnter',id:rec.data.id});
  }
  function toggleCrouch(){
    const s=deps.getState();
    if(state.driving||state.chute.active||!s.alive) return;
    state.crouch=!state.crouch;
  }
  function startHeal(){
    const s=deps.getState();
    if(!s.playing||!s.alive||state.heal.active||state.driving||state.chute.active) return;
    send({t:'healStart'});            // server healOk bhejega tab timer shuru
  }
  function cancelHeal(reason){
    if(!state.heal.active) return;
    state.heal.active=false; healEl.style.display='none';
    send({t:'healCancel'});
    if(reason) feed('💊 Heal ruk gaya — '+reason);
  }
  function throwGrenade(){
    const s=deps.getState();
    if(!s.playing||!s.alive||state.driving||state.chute.active) return;
    if(state.grenades<=0){ feed('💣 Grenade khatam hai!'); return; }
    const cp=Math.cos(s.pitch);
    send({ t:'grenade',
      dx:-Math.sin(s.yaw)*cp, dy:Math.sin(s.pitch)+0.18, dz:-Math.cos(s.yaw)*cp });
  }
  // keydown handler me: if(GP.onKeyDown(e.code)) return;
  function onKeyDown(code){
    if(code==='KeyF'){ toggleVehicle(); return true; }
    if(code==='KeyG'){ throwGrenade(); return true; }
    if(code==='KeyH'){ startHeal(); return true; }
    if(code==='KeyC'){ toggleCrouch(); return true; }
    if(code==='ControlLeft'||code==='ControlRight'){ if(!state.driving&&!state.chute.active) state.crouch=true; return true; }
    return false;
  }
  function onKeyUp(code){
    if(code==='ControlLeft'||code==='ControlRight'){ state.crouch=false; return true; }
    return false;
  }
  function blocksShooting(){
    if(state.driving||state.chute.active) return true;
    if(state.heal.active){ cancelHeal('goli chala di'); return true; }
    return false;
  }
  function speedMultiplier(){
    let m=1;
    if(state.crouch) m*=GP_CONST.CROUCH_SPEED_MULT;
    if(state.heal.active) m*=GP_CONST.HEAL_SPEED_MULT;
    return m;
  }
  function moveExtras(){ return { crouch:state.crouch, chute:state.chute.active }; }
  function resetAmmo(){ if(deps.refillAmmo) deps.refillAmmo(); }

  // ---------- welcome / respawn ---------------------------------------------------
  function onWelcome(m){
    if(m.vehicles) m.vehicles.forEach(upsertVehicle);
    if(m.airdrop) buildAirdrop(m.airdrop);
    if(m.me){
      state.grenades=m.me.grenades; state.medkits=m.me.medkits; refreshInv();
      if(m.me.chute) startChute();
    }
    // dusre players ke chute/crouch/inVeh initial state
    if(m.players && deps.others) for(const p of m.players) applyRemoteState(p.id,p);
  }
  function startChute(){
    state.chute.active=true; state.crouch=false;
    myCanopy.visible=true;
    feed('🪂 Parachute khul gaya! WASD se jagah chuno, Shift = tez dive');
    if(deps.beep){ deps.beep(600,.15,.12); setTimeout(()=>deps.beep(900,.2,.12),140); }
  }
  function endChute(){
    state.chute.active=false; myCanopy.visible=false;
    feed('🪂 Land ho gaye! Ab fight shuru 🔫');
    if(deps.noiseBurst) deps.noiseBurst(.18,500,.3);
  }

  // ---------- remote players: crouch scale, chute canopy, driver hide ----------
  function applyRemoteState(id,flags){
    if(!deps.others) return;
    const o=deps.others.get(id); if(!o) return;
    o.group.scale.y = flags.crouch ? 0.72 : 1;
    o.group.visible = o.data.alive!==false && !flags.inVeh;
    if(flags.chute && !o._canopy){
      o._canopy=buildCanopy(1); o._canopy.position.y=3.6; o.group.add(o._canopy);
    }
    if(o._canopy) o._canopy.visible=!!flags.chute;
  }

  // ---------- per-frame update ----------------------------------------------------
  // return true = main stepPlayer SKIP karo (gaadi/chute GP chala raha hai)
  function update(dt,elapsed){
    const s=deps.getState();
    // remote vehicles interpolate + wheel spin
    for(const rec of vehicles.values()){
      const g=rec.group;
      if(state.driving && state.driving.id===rec.data.id) continue;
      g.position.x+=(rec.tx-g.position.x)*Math.min(1,dt*10);
      g.position.z+=(rec.tz-g.position.z)*Math.min(1,dt*10);
      if(deps.groundY) g.position.y=deps.groundY(g.position.x,g.position.z,g.position.y+0.6);
      let dy=rec.tyaw-g.rotation.y;
      while(dy>Math.PI)dy-=Math.PI*2; while(dy<-Math.PI)dy+=Math.PI*2;
      g.rotation.y+=dy*Math.min(1,dt*10);
      rec.wheelSpin-=(rec.data.speed||0)*dt/0.44;
      for(const w of rec.wheels) w.rotation.x=rec.wheelSpin;
    }
    // airdrop girna + loot proximity
    if(airdrop){
      if(!airdrop.landed){
        airdrop.y-=GP_CONST.AIRDROP_FALL*dt;
        if(airdrop.y<=airdrop.landY){ airdrop.y=airdrop.landY; airdrop.landed=true; }
        airdrop.group.position.y=airdrop.y;
        airdrop.group.rotation.y+=dt*.5;
        airdrop.canopy.visible=true;
      } else {
        airdrop.canopy.visible=false;
        airdrop.smoke.visible=true;
        airdrop.light.intensity=2.2+Math.sin(elapsed*6)*1.4;
        airdrop.group.position.y=airdrop.landY+Math.sin(elapsed*2.4)*.05;
        if(s.playing&&s.alive&&!state.driving&&!state.chute.active
           &&Math.hypot(s.px-airdrop.data.x,s.pz-airdrop.data.z)<3.2
           &&elapsed-state.lootSendT>.6){
          state.lootSendT=elapsed;
          send({t:'airdropLoot',id:airdrop.data.id});
        }
      }
    }
    // grenade visuals (server wala hi physics, approx)
    for(let i=projectiles.length-1;i>=0;i--){
      const pr=projectiles[i];
      pr.vy-=18*dt;
      pr.mesh.position.x+=pr.vx*dt;
      pr.mesh.position.y+=pr.vy*dt;
      pr.mesh.position.z+=pr.vz*dt;
      if(pr.mesh.position.y<.18&&pr.vy<0){
        pr.mesh.position.y=.18; pr.vy*=-.45; pr.vx*=.7; pr.vz*=.7;
      }
      pr.life-=dt;
      if(pr.life<=0){ scene.remove(pr.mesh); projectiles.splice(i,1); }
    }
    // explosion particles
    for(let i=effects.length-1;i>=0;i--){
      const fx=effects[i]; fx.life+=dt;
      const pos=fx.pts.geometry.attributes.position;
      for(let j=0;j<fx.vel.length;j++){
        fx.vel[j][1]-=13*dt;
        pos.array[j*3]+=fx.vel[j][0]*dt;
        pos.array[j*3+1]=Math.max(.1,pos.array[j*3+1]+fx.vel[j][1]*dt);
        pos.array[j*3+2]+=fx.vel[j][2]*dt;
      }
      pos.needsUpdate=true;
      const k=fx.life/fx.max;
      fx.pts.material.opacity=Math.max(0,1-k);
      fx.flash.scale.setScalar(1+k*2.6);
      fx.flash.material.opacity=Math.max(0,.85*(1-k*1.8));
      fx.light.intensity=Math.max(0,7*(1-k*1.6));
      if(fx.life>=fx.max){
        scene.remove(fx.pts);scene.remove(fx.flash);scene.remove(fx.light);
        fx.pts.geometry.dispose(); effects.splice(i,1);
      }
    }
    // heal progress + buff timer
    if(state.heal.active){
      const k=(performance.now()-state.heal.startedAt)/state.heal.ms;
      healFill.style.width=clamp(k*100,0,100)+'%';
      if(k>1.25){ state.heal.active=false; healEl.style.display='none'; } // safety
    }
    if(state.buffUntil>Date.now()){
      buffEl.style.display='block';
      buffEl.textContent='🔥 POWER MODE x1.6 — '+Math.ceil((state.buffUntil-Date.now())/1000)+'s';
    } else buffEl.style.display='none';
    if(!s.playing||!s.alive){ promptEl.style.display='none'; enterBtn.classList.remove('on'); return false; }

    // ---- parachute steering ----
    if(state.chute.active){
      let f=0,st=0;
      if(keys.KeyW||keys.ArrowUp)f+=1; if(keys.KeyS||keys.ArrowDown)f-=1;
      if(keys.KeyD||keys.ArrowRight)st+=1; if(keys.KeyA||keys.ArrowLeft)st-=1;
      if(joyVec.mag>.12){ f+=-joyVec.y; st+=joyVec.x; }
      const m=Math.hypot(f,st); if(m>1){f/=m;st/=m;}
      const dive=keys.ShiftLeft||keys.ShiftRight||joyVec.mag>.95;
      const steer=GP_CONST.CHUTE_STEER*(dive?1.7:1);
      const sin=Math.sin(s.yaw),cos=Math.cos(s.yaw);
      let px=clamp(s.px+(-sin*f+cos*st)*steer*dt,-BOUND,BOUND);
      let pz=clamp(s.pz+(-cos*f-sin*st)*steer*dt,-BOUND,BOUND);
      let py=s.py-(dive?GP_CONST.CHUTE_DIVE_FALL:GP_CONST.CHUTE_FALL)*dt;
      const g=deps.groundY?deps.groundY(px,pz,py):0;
      if(py<=g){ py=g; deps.setState({px,py,pz,vy:0,onGround:true}); endChute(); }
      else deps.setState({px,py,pz,vy:0,onGround:false});
      myCanopy.position.set(px,py+3.4,pz);
      myCanopy.rotation.z=st*.28; myCanopy.rotation.x=-f*.22;
      promptEl.style.display='block';
      promptEl.textContent='🪂 '+Math.max(0,Math.round(py))+'m — WASD/joystick se jagah chuno'+(deps.isTouch?'':' · Shift = dive');
      return true;
    }
    promptEl.style.display='none';

    // ---- driving ----
    if(state.driving){
      const d=state.driving, T=VEHICLE_TYPES[d.type], rec=vehicles.get(d.id);
      const gas=keys.KeyW||keys.ArrowUp||touchDrive.gas;
      const brake=keys.KeyS||keys.ArrowDown||touchDrive.brake;
      const left=keys.KeyA||keys.ArrowLeft||touchDrive.left;
      const right=keys.KeyD||keys.ArrowRight||touchDrive.right;
      if(gas) d.speed+=T.accel*dt;
      else if(brake) d.speed-=(d.speed>0.5?T.brake:T.accel*.7)*dt;
      else d.speed-=d.speed*0.55*dt;                       // engine friction
      if(keys.Space) d.speed-=d.speed*2.6*dt;              // handbrake
      d.speed=clamp(d.speed,-T.reverse,T.maxSpeed);
      if(Math.abs(d.speed)<.05&&!gas&&!brake) d.speed=0;
      const steerIn=(left?1:0)-(right?1:0);
      const steerAmt=steerIn*clamp(Math.abs(d.speed)/7,0,1)*T.turn;
      d.yaw+=steerAmt*dt*Math.sign(d.speed||1);
      // aage = -Z rotated by yaw (player yaw convention jaisa hi)
      let nx=s.px-Math.sin(d.yaw)*d.speed*dt;
      let nz=s.pz-Math.cos(d.yaw)*d.speed*dt;
      nx=clamp(nx,-BOUND,BOUND); nz=clamp(nz,-BOUND,BOUND);
      // building/crate collision (circle radius); bridge deck/canopy (baseY) skip
      if(deps.BOXES) for(const b of deps.BOXES){
        if((b[5]||0)>=1.6 || b[4]<=0.55) continue;
        const hw=b[2]/2+T.radius, hd=b[3]/2+T.radius;
        if(Math.abs(nx-b[0])<hw&&Math.abs(nz-b[1])<hd){
          const ox=hw-Math.abs(nx-b[0]), oz=hd-Math.abs(nz-b[1]);
          if(ox<oz) nx=b[0]+Math.sign(nx-b[0]||1)*hw;
          else nz=b[1]+Math.sign(nz-b[1]||1)*hd;
          d.speed*=0.35;                                   // takkar = speed gayi
          if(deps.noiseBurst&&Math.abs(d.speed)>3) deps.noiseBurst(.15,300,.35);
        }
      }
      const gy=deps.groundY?deps.groundY(nx,nz,s.py+0.6):0;
      deps.setState({px:nx,py:gy,pz:nz,yaw:d.yaw,vy:0,onGround:true});
      if(rec){
        rec.group.position.set(nx,gy,nz);
        rec.group.rotation.y=d.yaw;
        rec.group.rotation.z=d.type==='bike'?steerIn*clamp(Math.abs(d.speed)/20,0,1)*.5:0;
        rec.wheelSpin-=d.speed*dt/0.44;
        for(const w of rec.wheels) w.rotation.x=rec.wheelSpin;
        for(const p of rec.steerWheels) p.rotation.y=steerIn*.45;
        rec.data.x=nx;rec.data.z=nz;rec.data.yaw=d.yaw;rec.data.speed=d.speed;
      }
      state.vehSendT+=dt;
      if(state.vehSendT>=.05){ state.vehSendT=0;
        send({t:'vehMove',id:d.id,x:nx,z:nz,yaw:d.yaw,speed:d.speed}); }
      enterBtn.classList.add('on'); enterBtn.innerHTML='🚪 UTRO (F)';
      return true;
    }

    // ---- on foot: crouch eye + vehicle prompt ----
    state.eyeDrop+=((state.crouch?.57:0)-state.eyeDrop)*Math.min(1,dt*10);
    const rec=nearestVehicle();
    if(rec){
      const T=VEHICLE_TYPES[rec.data.type];
      promptEl.style.display='block';
      promptEl.textContent=deps.isTouch
        ? (rec.data.name||T.label)+' — neeche wala button dabao!'
        : 'F dabao — '+(rec.data.name||T.label)+' chalao!';
      enterBtn.classList.add('on');
      enterBtn.innerHTML=(rec.data.name||T.label)+' CHALAO';
    } else enterBtn.classList.remove('on');
    return false;
  }

  // main camera set hone ke BAAD call karo
  function applyCamera(dt){
    const s=deps.getState();
    if(state.driving){
      const d=state.driving;
      const back=d.type==='jeep'?9.5:7.5, up=d.type==='jeep'?4.2:3.2;
      const cx=s.px+Math.sin(d.yaw)*back, cz=s.pz+Math.cos(d.yaw)*back;
      camera.position.x+=(cx-camera.position.x)*Math.min(1,dt*6);
      camera.position.z+=(cz-camera.position.z)*Math.min(1,dt*6);
      camera.position.y+=((s.py+up)-camera.position.y)*Math.min(1,dt*6);
      camera.lookAt(s.px-Math.sin(d.yaw)*6,s.py+1.4,s.pz-Math.cos(d.yaw)*6);
    } else {
      camera.position.y-=state.eyeDrop;
      if(state.chute.active) camera.position.y+=Math.sin(performance.now()*.0016)*.14; // hawa ka jhoola
    }
    if(state.shake>0.01){
      camera.position.x+=(Math.random()*2-1)*state.shake*.22;
      camera.position.y+=(Math.random()*2-1)*state.shake*.22;
      camera.rotation.z=(Math.random()*2-1)*state.shake*.05;
      state.shake=Math.max(0,state.shake-dt*2.4);
    } else camera.rotation.z=0;
  }

  // ---------- messages --------------------------------------------------------------
  // onmessage ke shuru me: if(GP.handleMessage(m)) return;   (naye exclusive msgs)
  function handleMessage(m){
    switch(m.t){
      case 'vehUpdate': {
        const rec=upsertVehicle(m.v);
        if(state.driving&&state.driving.id===m.v.id&&m.v.dead) exitDrivingLocal();
        return true; }
      case 'vehEnterOk': {
        const rec=upsertVehicle(m.v);
        state.driving={ id:m.v.id, type:m.v.type, speed:0, yaw:m.v.yaw };
        state.crouch=false; cancelHealSilent();
        document.body.classList.add('gp-driving');
        deps.setState({px:m.v.x,py:deps.groundY?deps.groundY(m.v.x,m.v.z,0.6):0,pz:m.v.z,yaw:m.v.yaw});
        feed(VEHICLE_TYPES[m.v.type].label+' mil gayi! '+(deps.isTouch
          ?'GAS/BRAKE dabao, ◀ ▶ ghumao':'WASD chalao, Space handbrake, F utro'));
        if(deps.beep) deps.beep(220,.25,.18,'sawtooth',440);
        return true; }
      case 'vehExitOk': {
        exitDrivingLocal();
        deps.setState({px:m.x,py:(m.y!=null?m.y:(deps.groundY?deps.groundY(m.x,m.z,0.6):0)),pz:m.z,vy:0,onGround:true});
        if(m.exploded) feed('💥 Gaadi phat gayi! Bach ke nikle!');
        return true; }
      case 'vehDenied':
        feed(m.reason==='occupied'?'🚗 Is gaadi me pehle se koi hai!':'🚗 Gaadi ke paas jao pehle');
        return true;
      case 'grenadeThrow': {
        const mesh=new THREE.Mesh(new THREE.SphereGeometry(.16,10,8),mat(0x3f6212));
        mesh.position.set(m.from[0],m.from[1],m.from[2]); mesh.castShadow=true;
        scene.add(mesh);
        projectiles.push({mesh,vx:m.vel[0],vy:m.vel[1],vz:m.vel[2],
          life:(m.fuseMs||2200)/1000+.15});
        if(deps.beep) deps.beep(1200,.07,.08,'square');
        return true; }
      case 'explosion':
        explosionFX(m.x,m.y,m.z,!!m.big);
        for(let i=projectiles.length-1;i>=0;i--)
          if(projectiles[i].mesh.position.distanceTo(new THREE.Vector3(m.x,m.y,m.z))<3){
            scene.remove(projectiles[i].mesh); projectiles.splice(i,1); }
        return true;
      case 'airdropSpawn':
        buildAirdrop(m.drop);
        feed('📦 AIRDROP gir raha hai! Laal dhuaan dekho — best loot milega!');
        if(deps.beep){deps.beep(880,.15,.15);setTimeout(()=>deps.beep(880,.15,.15),220);}
        return true;
      case 'airdropLanded':
        if(airdrop&&airdrop.data.id===m.id){ airdrop.landed=true; airdrop.y=m.y||0; airdrop.landY=m.y||0;
          airdrop.group.position.set(m.x,m.y||0,m.z); }
        feed('📦 Airdrop zameen par hai — jaldi looto!');
        return true;
      case 'airdropTaken':
        removeAirdrop();
        feed('📦 Airdrop '+m.by+' le gaya!');
        return true;
      case 'airdropGone':
        removeAirdrop(); feed('📦 Airdrop gayab ho gaya (koi nahi liya)');
        return true;
      case 'healOk':
        state.heal={active:true,startedAt:performance.now(),ms:m.ms||3000};
        healEl.style.display='block'; healFill.style.width='0%';
        return true;
      case 'healDone':
        state.heal.active=false; healEl.style.display='none';
        state.medkits=m.medkits; if(m.grenades!=null)state.grenades=m.grenades;
        refreshInv();
        if(deps.setHp) deps.setHp(m.hp);
        feed('💊 Heal ho gaya! ❤️ '+Math.round(m.hp));
        if(deps.sfx&&deps.sfx.pickup) deps.sfx.pickup();
        return true;
      case 'healCancelled':
        if(state.heal.active){ state.heal.active=false; healEl.style.display='none';
          feed('💊 Heal ruk gaya'); }
        return true;
      case 'inv':
        state.grenades=m.grenades; state.medkits=m.medkits; refreshInv();
        return true;
      case 'reward': {
        if(m.grenades!=null)state.grenades=m.grenades;
        if(m.medkits!=null)state.medkits=m.medkits;
        refreshInv();
        if(m.hp!=null&&deps.setHp) deps.setHp(m.hp);
        if(m.ammoFull) resetAmmo();
        if(m.kind==='kill') feed('🏆 Kill reward: +25 HP, ammo full, +1 💣');
        if(m.kind==='airdrop'){
          state.buffUntil=Date.now()+(m.buffMs||30000);
          feed('📦 AIRDROP LOOT! Full HP + ammo, +3 💣, 🔥 POWER MODE 30s!');
          if(deps.sfx&&deps.sfx.pickup) deps.sfx.pickup();
        }
        return true; }
      case 'feedMsg': feed(m.text); return true;
      case 'landed': return true; // dusro ka canopy move msg se band hota hai
      default: return false;
    }
  }
  function cancelHealSilent(){
    if(state.heal.active){ state.heal.active=false; healEl.style.display='none'; }
  }
  function exitDrivingLocal(){
    state.driving=null;
    document.body.classList.remove('gp-driving');
    enterBtn.classList.remove('on');
    for(const k in touchDrive) touchDrive[k]=false;
  }
  // shared msgs ke liye onmessage ke END me: GP.afterMessage(m);
  function afterMessage(m){
    if(m.t==='move') applyRemoteState(m.id,m);
    else if(m.t==='join') applyRemoteState(m.player.id,m.player);
    else if(m.t==='kill'){
      applyRemoteState(m.victimId,{crouch:false,chute:false,inVeh:null});
      const s=deps.getState();
      // apni maut: driving/heal/chute sab reset (respawn chute se hoga)
      // myId deps se nahi aata, isliye caller kill par GP.onDeath() bhi bulaye
    }
    else if(m.t==='respawn'){
      applyRemoteState(m.player.id,m.player);
    }
    else if(m.t==='pickupGot'){
      if(m.grenades!=null)state.grenades=m.grenades;
      if(m.medkits!=null)state.medkits=m.medkits;
      refreshInv();
      // note: med ab instant heal nahi, medkit item hai (feed main code badlo)
    }
  }
  function onDeath(){
    exitDrivingLocal(); cancelHealSilent();
    state.chute.active=false; myCanopy.visible=false; state.crouch=false;
  }
  function onRespawnSelf(player){
    resetAmmo();
    exitDrivingLocal(); cancelHealSilent();
    if(player&&player.chute) startChute();
    else { state.chute.active=false; myCanopy.visible=false; state.crouch=false; }
  }

  // ---------- naye weapons ke viewmodel extras -------------------------------------
  // buildGun() ke end me: gunParts.push(...GP.decorateGun(gun));
  // (weapon deps.getState().weapon se padhta hai)
  function decorateGun(gun){
    const weapon=deps.getState().weapon, parts=[];
    const dark=mat(0x22262b), wood=mat(0x8a5f36), accent=mat(0xffd60a);
    const add=(mesh,x,y,z,rx)=>{ mesh.position.set(x,y,z);
      if(rx)mesh.rotation.x=rx; gun.add(mesh); parts.push(mesh); return mesh; };
    if(weapon==='smg'){
      const sup=new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,.3,10),dark);
      sup.rotation.x=Math.PI/2; add(sup,0,.035,-.62);              // suppressor
      add(new THREE.Mesh(new THREE.BoxGeometry(.07,.3,.09),dark),0,-.24,-.02,.1); // lambi mag
      add(new THREE.Mesh(new THREE.BoxGeometry(.06,.16,.06),dark),0,-.14,-.34,.3); // front grip
      const dot=new THREE.Mesh(new THREE.SphereGeometry(.02,8,8),
        new THREE.MeshBasicMaterial({color:0xff2222}));
      add(dot,0,.16,-.1);                                          // red dot
      add(new THREE.Mesh(new THREE.BoxGeometry(.05,.07,.12),dark),0,.11,-.1);
    } else if(weapon==='shotgun'){
      const barrel=new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,.6,10),dark);
      barrel.rotation.x=Math.PI/2; add(barrel,0,.04,-.62);         // moti naal
      add(new THREE.Mesh(new THREE.BoxGeometry(.11,.11,.3),wood),0,-.05,-.42); // pump (lakdi)
      add(new THREE.Mesh(new THREE.BoxGeometry(.09,.14,.24),wood),0,-.03,.52); // stock
      for(let i=0;i<3;i++)                                          // laal shells side me
        add(new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,.09,8),mat(0xff2222)),
          .07,-.02,.1+i*.11);
    } else if(weapon==='ak'){
      add(new THREE.Mesh(new THREE.BoxGeometry(.1,.13,.34),wood),0,-.01,-.34); // handguard
      add(new THREE.Mesh(new THREE.BoxGeometry(.08,.13,.3),wood),0,-.03,.58);  // stock
      add(new THREE.Mesh(new THREE.BoxGeometry(.07,.24,.1),dark),0,-.18,-.02,.32); // curved mag 1
      add(new THREE.Mesh(new THREE.BoxGeometry(.07,.2,.09),dark),0,-.3,.1,.55);    // curved mag 2
      const brake=new THREE.Mesh(new THREE.CylinderGeometry(.04,.04,.14,8),accent);
      brake.rotation.x=Math.PI/2; add(brake,0,.035,-.78);          // sunehra muzzle brake
    }
    return parts;
  }

  // minimap me player dot se pehle: GP.drawMinimapExtra(mm,toX,toY);
  function drawMinimapExtra(mm,toX,toY){
    for(const rec of vehicles.values()){
      if(rec.data.dead) continue;
      mm.fillStyle=rec.data.driverId?'#ff9f43':'#33aaff';
      mm.fillRect(toX(rec.group.position.x)-3,toY(rec.group.position.z)-3,6,6);
    }
    if(airdrop){
      const r=4+Math.sin(performance.now()*.008)*1.6;
      mm.fillStyle='#ff2222';mm.strokeStyle='#fff';mm.lineWidth=1.5;
      mm.beginPath();mm.arc(toX(airdrop.data.x),toY(airdrop.data.z),r,0,Math.PI*2);
      mm.fill();mm.stroke();
    }
  }

  return { update, applyCamera, handleMessage, afterMessage, onWelcome,
    onDeath, onRespawnSelf, onKeyDown, onKeyUp, blocksShooting,
    speedMultiplier, moveExtras, decorateGun, drawMinimapExtra,
    toggleVehicle, throwGrenade, startHeal, toggleCrouch, state, WEAPONS:WEAPONS_V3 };
}

// ---------------------------------------------------------------------------
const YasirGameplay = { WEAPONS_V3, WORDER_V3, VEHICLE_TYPES, VEHICLE_SPAWNS,
  GP_CONST, createServerGameplay, createClientGameplay };
if(typeof module!=='undefined' && module.exports) module.exports = YasirGameplay;
if(typeof window!=='undefined') window.YasirGameplay = YasirGameplay;
