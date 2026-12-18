// ============================================================================
// Yasir Gun Fight 3D v3 - BOTS + SERVER improvements (Worker 3 snippet/module)
// ----------------------------------------------------------------------------
// Drop-in module for the v2 server (your_files/yasir-gun-fight-3d-cloud/
// server.js). It does NOT replace server.js: require() it and call the hooks
// listed in bots-notes.md ("Integration patch"). No npm deps, Node >= 14.
//
//   const { createV3 } = require('./bots-server');
//   const v3 = createV3({ players, BOXES, BOUND, pickups, SPAWNS,
//     getZone: () => zone, broadcast, sendFrame, doShoot, killPlayer,
//     publicPlayer, scoreboard, collide, addBot, resetZone,
//     config: { mode: 'ffa', match: 'br' } });
//   v3.start();   // replaces the v2 bot setInterval(...,100)
//
// PROTOCOL: 100% backward compatible with the v2 client. Every v2 message
// keeps its name and shape; v3 only ADDS optional fields (team, crouch,
// alive, phase...) and NEW message types (phase/alive/grenade/boom/winner/
// state/warn). The v2 client's onmessage is an if/else chain, so unknown
// types/fields are silently ignored. Full table in bots-notes.md.
//
// FEATURES: bot loot/cover/strafe/crouch/peek/retreat, skill levels
// (rookie/normal/pro), rare bot+player grenades, 2-team squad mode,
// match phases (lobby -> countdown -> playing -> ended/winner),
// anti-cheat (shot rate + server mag/reload, speed/teleport/fly checks,
// message rate limits), perf (staggered bot think, delta-suppressed
// throttled move relay, batched 'state' for v3 clients, backpressure drops,
// bots sleep when no real player is online).
// NOT included: driving/vehicles (v2 has no vehicle entity, seats or
// physics; see bots-notes.md "Driving: skipped on purpose").
// ============================================================================
'use strict';

// ---------------------------------------------------------------- config ---
const DEFAULTS = {
  mode: 'ffa',              // 'ffa' | 'teams'            (env YGF_MODE)
  match: 'br',              // 'off' (v2 endless DM) | 'br' (last alive wins)
                            // | 'dm' (timed, most kills wins)  (env YGF_MATCH)
  phases: true,             // false = exact v2 behaviour (respawn forever)
  friendlyFire: false,      // teams mode only
  botSkill: 'mixed',        // 'mixed'|'rookie'|'normal'|'pro' (env YGF_SKILL)
  botWeapons: true,         // some bots get pistol / (pro) sniper loadouts
  adaptiveSkill: true,      // shift bot mix up/down between matches
  botsSleepWhenEmpty: true, // no real player online -> bots idle (saves CPU)
  minRealToStart: 1,
  lobbyWaitMs: 10000,       // lobby auto-start delay ('ready' skips it)
  countdownMs: 5000,
  endedMs: 8000,            // winner screen time before reset to lobby
  dmDurationMs: 300000,     // dm match length
  brTimeoutMs: 600000,      // br hard cap, then winner by kills/alive
  respawnMs: 3000,          // dm / phases-off respawn (same as v2)
  lateJoin: 'alive',        // 'alive' (casual, v2-like) | 'spectate' (strict BR)
  resetScoresPerMatch: true,
  pickupRespawnMs: 20000,   // same as v2
  grenadesPerLife: 2,
  grenadeFuseMs: 1600,
  grenadeRadius: 6,
  grenadeMaxDmg: 70,
  grenadeSelfDmgMul: 0.5,
  botCount: null,           // null = v2 auto (fill to 8 total). Or fixed
                            // 10/25/50/100 via join {botCount} / setBots /
                            // env YGF_BOTS. Always clamped to maxBots.
  maxBots: 100,             // hard cap (tested, see bots-notes.md CPU test)
  relayRadius: 0,           // 0 = auto (Infinity <=24 entities, else 80m);
                            // far entities still relay at heartbeat rate
  moveHz: 15,               // relay flush rate (v2: bots 10/s, players 20/s)
  tickMs: 50,               // sim tick (steering + grenades); think is staggered
  maxSpeed: 11,             // client sprint speed (index.html stepPlayer)
  kickViolations: 12,       // anti-cheat violations per minute before kick
  logStatsMs: 0,            // >0 = console.log v3.stats() that often
};

// Skill table. Fairness caps: even 'pro' reacts in >=260ms, keeps a spread
// floor, and runs slower than a sprinting player (11 m/s).
const SKILLS = {
  rookie: { reaction:[1200,1800], spread:0.14, burst:[1,2], burstPause:[1800,2600],
            vision:34, track:0.9, headBias:0, coverUse:0.25, grenade:0,
            lootHp:45, strafeFlip:[2600,3800], thinkMs:420, speed:3.0, range:[9,16] },
  normal: { reaction:[950,1400], spread:0.105, burst:[2,3], burstPause:[1500,2200],
            vision:42, track:1.4, headBias:0, coverUse:0.6, grenade:0.5,
            lootHp:55, strafeFlip:[2000,3000], thinkMs:340, speed:3.6, range:[12,22] },
  pro:    { reaction:[750,1100], spread:0.080, burst:[2,4], burstPause:[1200,1800],
            vision:48, track:2.0, headBias:0, coverUse:0.9, grenade:1,
            lootHp:65, strafeFlip:[1500,2400], thinkMs:280, speed:4.2, range:[14,26] },
};
const SKILL_MIX = ['rookie','normal','normal','pro','normal','rookie','normal'];
// v3 integration: ONE weapon table (gameplay.js WEAPONS_V3, 6 weapons)
const { WEAPONS_V3 } = require('./gameplay');
const MAG = {}, RELOAD_MS = {}, WEAPON_RATE = {};
for(const k in WEAPONS_V3){ MAG[k]=WEAPONS_V3[k].max;
  RELOAD_MS[k]=WEAPONS_V3[k].reloadMs; WEAPON_RATE[k]=WEAPONS_V3[k].rate; }
const GRAVITY = 18; // grenade arc (client jump uses 20; 18 feels floatier)

// ---------------------------------------------------------------- helpers --
const rnd = (a,b)=>a+Math.random()*(b-a);
const clamp = (v,a,b)=>Math.max(a,Math.min(b,v));
const dist2d = (a,b)=>Math.hypot(a.x-b.x, a.z-b.z);
const r2 = v=>Math.round(v*100)/100;

// Cover points from the map boxes: 4 sides of every low crate/wall
// (crouch cover) + 4 corners of tall buildings (standing cover).
function buildCoverPoints(BOXES){
  const pts=[];
  for(const b of BOXES){
    const [x,z,w,d,h]=b;
    if((b[5]||0)>0.5) continue; // bridge deck/canopy cover nahi hai
    if(h>=1.1 && h<=2.0 && w>=1.4 && d>=1.4){
      pts.push({x:x+w/2+0.9,z,h},{x:x-w/2-0.9,z,h},{x,z:z+d/2+0.9,h},{x,z:z-d/2-0.9,h});
    } else if(h>2 && w>=5 && d>=5){
      for(const sx of[-1,1]) for(const sz of[-1,1])
        pts.push({x:x+sx*(w/2+1.1), z:z+sz*(d/2+1.1), h});
    }
  }
  return pts;
}

// ============================================================================
function createV3(ctx){
  const cfg = Object.assign({}, DEFAULTS, ctx.config||{});
  if(process.env.YGF_MODE)  cfg.mode  = process.env.YGF_MODE;
  if(process.env.YGF_MATCH) cfg.match = process.env.YGF_MATCH;
  if(process.env.YGF_SKILL) cfg.botSkill = process.env.YGF_SKILL;
  if(process.env.YGF_BOTS)  cfg.botCount = clamp(parseInt(process.env.YGF_BOTS,10)||0,0,cfg.maxBots);
  if(process.env.YGF_MAXBOTS) cfg.maxBots = Math.max(0,parseInt(process.env.YGF_MAXBOTS,10)||0);
  if(process.env.YGF_STATS) cfg.logStatsMs = parseInt(process.env.YGF_STATS,10)||0;
  if(cfg.match==='off') cfg.phases=false;

  const players = ctx.players;                 // Map id -> player (v2 shape)
  const BOXES = ctx.BOXES, BOUND = ctx.BOUND ?? 78;
  const pickups = ctx.pickups || [];
  const coverPoints = buildCoverPoints(BOXES);
  const stats = { ticks:0, tickMsTotal:0, movesSent:0, statesSent:0,
                  drops:0, violations:0, grenades:0, shotsBlocked:0 };

  // ---- geometry (internal copies so the module works even if ctx omits
  //      rayBox/losClear/collide; ctx versions are preferred when given) ----
  function rayBox(o,d,b){
    if(ctx.rayBox) return ctx.rayBox(o,d,b);
    const min=[b[0]-b[2]/2,b[5]||0,b[1]-b[3]/2], max=[b[0]+b[2]/2,b[4],b[1]+b[3]/2];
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
  // LOS from eye height aEye to chest height bChest, blocked by ALL boxes
  // (unlike v2 losClear which ignores low crates). This is what makes
  // crouching behind a crate actually hide a bot from other bots.
  function losBlocked(ax,aEye,az, bx,bChest,bz){
    const d=[bx-ax,bChest-aEye,bz-az], dist=Math.hypot(...d)||1;
    const dir=d.map(v=>v/dist);
    const mx=(ax+bx)/2, mz=(az+bz)/2;
    for(const b of BOXES){
      if(Math.abs(b[0]-mx)>dist/2+b[2]/2+1 || Math.abs(b[1]-mz)>dist/2+b[3]/2+1) continue;
      if(rayBox([ax,aEye,az],dir,b) < dist-0.3) return true;
    }
    return false;
  }
  function collide(x,z){
    if(ctx.collide) return ctx.collide(x,z);
    x=clamp(x,-BOUND,BOUND); z=clamp(z,-BOUND,BOUND);
    for(const b of BOXES){
      const hw=b[2]/2+0.5, hd=b[3]/2+0.5;
      if(Math.abs(x-b[0])<hw && Math.abs(z-b[1])<hd){
        const px=hw-Math.abs(x-b[0]), pz=hd-Math.abs(z-b[1]);
        if(px<pz) x=b[0]+Math.sign(x-b[0]||1)*hw; else z=b[1]+Math.sign(z-b[1]||1)*hd;
      }
    }
    return [x,z];
  }
  function groundY(x,z,yHint){ // terrain + standable box top (map groundHeightAt)
    if(ctx.groundHeightAt && yHint!==undefined) return ctx.groundHeightAt(x,z,yHint);
    let g=ctx.terrainHeight?ctx.terrainHeight(x,z):0;
    for(const b of BOXES)
      if(Math.abs(x-b[0])<=b[2]/2 && Math.abs(z-b[1])<=b[3]/2 && (b[5]||0)<=g+0.55)
        g=Math.max(g,b[4]);
    return g;
  }
  const zone = ()=> ctx.getZone ? ctx.getZone() : {x:0,z:0,r:115};

  // ---- messaging ----------------------------------------------------------
  function send(p,obj){ if(p && !p.isBot && p.sock) ctx.sendFrame(p.sock, JSON.stringify(obj)); }
  function bcast(obj,exceptId){
    if(ctx.broadcast) return ctx.broadcast(obj,exceptId);
    const s=JSON.stringify(obj);
    for(const p of players.values())
      if(p.id!==exceptId && p.name && !p.isBot) ctx.sendFrame(p.sock,s);
  }
  const named = ()=>[...players.values()].filter(p=>p.name);
  const reals = ()=>named().filter(p=>!p.isBot);
  const aliveList = ()=>named().filter(p=>p.alive);

  // ---- per-player v3 state --------------------------------------------------
  function initPlayer(p){
    if(!p.v3){ p.v3 = { team:null, clientV:2,
      grenades:cfg.grenadesPerLife, lastGrenadeAt:0,
      mags:{...MAG}, reloadUntil:{}, lastShotAt:0, ready:false,
      anchor:null, anchorAt:0, wasAlive:p.alive, airSince:0,
      moveTokens:40, moveTokenAt:0, chatAt:0,
      violations:[], lastSent:null, host:false };
      Object.defineProperty(p.v3,'crouch',{ enumerable:true,
        get:()=>!!p.crouch, set:v=>{ p.crouch=!!v; } }); }
    return p.v3;
  }
  function resetLoadout(p){
    const v=initPlayer(p);
    v.grenades=cfg.grenadesPerLife; v.mags={...MAG}; v.reloadUntil={};
    v.crouch=false; v.anchor={x:p.x,y:p.y||0,z:p.z}; v.anchorAt=Date.now();
    v.wasAlive=p.alive; v.airSince=0;
    // Grace window: the v2 client sends moves from its default (0,70) before
    // welcome teleports it to spawn, and again around respawn/match reset.
    // Without this, anti-cheat false-kicks legit players (found in testing).
    v.graceUntil=Date.now()+1500;
  }
  // Additive fields for publicPlayer()/scoreboard() - v2 client ignores them.
  function decoratePlayer(pub,p){ const v=initPlayer(p);
    pub.team=v.team; pub.crouch=!!v.crouch; return pub; }
  function decorateScores(list){ for(const s of list){ const p=players.get(s.id);
    if(p) s.team=initPlayer(p).team; } return list; }

  // ---- teams ----------------------------------------------------------------
  function teamCounts(){ const c=[0,0];
    for(const p of named()){ const t=initPlayer(p).team; if(t===0||t===1) c[t]++; }
    return c; }
  function assignTeam(p,want){
    const v=initPlayer(p);
    if(cfg.mode!=='teams'){ v.team=null; return null; }
    const c=teamCounts(); if(v.team===0||v.team===1) c[v.team]--; // recount w/o self
    if((want===0||want===1) && c[want] <= c[1-want]+1) v.team=want; // honour pick if not stacked
    else v.team = c[0]<=c[1] ? 0 : 1;                              // else smaller team
    return v.team;
  }
  function canDamage(a,b){ // friendly-fire gate for doShoot + grenades
    if(a.id===b.id) return false;
    if(cfg.mode!=='teams' || cfg.friendlyFire) return true;
    const ta=initPlayer(a).team, tb=initPlayer(b).team;
    return ta===null || tb===null || ta!==tb;
  }
  function setMode(mode,match){ // lobby only; reassigns teams, tells everyone
    if(mode==='ffa'||mode==='teams') cfg.mode=mode;
    if(match==='br'||match==='dm'){ cfg.match=match; cfg.phases=true; }
    if(match==='off'){ cfg.match='off'; cfg.phases=false; }
    for(const p of named()) assignTeam(p);
    bcast({t:'phase',...phaseInfo()});
    broadcastAlive();
  }

  // ---- crouch-aware body (patch doShoot to use these two) -------------------
  const eyeY = p => (p.y||0) + (initPlayer(p).crouch ? 1.15 : 1.6);
  function hitSpheres(q){ const y=q.y||0;
    return q.crouch
      ? [[y+0.72,0.62,false],[y+1.18,0.34,true]]    // = gameplay hitSpheres
      : [[y+1.0,0.68,false],[y+1.68,0.36,true]]; }

  // ---- alive count / winner ---------------------------------------------------
  function aliveInfo(){
    const a=aliveList();
    let teams=null;
    if(cfg.mode==='teams'){ teams=[0,0];
      for(const p of a){ const t=initPlayer(p).team; if(t===0||t===1) teams[t]++; } }
    return { alive:a.length, total:named().length, teams };
  }
  function broadcastAlive(){ bcast({t:'alive',...aliveInfo()}); }
  // Kill/join/leave messages carry the scoreboard; at 100 players that is
  // ~6KB per kill and dominates bandwidth (measured). The v2 client only
  // renders the top 10, so big lobbies send top 15. Patch killPlayer (and
  // join/leave) to use this instead of scoreboard().
  function scoresForBroadcast(){
    const s=ctx.scoreboard?decorateScores(ctx.scoreboard()):[];
    return named().length>24 ? s.slice(0,15) : s;
  }

  // ---- match phases -----------------------------------------------------------
  // lobby -> countdown -> playing -> ended -> lobby ...  (phases off = v2)
  let phase = cfg.phases ? 'lobby' : 'playing';
  let phaseEndsAt = 0, matchStartedAt = 0, lastCountSent = -1, skillShift = 0;
  function phaseInfo(){
    return { phase, mode:cfg.mode, match:cfg.match, botCount:cfg.botCount,
             endsIn: phaseEndsAt ? Math.max(0,Math.round((phaseEndsAt-Date.now())/1000)) : 0,
             ...aliveInfo() };
  }
  function setPhase(next,now,durMs){
    phase=next; phaseEndsAt=durMs?now+durMs:0; lastCountSent=-1;
    bcast({t:'phase',...phaseInfo(),scores:scoresForBroadcast()});
    if(ctx.onPhase) ctx.onPhase(next);
    console.log('[v3] phase:',next,'mode:',cfg.mode,'match:',cfg.match);
  }
  function resetWorld(now,forMatch){ // positions/hp/pickups/zone back to match start
    const spawns=ctx.SPAWNS&&ctx.SPAWNS.length?ctx.SPAWNS:[[0,70]];
    named().forEach((p,i)=>{
      const s = named().length>20 ? spawnPos(p) // big lobby: scattered ring
        : cfg.mode==='teams' // teams spawn on opposite sides
        ? spawns[(initPlayer(p).team===1? Math.floor(spawns.length/2):0)+ (i%Math.max(1,Math.floor(spawns.length/2)))]
        : spawns[i%spawns.length];
      p.x=s[0]; p.z=s[1]; p.y=ctx.terrainHeight?ctx.terrainHeight(s[0],s[1]):0;
      p.hp=100; p.alive=true; p.parachuting=false; p.inVeh=null; p.crouch=false;
      initPlayer(p).anchor=null; // teleport: anti-cheat re-anchor
      if(cfg.resetScoresPerMatch){ p.kills=0; p.deaths=0; }
      resetLoadout(p);
      if(p.isBot && p.ai){ p.ai.enemyId=null; p.ai.state='patrol'; p.ai.mag=MAG[p.weapon||'rifle']; }
      if(ctx.onResetPlayer) ctx.onResetPlayer(p,!!forMatch); // human: match start = parachute
      bcast({t:'respawn',player:decoratePlayer(ctx.publicPlayer(p),p)}); // v2 client teleports self
    });
    for(const pk of pickups) if(!pk.active){ pk.active=true; bcast({t:'pickupBack',id:pk.id}); }
    grenades.length=0;
    if(ctx.resetZone) ctx.resetZone(); // 6-line patch, see notes; else zone stays shrunk
  }
  function startMatch(now){
    resetWorld(now,true); matchStartedAt=now;
    setPhase('playing',now, cfg.match==='dm'?cfg.dmDurationMs:cfg.brTimeoutMs);
    broadcastAlive();
  }
  function pickWinner(){ // -> {player|null, team|null}
    const a=aliveList();
    if(cfg.mode==='teams'){
      const t=aliveInfo().teams;
      if(t && (t[0]===0)!==(t[1]===0)) return {player:null,team:t[0]>0?0:1};
    } else if(a.length===1) return {player:a[0],team:null};
    // timeout / mutual wipe: most kills, then most hp, then fewest deaths
    const sorted=named().slice().sort((x,y)=>
      (y.kills-x.kills)||((y.alive?y.hp:0)-(x.alive?x.hp:0))||(x.deaths-y.deaths));
    const w=sorted[0]||null;
    return { player:w, team: cfg.mode==='teams'&&w?initPlayer(w).team:null };
  }
  function endMatch(now){
    const {player,team}=pickWinner();
    // adaptive difficulty: a real player stomping -> bots one notch harder
    if(cfg.adaptiveSkill && player && !player.isBot && player.kills>=8) skillShift=clamp(skillShift+1,0,1);
    else if(cfg.adaptiveSkill && player && player.isBot) skillShift=clamp(skillShift-1,-1,0);
    setPhase('ended',now,cfg.endedMs);
    bcast({ t:'winner',
      winner: player?{id:player.id,name:player.name,team:initPlayer(player).team,
                      kills:player.kills,deaths:player.deaths,bot:!!player.isBot}:null,
      team, mode:cfg.mode, match:cfg.match,
      scores: scoresForBroadcast(),
      ...aliveInfo(), nextIn:Math.round(cfg.endedMs/1000) });
    broadcastAlive();
  }
  function checkWinner(now){
    if(!cfg.phases || phase!=='playing' || cfg.match!=='br') return;
    if(named().length<2) return;
    const a=aliveInfo();
    const done = cfg.mode==='teams'
      ? (a.teams && (a.teams[0]===0 || a.teams[1]===0))
      : a.alive<=1;
    if(done) endMatch(now);
  }
  function phaseTick(now){
    if(!cfg.phases) return;
    const real=reals().length;
    if(phase==='lobby'){
      if(real>=cfg.minRealToStart){
        if(!phaseEndsAt){ phaseEndsAt=now+cfg.lobbyWaitMs; bcast({t:'phase',...phaseInfo()}); }
        const allReady=reals().every(p=>initPlayer(p).ready);
        if(allReady || now>=phaseEndsAt) setPhase('countdown',now,cfg.countdownMs);
      } else phaseEndsAt=0;
    } else if(phase==='countdown'){
      const count=Math.ceil((phaseEndsAt-now)/1000);
      if(count!==lastCountSent && count>0){ lastCountSent=count;
        bcast({t:'phase',...phaseInfo(),count}); }
      if(now>=phaseEndsAt) startMatch(now);
    } else if(phase==='playing'){
      if(real===0){ setPhase('lobby',now,0); }        // everyone left: stop the match
      else if(now>=phaseEndsAt) endMatch(now);        // dm timer / br cap
    } else if(phase==='ended'){
      if(now>=phaseEndsAt){ resetWorld(now,false);
        for(const p of named()) initPlayer(p).ready=false;
        setPhase('lobby',now,0); broadcastAlive(); }
    }
  }
  const zoneActive = ()=> !cfg.phases || phase==='playing'; // guard v2 zone loop with this
  const canFight   = ()=> !cfg.phases || phase==='playing';
  function respawnDelay(victim){ // patch killPlayer: null = eliminated, no respawn
    if(!cfg.phases) return cfg.respawnMs;
    if(phase!=='playing') return null;
    return cfg.match==='br' ? null : cfg.respawnMs;
  }

  // ---- pickups (shared by players + bots; replaces v2 pickup branch) --------
  function takePickup(p,pk){ // BOTS ONLY internal (instant heal); humans = gameplay medkit
    if(!pk || !pk.active || !p.alive) return false;
    if(Math.hypot(p.x-pk.x,p.z-pk.z) > 3.5) return false;
    if(Math.abs((p.y||0)-(pk.y||0)) > 3.5) return false; // roof loot
    if(pk.type==='med' && p.hp>=100) return false;
    pk.active=false;
    if(pk.type==='med'){ p.hp=Math.min(100,p.hp+50); bcast({t:'hp',id:p.id,hp:p.hp}); }
    else { const v=initPlayer(p); v.mags={...MAG}; v.reloadUntil={};
           v.grenades=Math.min(cfg.grenadesPerLife+1, v.grenades+1);
           if(p.isBot && p.ai){ p.ai.mag=MAG[p.weapon||'rifle']; p.ai.reserve+=90; } }
    if(!p.isBot) send(p,{t:'pickupGot',id:pk.id,type:pk.type});
    bcast({t:'pickupTaken',id:pk.id}, p.isBot?undefined:p.id);
    setTimeout(()=>{ pk.active=true; bcast({t:'pickupBack',id:pk.id}); }, cfg.pickupRespawnMs);
    return true;
  }
  function nearestPickup(p,type,maxDist){
    const z=zone(); let best=null,bestScore=Infinity;
    for(const pk of pickups){
      if(!pk.active || pk.type!==type) continue;
      if(Math.abs((p.y||0)-(pk.y||0)) > 3.5) continue;
      const d=Math.hypot(pk.x-p.x,pk.z-p.z);
      if(d>maxDist) continue;
      const outside=Math.hypot(pk.x-z.x,pk.z-z.z)>z.r ? 40 : 0; // don't loot into the zone
      if(d+outside<bestScore){ bestScore=d+outside; best=pk; }
    }
    return best;
  }

  // ---- grenades (bot + player; server-simulated, client only renders) -------
  const grenades=[]; // {x,y,z,vx,vy,vz,fuseMs,throwerId}
  function throwGrenade(p,vel){
    const v=initPlayer(p), now=Date.now();
    if(!p.alive || !canFight() || v.grenades<=0 || now-v.lastGrenadeAt<1200) return false;
    v.grenades--; v.lastGrenadeAt=now; stats.grenades++;
    const g={ x:p.x, y:eyeY(p), z:p.z, vx:vel[0], vy:vel[1], vz:vel[2],
              fuseMs:cfg.grenadeFuseMs, throwerId:p.id };
    grenades.push(g);
    // v3 client integrates the same arc (g + fuse given); v2 client ignores it
    bcast({t:'grenadeThrow',id:p.id,from:[r2(g.x),r2(g.y),r2(g.z)],
           vel:[r2(g.vx),r2(g.vy),r2(g.vz)],fuseMs:cfg.grenadeFuseMs});
    return true;
  }
  function explode(g){
    bcast({t:'explosion',x:r2(g.x),y:r2(g.y),z:r2(g.z),big:false,id:g.throwerId});
    const thrower=players.get(g.throwerId)||null;
    for(const q of named()){
      if(!q.alive) continue;
      const d=Math.hypot(q.x-g.x,(q.y+0.9)-g.y,q.z-g.z);
      if(d>cfg.grenadeRadius) continue;
      const self=q.id===g.throwerId;
      if(!self && thrower && !canDamage(thrower,q)) continue; // no team damage
      let dmg=15+(cfg.grenadeMaxDmg-15)*(1-d/cfg.grenadeRadius); // = gameplay curve
      if(losBlocked(g.x,g.y+0.3,g.z, q.x,q.y+0.9,q.z)) dmg*=0.25; // wall between = mostly safe
      if(self) dmg*=cfg.grenadeSelfDmgMul;
      q.hp-=Math.round(dmg);
      if(q.isBot&&q.ai){ q.ai.hurtAt=Date.now();
        if(thrower) q.ai.lastKnown={x:thrower.x,z:thrower.z,at:Date.now()}; }
      if(!q.isBot) send(q,{t:'hurt',from:thrower?thrower.name:'💣'});
      if(q.hp<=0) ctx.killPlayer(self?null:thrower,q,false,'grenade');
      else bcast({t:'hp',id:q.id,hp:q.hp});
    }
  }
  function grenadeTick(dtMs){
    for(let i=grenades.length-1;i>=0;i--){
      const g=grenades[i], dt=dtMs/1000;
      g.fuseMs-=dtMs;
      g.vy-=GRAVITY*dt; g.x+=g.vx*dt; g.y+=g.vy*dt; g.z+=g.vz*dt;
      let gy=(ctx.terrainHeight?ctx.terrainHeight(g.x,g.z):0)+0.15;
      for(const b of BOXES)
        if(Math.abs(g.x-b[0])<=b[2]/2 && Math.abs(g.z-b[1])<=b[3]/2 && g.y>=b[4]-0.4 && (b[5]||0)<=g.y+0.4)
          gy=Math.max(gy,b[4]+0.15);
      if(g.y<gy){ g.y=gy; g.vy=Math.abs(g.vy)>2.2?-g.vy*0.35:0; g.vx*=0.7; g.vz*=0.7; }
      g.x=clamp(g.x,-BOUND,BOUND); g.z=clamp(g.z,-BOUND,BOUND);
      if(g.fuseMs<=0){ grenades.splice(i,1); explode(g); }
    }
  }
  // Ballistic velocity to land near (tx,tz) in ~flightSec (bot aiming).
  function grenadeVelTo(p,tx,tz,flightSec){
    const dx=tx-p.x, dz=tz-p.z, dy=0-eyeY(p);
    return [dx/flightSec, (dy+0.5*GRAVITY*flightSec*flightSec)/flightSec, dz/flightSec];
  }

  // ---- anti-cheat -------------------------------------------------------------
  // v2 already gets the big things right: HP/damage/pickups are server-side
  // and shots originate at the server-known position. What was missing:
  // movement was trusted (teleport/speed/fly), fire rate had no mag/reload
  // model (infinite ammo), and no message rate limits. All checks below are
  // lag-tolerant: violations need to repeat before anything happens, and the
  // worst case is a rubber-band clamp, not a ban.
  function violation(p,why,now){
    const v=initPlayer(p); stats.violations++;
    v.violations=v.violations.filter(t=>now-t<60000); v.violations.push(now);
    console.log('[v3] anti-cheat:',p.name,why,'('+v.violations.length+'/min)');
    if(v.violations.length===3) send(p,{t:'warn',text:'⚠️ Movement/shots look invalid — slow down / check connection'});
    if(v.violations.length>=cfg.kickViolations && p.sock){
      send(p,{t:'warn',text:'⛔ Kicked: too many invalid moves/shots'});
      try{ p.sock.end(); }catch(e){}
    }
  }
  // Validate a client 'move'. Returns corrected {x,y,z,yaw,crouch} or null
  // (drop). Patch: replace the v2 move branch body with checkMove+relayMove.
  function checkMove(p,m,now){
    now=now||Date.now();
    const v=initPlayer(p);
    // message rate: token bucket 30/s, burst 40 (v2 client sends 20/s)
    v.moveTokens=Math.min(40, v.moveTokens + (now-v.moveTokenAt)/1000*30);
    v.moveTokenAt=now;
    if(v.moveTokens<1) return null;
    v.moveTokens-=1;
    let x=+m.x, y=+m.y||0, z=+m.z, yaw=+m.yaw||0;
    if(!isFinite(x)||!isFinite(z)||!isFinite(yaw)) return null;
    x=clamp(x,-BOUND,BOUND); z=clamp(z,-BOUND,BOUND); y=clamp(y,-2,80);
    if(p.parachuting || p.inVeh || m.chute){ // parachute (y=60) / gaadi (34 m/s) exempt
      v.anchor={x,y,z}; v.anchorAt=now; v.wasAlive=p.alive; v.airSince=0;
      p.x=x;p.y=y;p.z=z;p.yaw=yaw; v.crouch=false;
      return {x,y,z,yaw,crouch:false};
    }
    // server teleported them (join/respawn/match reset): re-anchor, no check
    if(!v.anchor || (!v.wasAlive && p.alive) || now<(v.graceUntil||0)){
      v.anchor={x,y,z}; v.anchorAt=now; v.wasAlive=p.alive;
      p.x=x;p.y=y;p.z=z;p.yaw=yaw; v.crouch=!!m.crouch;
      return {x,y,z,yaw,crouch:v.crouch};
    }
    const dt=clamp((now-v.anchorAt)/1000, 0.001, 0.5); // lag spike != speed hack
    const dx=x-v.anchor.x, dz=z-v.anchor.z, d=Math.hypot(dx,dz);
    const allowed=cfg.maxSpeed*dt + 0.7 + dt*2;        // sprint + slack
    if(d>allowed){
      const k=allowed/d; x=v.anchor.x+dx*k; z=v.anchor.z+dz*k; // rubber-band
      if(d>allowed+2.5) violation(p,'speed/teleport '+d.toFixed(1)+'m in '+dt.toFixed(2)+'s',now);
    }
    // vertical: jump apex is ~1.7m (vy 8.2, g 20); roofs are legit ground
    const rise=y-v.anchor.y;
    if(rise > 9*dt+1.2){ y=v.anchor.y+9*dt+1.2; violation(p,'vertical teleport',now); }
    if(y > groundY(x,z,y)+2.3){ if(!v.airSince) v.airSince=now;
      else if(now-v.airSince>1300){ y=groundY(x,z,y); violation(p,'fly',now); v.airSince=0; } }
    else v.airSince=0;
    v.anchor={x,y,z}; v.anchorAt=now; v.wasAlive=p.alive;
    p.x=x;p.y=y;p.z=z;p.yaw=yaw; v.crouch=!!m.crouch; // v2 client never sends crouch
    return {x,y,z,yaw,crouch:v.crouch};
  }
  // Validate a client 'shoot'. Replaces the v2 rate check; adds phase gate,
  // direction sanity and a server-side magazine + forced reload window
  // (works with the unmodified v2 client: it reloads locally for the same
  // durations, so legit players never notice).
  function checkShoot(p,m,now){
    now=now||Date.now();
    const v=initPlayer(p), w=WEAPON_RATE[m.w]?m.w:'rifle';
    const d=[+m.dx,+m.dy,+m.dz], len=Math.hypot(...d);
    if(!canFight() || !isFinite(len) || len<0.1 || len>10){ stats.shotsBlocked++; return false; }
    if(now-v.lastShotAt < WEAPON_RATE[w]*0.8){          // same tolerance as v2
      if(now-v.lastShotAt < WEAPON_RATE[w]*0.45) violation(p,'fire rate '+w,now);
      stats.shotsBlocked++; return false;
    }
    if(now < (v.reloadUntil[w]||0)){ stats.shotsBlocked++; return false; }
    v.lastShotAt=now; p.lastShot=now;
    if(--v.mags[w]<=0){ v.mags[w]=MAG[w]; v.reloadUntil[w]=now+RELOAD_MS[w]; }
    return true;
  }
  function checkChat(p,now){ now=now||Date.now(); const v=initPlayer(p);
    if(now-v.chatAt<700) return false; v.chatAt=now; return true; }

  // ---- move relay: throttling + delta suppression + batched state -----------
  // v2 cost per client: every bot 10 msg/s + every player 20 msg/s, each a
  // separate WS frame. v3: entities are marked dirty and flushed at moveHz;
  // unchanged entities are skipped (heartbeat 700ms); v3 clients (join
  // {v:3}) get ONE compact 'state' packet per flush, v2 clients keep
  // getting individual 'move' messages (with additive crouch/team fields).
  const dirty=new Set();
  let lastFlushAt=0;
  function relayMove(p){ dirty.add(p.id); }
  function flushMoves(now){
    if(now-lastFlushAt < 1000/cfg.moveHz) return;
    lastFlushAt=now;
    const changed=[]; // {p, heartbeat} - heartbeat-only = far clients still get it
    for(const p of named()){
      if(!p.alive && !dirty.has(p.id)) continue;
      const v=initPlayer(p), s=v.lastSent;
      const moved=!s || Math.hypot(p.x-s.x,p.z-s.z)>0.08 || Math.abs((p.y||0)-s.y)>0.05
        || Math.abs(p.yaw-s.yaw)>0.03 || v.crouch!==s.crouch
        || !!p.parachuting!==s.chute || (p.inVeh||null)!==s.inVeh;
      const heartbeat=!s || now-(v.lastBeatAt||0)>700; // far-client cadence
      if((moved&&dirty.has(p.id)) || heartbeat){
        v.lastSent={x:p.x,y:p.y||0,z:p.z,yaw:p.yaw,crouch:v.crouch,chute:!!p.parachuting,inVeh:p.inVeh||null,at:now};
        if(heartbeat) v.lastBeatAt=now;
        changed.push({p,heartbeat});
      }
    }
    dirty.clear();
    if(!changed.length) return;
    // Interest management: in big lobbies (>24 entities) a client gets full-
    // rate updates only within relayRadius; farther entities arrive at
    // heartbeat rate (~1.4/s) so the minimap still works and nothing pops
    // in from nowhere. Small lobbies keep exact v2 behaviour (radius inf).
    const radius=cfg.relayRadius>0?cfg.relayRadius
      :(named().length>24?80:Infinity);
    for(const c of reals()){
      if(c.sock && c.sock.writableLength>65536){ stats.drops++; continue; } // backpressure: drop moves, never kill/phase
      const mine=changed.filter(({p,heartbeat})=>
        heartbeat || dist2d(c,p)<=radius);
      if(!mine.length) continue;
      if(initPlayer(c).clientV>=3){
        ctx.sendFrame(c.sock,JSON.stringify({t:'state',ps:mine.map(({p})=>
          [p.id,r2(p.x),r2(p.y||0),r2(p.z),Math.round(p.yaw*1000)/1000,
           p.crouch?1:0,initPlayer(p).team,p.parachuting?1:0,p.inVeh||null])}));
        stats.statesSent++;
      } else for(const {p} of mine){ if(p.id===c.id) continue;
        ctx.sendFrame(c.sock,JSON.stringify({t:'move',id:p.id,x:r2(p.x),y:r2(p.y||0),
          z:r2(p.z),yaw:p.yaw,crouch:!!p.crouch,team:initPlayer(p).team,
          chute:!!p.parachuting,inVeh:p.inVeh||null}));
        stats.movesSent++; }
    }
  }

  // ---- lifecycle hooks ---------------------------------------------------------
  function onJoin(p,m){ // call after v2 sets p.name + spawn, before welcome
    const v=initPlayer(p);
    v.clientV=(m&&+m.v>=3)?3:2;
    v.host = reals().filter(q=>q.id!==p.id).length===0; // first real player = host
    if(v.host && m && m.botCount!=null) // join {botCount:10|25|50|100}, capped
      cfg.botCount=clamp(Math.round(+m.botCount)||0,0,cfg.maxBots);
    assignTeam(p, m?m.team:undefined);
    resetLoadout(p);
    if(cfg.phases && phase==='playing' && cfg.lateJoin==='spectate'){
      p.alive=false; // waits for next match; v3 client shows phase screen
    }
    if(cfg.phases && phase!=='playing'){ /* lobby/countdown/ended: harmless to walk around */ }
    broadcastAlive();
    return v;
  }
  function welcomeExtra(p){ // spread into the v2 welcome object (additive)
    const v=initPlayer(p);
    return { v:3, team:v.team, mode:cfg.mode, match:cfg.match, botCount:cfg.botCount,
             phase, ...aliveInfo() };
  }
  function onLeave(p){
    dirty.delete(p.id);
    if(initPlayer(p).host){ const next=reals().find(q=>q.id!==p.id);
      if(next) initPlayer(next).host=true; }
    broadcastAlive();
    checkWinner(Date.now());
  }
  function onKill(killer,victim){ // call at end of v2 killPlayer
    for(const b of named()) if(b.isBot && b.ai && b.ai.enemyId===victim.id){
      b.ai.enemyId=null; b.ai.state='patrol'; }
    broadcastAlive();
    checkWinner(Date.now());
  }
  function onRespawn(p){ resetLoadout(p);
    if(p.isBot && p.ai){ p.ai.mag=MAG[p.weapon||'rifle']; p.ai.state='patrol'; p.ai.enemyId=null; }
    broadcastAlive(); }
  function onShot(p){ // call inside doShoot: bots hear nearby gunfire
    const now=Date.now();
    for(const b of named()){
      if(!b.isBot || !b.ai || b.id===p.id || !b.alive) continue;
      if(b.ai.enemyId) continue;                       // already fighting
      if(!canDamage(b,p)) continue;                   // teammate's shots: ignore
      if(dist2d(b,p)<36){ b.ai.investigate={x:p.x,z:p.z,until:now+5000};
        if(b.ai.state==='patrol') b.ai.state='investigate'; }
    }
  }
  // New client->server messages. Call FIRST in handleMessage:
  //   if(v3.handle(p,m)) return;
  // Returns true if consumed. Unknown/v2 types return false (v2 handles them).
  function handle(p,m){
    if(!p.name) return false;
    const v=initPlayer(p), now=Date.now();
    // t:'grenade' gameplay.js ka hai (single grenade system) - yahan nahi
    if(m.t==='ready'){ v.ready=true; bcast({t:'phase',...phaseInfo()}); return true; }
    if(m.t==='setBots'){ if(v.host) setBotCount(m.count); return true; }
    if(m.t==='setMode'){ if(v.host && phase==='lobby') setMode(m.mode,m.match); return true; }
    if(m.t==='setTeam'){ if(phase==='lobby'){ assignTeam(p,m.team);
      bcast({t:'join',player:decoratePlayer(ctx.publicPlayer(p),p),
             scores:ctx.scoreboard?decorateScores(ctx.scoreboard()):[]}); } return true; }
    return false;
  }

  // ---- bots -------------------------------------------------------------------
  // Scale design (Yasir asked for 500; honest target is 50-100 - see notes):
  //  * think is staggered per bot and scaled by distance to the nearest real
  //    player: near = full rate, mid = 2.5x slower, far = 5x slower, and far
  //    bots also steer/shoot only on their think tick (bot-vs-bot fights far
  //    away still resolve, just coarsely - nobody can see them anyway).
  //  * perception scans are O(players) distance checks but LOS raycasts are
  //    capped to the 5 nearest candidates.
  //  * move relay is interest-managed (see flushMoves): far entities update
  //    at heartbeat rate instead of moveHz.
  //  * bots sleep entirely when no real player is online.
  const BOT_NAMES=['Sheru','Raju','Vikram','Imran','Babloo','Chotu','Munna','Gabbar',
    'Rocky','Tiger','Arjun','Kabir','Rohan','Aman','Suraj','Deepak','Nikhil','Farhan',
    'Zoya','Priya','Anjali','Kavita','Rani','Simran','Pooja','Neha','Aisha','Fatima',
    'Don','Sultan','Raja','Veer','Jai','Dev','Om','Raj','Sam','Max','Leo','Alex'];
  function botName(i){ const n=BOT_NAMES[i%BOT_NAMES.length];
    const round=Math.floor(i/BOT_NAMES.length);
    return '🤖 '+n+(round?' '+(round+1):''); } // unique-ish up to 500
  let botSeq=0;
  function initBot(bot,skillName){
    initPlayer(bot); assignTeam(bot);
    let skill=skillName||cfg.botSkill;
    if(skill==='mixed'){
      let idx=SKILL_MIX[botSeq%SKILL_MIX.length];
      const order=['rookie','normal','pro'];
      idx=order[clamp(order.indexOf(idx)+skillShift,0,2)];
      skill=idx;
    }
    botSeq++;
    bot.skill=skill;
    const roll=Math.random();
    bot.weapon=!cfg.botWeapons?'rifle'
      : (skill==='pro'&&roll<0.15)?'sniper' : roll<0.35?'pistol':'rifle';
    bot.ai={ state:'patrol', enemyId:null, enemyDist:Infinity, lastKnown:null,
      investigate:null, tx:bot.x, tz:bot.z, lootId:null, cover:null,
      reactionUntil:0, aimX:bot.x, aimZ:bot.z, burstLeft:0, nextShotAt:0,
      burstPauseUntil:0, strafeDir:Math.random()<0.5?-1:1, strafeUntil:0,
      peekUntil:0, peeking:false, nextThinkAt:Date.now()+Math.random()*300,
      lastSteerAt:Date.now(), mag:MAG[bot.weapon],
      reserve:bot.weapon==='sniper'?15:bot.weapon==='pistol'?36:60,
      reloadUntil:0, nextGrenadeAt:Date.now()+rnd(20000,40000),
      hurtAt:0, stuckAt:Date.now(), stuckX:bot.x, stuckZ:bot.z, unstuckUntil:0 };
    resetLoadout(bot);
    return bot;
  }
  const skillOf=b=>SKILLS[b.skill]||SKILLS.normal;
  function desiredBots(){
    if(cfg.botCount!=null) return clamp(Math.round(cfg.botCount),0,cfg.maxBots);
    return Math.max(2,Math.min(7,8-reals().length)); // exact v2 formula
  }
  function balanceBots(){ // replaces v2 balanceBots(); needs ctx.addBot
    if(!ctx.addBot) return 0;
    const want=desiredBots();
    let bots=named().filter(p=>p.isBot);
    // Bulk add/remove: per-bot join/leave broadcasts each carry the full
    // scoreboard, so adding 93 bots costs ~500KB/client (measured). With the
    // addBot(silent) patch (see notes) we send ONE 'joins' bulk message;
    // unpatched addBot ignores the flag and still works, just heavier.
    // Host/late joiners are unaffected either way: welcome lists everyone.
    const bulkAdd=want-bots.length>10, added=[];
    while(bots.length<want){ const b=ctx.addBot(bulkAdd); initBot(b);
      if(named().length>20){ const s=spawnPos(b); b.x=s[0]; b.z=s[1]; }
      if(ctx.terrainHeight) b.y=ctx.terrainHeight(b.x,b.z);
      bots.push(b); added.push(b); }
    if(bulkAdd&&added.length) bcast({t:'joins',
      players:added.map(b=>decoratePlayer(ctx.publicPlayer(b),b)),
      scores:ctx.scoreboard?decorateScores(ctx.scoreboard()):[]});
    while(bots.length>want){
      bots.sort((a,b)=>(a.alive?1:0)-(b.alive?1:0)); // remove dead bots first
      const b=bots.shift(), last=bots.length===want;
      if(ctx.removeBot) ctx.removeBot(b);
      else { players.delete(b.id); bcast({t:'leave',id:b.id,
        scores:last&&ctx.scoreboard?decorateScores(ctx.scoreboard()):undefined}); }
    }
    broadcastAlive();
    return bots.length;
  }
  function setBotCount(n){ // host join {botCount:10|25|50|100} or t:'setBots'
    cfg.botCount=clamp(Math.round(+n||0),0,cfg.maxBots);
    balanceBots(); bcast({t:'phase',...phaseInfo(),botCount:cfg.botCount});
    return cfg.botCount;
  }
  function spawnPos(p){ // v2 SPAWNS for small games, scattered ring for big ones
    const spawns=ctx.SPAWNS&&ctx.SPAWNS.length?ctx.SPAWNS:[[0,70]];
    if(named().length<=20) return spawns[Math.floor(Math.random()*spawns.length)];
    const z=zone(), a=Math.random()*Math.PI*2, r=rnd(20,Math.min(140,z.r*0.9));
    let x=clamp(z.x+Math.cos(a)*r,-BOUND,BOUND), zz=clamp(z.z+Math.sin(a)*r,-BOUND,BOUND);
    if(cfg.mode==='teams' && initPlayer(p).team!==null)
      zz=initPlayer(p).team===0? -Math.abs(zz)*0.7-10 : Math.abs(zz)*0.7+10;
    return collide(x,zz);
  }
  function onHurt(victim,shooter){ // patch doShoot hit branch: bots react to being shot
    if(victim.isBot && victim.ai){ victim.ai.hurtAt=Date.now();
      if(shooter) victim.ai.lastKnown={x:shooter.x,z:shooter.z,at:Date.now()}; }
  }
  // Optional doShoot patch: only nearby clients hear/see a shot (big lobbies
  // would otherwise send every bot's tracer to every phone).
  function relayShot(p,from,dir,w){
    const s=JSON.stringify({t:'shot',id:p.id,from,dir,w:w||'rifle'});
    const radius=named().length>24?78:Infinity;
    for(const c of reals()){ if(c.id===p.id) continue;
      if(dist2d(c,p)<=radius) ctx.sendFrame(c.sock,s); }
  }

  function perceive(bot,now){
    const sk=skillOf(bot), ai=bot.ai;
    const fx=-Math.sin(bot.yaw), fz=-Math.cos(bot.yaw);
    const attackers={};
    for(const b of named()) if(b.isBot&&b.ai&&b.ai.enemyId) attackers[b.ai.enemyId]=(attackers[b.ai.enemyId]||0)+1;
    const cands=[];
    for(const q of named()){
      if(q.id===bot.id||!q.alive||q.parachuting||!canDamage(bot,q)) continue;
      const d=dist2d(bot,q);
      if(d>sk.vision) continue;
      // FOV cone, unless very close or bot was just shot from somewhere
      if(d>9 && now-ai.hurtAt>2500){
        const dot=((q.x-bot.x)*fx+(q.z-bot.z)*fz)/(d||1);
        if(dot<0.26) continue; // ~75 degree half-angle
      }
      cands.push({q,d,score:d+6*(attackers[q.id]||0)}); // don't all dogpile one target
    }
    cands.sort((a,b)=>a.score-b.score);
    let enemy=null,enemyDist=Infinity;
    for(const c of cands.slice(0,5)){ // cap LOS raycasts per think (perf)
      const chest=(c.q.y||0)+(initPlayer(c.q).crouch?0.75:1.2);
      if(!losBlocked(bot.x,eyeY(bot),bot.z, c.q.x,chest,c.q.z)){
        enemy=c.q; enemyDist=c.d; break; }
    }
    if(enemy){
      if(ai.enemyId!==enemy.id){ ai.reactionUntil=now+rnd(sk.reaction[0],sk.reaction[1]);
        ai.aimX=enemy.x; ai.aimZ=enemy.z; ai.burstLeft=0; }
      ai.enemyId=enemy.id; ai.enemyDist=enemyDist;
      ai.lastKnown={x:enemy.x,z:enemy.z,at:now};
    } else { ai.enemyId=null; ai.enemyDist=Infinity; }
    return enemy;
  }
  function findCover(bot,fromX,fromZ){
    const z=zone(); let best=null,bestScore=Infinity;
    for(const c of coverPoints){
      const d=Math.hypot(c.x-bot.x,c.z-bot.z);
      if(d>28) continue;
      if(Math.hypot(c.x-z.x,c.z-z.z)>z.r) continue;
      // cover only counts if it actually blocks the enemy's view of a crouched bot
      if(!losBlocked(fromX,1.6,fromZ, c.x,0.75,c.z)) continue;
      const score=d+Math.hypot(c.x-fromX,c.z-fromZ)*0.15;
      if(score<bestScore){ bestScore=score; best=c; }
    }
    return best;
  }
  function think(bot,now){
    const sk=skillOf(bot), ai=bot.ai, z=zone();
    const enemy=canFight()?perceive(bot,now):null;
    const outsideZone=Math.hypot(bot.x-z.x,bot.z-z.z)>z.r-2;
    const reloading=ai.mag<=0&&ai.reserve>0;
    ai.wantCrouch=false;
    // --- state selection, highest priority first ---
    const medPk = bot.hp<sk.lootHp ? nearestPickup(bot,'med',48) : null;
    const ammoPk = (ai.reserve<=0&&ai.mag<8) ? nearestPickup(bot,'ammo',55) : null;
    if(outsideZone){ ai.state='rotate';
      ai.tx=z.x+rnd(-0.35,0.35)*z.r; ai.tz=z.z+rnd(-0.35,0.35)*z.r; }
    else if(medPk && (!enemy || ai.enemyDist>18 || bot.hp<30)){
      ai.state='loot'; ai.lootId=medPk.id; ai.tx=medPk.x; ai.tz=medPk.z; }
    else if(ammoPk && !enemy){ ai.state='loot'; ai.lootId=ammoPk.id; ai.tx=ammoPk.x; ai.tz=ammoPk.z; }
    else if(enemy && bot.hp<28 && Math.random()<sk.coverUse){
      const c=findCover(bot,enemy.x,enemy.z);
      if(c){ ai.state='cover'; ai.cover=c; ai.tx=c.x; ai.tz=c.z; }
      else ai.state='engage';
    }
    else if(enemy && (reloading||bot.hp<45) && Math.random()<sk.coverUse){
      const c=findCover(bot,enemy.x,enemy.z);
      if(c && Math.hypot(c.x-bot.x,c.z-bot.z)<16){ ai.state='cover'; ai.cover=c; ai.tx=c.x; ai.tz=c.z; }
      else ai.state='engage';
    }
    else if(enemy) ai.state='engage';
    else if(ai.lastKnown && now-ai.lastKnown.at<4500){
      ai.state='investigate'; ai.tx=ai.lastKnown.x; ai.tz=ai.lastKnown.z; }
    else if(ai.investigate && now<ai.investigate.until){
      ai.state='investigate'; ai.tx=ai.investigate.x; ai.tz=ai.investigate.z; }
    else { ai.state='patrol';
      if(Math.hypot(ai.tx-bot.x,ai.tz-bot.z)<3 || Math.random()<0.25){
        // squad cohesion: teams bots patrol near a teammate, not alone
        let cx=z.x,cz=z.z;
        if(cfg.mode==='teams'){
          const mates=named().filter(p=>p.id!==bot.id&&p.alive&&initPlayer(p).team===initPlayer(bot).team);
          if(mates.length){ const m=mates[Math.floor(Math.random()*mates.length)]; cx=m.x;cz=m.z; }
        }
        const rr=Math.min(z.r*0.8,110);
        ai.tx=clamp(cx+rnd(-rr,rr),-(BOUND-6),BOUND-6); ai.tz=clamp(cz+rnd(-rr,rr),-(BOUND-6),BOUND-6);
        const s=collide(ai.tx,ai.tz); ai.tx=s[0]; ai.tz=s[1];
      }
    }
    // --- rare grenade: enemy pinned behind cover / clustered / crouched ---
    if(enemy && sk.grenade>0 && now>ai.nextGrenadeAt && initPlayer(bot).grenades>0
       && ai.enemyDist>11 && ai.enemyDist<28 && Math.random()<0.4*sk.grenade){
      const clustered=named().filter(q=>q.alive&&canDamage(bot,q)
        &&Math.hypot(q.x-enemy.x,q.z-enemy.z)<5).length>=2;
      const behindCover=losBlocked(bot.x,eyeY(bot),bot.z,enemy.x,(enemy.y||0)+0.6,enemy.z);
      const mateNear=cfg.mode==='teams'&&named().some(q=>q.id!==bot.id&&q.alive
        &&initPlayer(q).team===initPlayer(bot).team&&Math.hypot(q.x-enemy.x,q.z-enemy.z)<7);
      if((clustered||behindCover||initPlayer(enemy).crouch) && !mateNear){
        if(throwGrenade(bot,grenadeVelTo(bot,enemy.x+rnd(-1.5,1.5),enemy.z+rnd(-1.5,1.5),1.15)))
          ai.nextGrenadeAt=now+rnd(28000,45000);
      }
    }
    return enemy;
  }

  function tryBotShoot(bot,enemy,now){
    const sk=skillOf(bot), ai=bot.ai, w=bot.weapon||'rifle';
    if(!enemy || !canFight() || now<ai.reactionUntil || now<ai.nextShotAt
       || now<ai.burstPauseUntil || now<ai.reloadUntil) return;
    if(w==='sniper'&&ai.enemyDist<16) return;
    if(w==='pistol'&&ai.enemyDist>26) return;
    if(ai.mag<=0){ if(ai.reserve>0) ai.reloadUntil=now+RELOAD_MS[w]; return; }
    if(ai.burstLeft<=0) ai.burstLeft=Math.round(rnd(sk.burst[0],sk.burst[1]));
    const crouchT=initPlayer(enemy).crouch;
    const aimY=(enemy.y||0)+(crouchT?0.8:1.0); // v3.1 bot sar par aim hi nahi karta
    let d=[ai.aimX-bot.x, aimY-eyeY(bot), ai.aimZ-bot.z];
    const l=Math.hypot(...d)||1; d=d.map(v=>v/l);
    let spread=sk.spread+ai.enemyDist*0.0026; // v3.1 door se bot aur miss kare         // farther = less accurate
    if(initPlayer(bot).crouch) spread*=0.7;            // crouch = steadier
    d=d.map(v=>v+(Math.random()*2-1)*spread);
    ctx.doShoot(bot,d,w);                              // v2 authoritative hitscan
    ai.mag--; ai.burstLeft--;
    ai.nextShotAt=now+WEAPON_RATE[w]*rnd(0.95,1.2);
    if(ai.burstLeft<=0) ai.burstPauseUntil=now+rnd(sk.burstPause[0],sk.burstPause[1]);
    if(ai.mag<=0&&ai.reserve>0) ai.reloadUntil=now+RELOAD_MS[w];
  }
  function steer(bot,now){
    const sk=skillOf(bot), ai=bot.ai, v=initPlayer(bot);
    const dt=clamp((now-ai.lastSteerAt)/1000,0.001,1.2); ai.lastSteerAt=now;
    // reload completion
    if(ai.reloadUntil && now>=ai.reloadUntil && ai.mag<=0){
      ai.mag=Math.min(MAG[bot.weapon||'rifle'],ai.reserve); ai.reserve-=ai.mag;
      ai.reloadUntil=0;
    }
    const enemy=ai.enemyId?players.get(ai.enemyId):null;
    const enemyAlive=enemy&&enemy.alive?enemy:null;
    if(enemyAlive){ // aim smoothing = tracking lag (skill-based)
      const k=1-Math.exp(-sk.track*dt);
      ai.aimX+=(enemyAlive.x-ai.aimX)*k; ai.aimZ+=(enemyAlive.z-ai.aimZ)*k;
      ai.enemyDist=dist2d(bot,enemyAlive);
    }
    let mx=0,mz=0,speed=sk.speed*0.85;
    // v3.1: bot dheere mudta hai (max ~1.1 rad/s), instant snap nahi
    const turnToward=(tx,tz)=>{ const want=Math.atan2(-(tx-bot.x),-(tz-bot.z));
      let d=want-bot.yaw; while(d>Math.PI)d-=Math.PI*2; while(d<-Math.PI)d+=Math.PI*2;
      const maxTurn=1.1*dt; bot.yaw+=Math.max(-maxTurn,Math.min(maxTurn,d)); };
    const toTarget=()=>{ const dx=ai.tx-bot.x,dz=ai.tz-bot.z,l=Math.hypot(dx,dz)||1;
      return [dx/l,dz/l,l]; };
    if(ai.state==='engage'&&enemyAlive){
      const range=bot.weapon==='pistol'?[6,12]:bot.weapon==='sniper'?[26,42]:sk.range;
      const dx=(enemyAlive.x-bot.x)/(ai.enemyDist||1), dz=(enemyAlive.z-bot.z)/(ai.enemyDist||1);
      if(now>ai.strafeUntil){ ai.strafeDir=Math.random()<0.5?-1:1;
        ai.strafeUntil=now+rnd(sk.strafeFlip[0],sk.strafeFlip[1]); }
      const radial=ai.enemyDist>range[1]?1:ai.enemyDist<range[0]?-0.85:0;
      mx=dx*radial+(-dz)*ai.strafeDir*0.8; mz=dz*radial+dx*ai.strafeDir*0.8;
      speed=sk.speed;
      v.crouch=ai.enemyDist>30&&Math.random()<0.02?true:(ai.enemyDist<=30?false:v.crouch);
      turnToward(enemyAlive.x,enemyAlive.z);
    } else if(ai.state==='cover'){
      const [dx,dz,l]=toTarget();
      if(l>1.1){ mx=dx;mz=dz;speed=sk.speed*1.1;v.crouch=false;
        turnToward(bot.x+dx,bot.z+dz); }
      else { // at cover: crouch-hide / stand-peek cycle
        if(now>ai.peekUntil){ ai.peeking=!ai.peeking;
          ai.peekUntil=now+(ai.peeking?rnd(700,1200):rnd(800,1600)); }
        v.crouch=!ai.peeking;
        if(ai.peeking){ mx=ai.strafeDir*0.5; mz=0; } // lean out sideways
        const fx=enemyAlive?enemyAlive.x:(ai.lastKnown?ai.lastKnown.x:ai.tx);
        const fz=enemyAlive?enemyAlive.z:(ai.lastKnown?ai.lastKnown.z:ai.tz);
        turnToward(fx,fz);
      }
    } else if(ai.state==='loot'){
      const pk=pickups[ai.lootId];
      if(!pk||!pk.active){ ai.state='patrol'; }
      else { ai.tx=pk.x; ai.tz=pk.z;
        const [dx,dz,l]=toTarget(); mx=dx;mz=dz;speed=sk.speed*1.15;v.crouch=false;
        if(enemyAlive) turnToward(enemyAlive.x,enemyAlive.z);
        else turnToward(bot.x+dx,bot.z+dz);
        if(l<2.2) takePickup(bot,pk);
      }
    } else { // patrol / rotate / investigate
      const [dx,dz,l]=toTarget();
      if(l>2){ mx=dx;mz=dz; v.crouch=false; turnToward(bot.x+dx,bot.z+dz); }
      if(ai.state==='rotate') speed=sk.speed*1.15;
    }
    // separation: don't stack on allies (matters a lot at 50-100 bots)
    for(const q of named()){
      if(q.id===bot.id||!q.alive) continue;
      const d=dist2d(bot,q);
      if(d<1.7&&d>0.01){ mx+=(bot.x-q.x)/d*0.7; mz+=(bot.z-q.z)/d*0.7; }
    }
    // stuck detection: pushing into a building -> sidestep for a moment
    if(now-ai.stuckAt>800){
      const moved=Math.hypot(bot.x-ai.stuckX,bot.z-ai.stuckZ);
      if(Math.hypot(mx,mz)>0.3&&moved<0.25) ai.unstuckUntil=now+650;
      ai.stuckAt=now; ai.stuckX=bot.x; ai.stuckZ=bot.z;
    }
    if(now<ai.unstuckUntil){ const t=mx; mx=-mz*ai.strafeDir; mz=t*ai.strafeDir;
      if(Math.hypot(mx,mz)<0.1){ mx=ai.strafeDir; mz=0; } }
    const ml=Math.hypot(mx,mz);
    if(ml>0.05){
      const sp=speed*(v.crouch?0.55:1);
      const nx=bot.x+mx/ml*sp*dt, nz=bot.z+mz/ml*sp*dt;
      const c=collide(nx,nz); bot.x=c[0]; bot.z=c[1];
    }
    if(ctx.terrainHeight) bot.y=ctx.terrainHeight(bot.x,bot.z);
    // return fire even while looting/covering (peek only when standing)
    if(enemyAlive && (ai.state==='engage'||ai.state==='loot'
       ||(ai.state==='cover'&&ai.peeking)))
      tryBotShoot(bot,enemyAlive,now);
    relayMove(bot);
  }

  // ---- main tick ---------------------------------------------------------------
  let timer=null,lastTickAt=0,lastStatsAt=0;
  function tick(now){
    now=now||Date.now();
    const t0=process.hrtime.bigint();
    const dtMs=lastTickAt?clamp(now-lastTickAt,1,100):cfg.tickMs;
    lastTickAt=now; stats.ticks++;
    phaseTick(now);
    grenadeTick(dtMs);
    const realList=reals();
    const sleep=cfg.botsSleepWhenEmpty&&realList.length===0;
    if(!sleep){
      for(const bot of named()){
        if(!bot.isBot||!bot.alive) continue;
        if(!bot.ai) initBot(bot);
        // distance to nearest real player decides update rate (scale key)
        let dReal=Infinity;
        for(const r of realList) dReal=Math.min(dReal,dist2d(bot,r));
        const tier=dReal<38?0:dReal<75?1:2;          // near / mid / far
        const thinkDue=now>=bot.ai.nextThinkAt;
        if(thinkDue){
          think(bot,now);
          const mul=tier===0?1:tier===1?2.5:5;
          bot.ai.nextThinkAt=now+skillOf(bot).thinkMs*mul*rnd(0.85,1.2);
        }
        if(tier<2||thinkDue) steer(bot,now);          // far bots steer on think only
      }
    }
    flushMoves(now);
    stats.tickMsTotal+=Number(process.hrtime.bigint()-t0)/1e6;
    if(cfg.logStatsMs&&now-lastStatsAt>cfg.logStatsMs){ lastStatsAt=now;
      console.log('[v3] stats',JSON.stringify(api.stats())); }
  }
  function start(){ if(timer) return; balanceBots();
    timer=setInterval(()=>tick(Date.now()),cfg.tickMs);
    console.log('[v3] bots+server module started: mode='+cfg.mode,
      'match='+cfg.match,'bots='+(cfg.botCount==null?'auto(<=7)':cfg.botCount),
      'cap='+cfg.maxBots); }
  function stop(){ if(timer){ clearInterval(timer); timer=null; } }

  const api={ config:cfg, start, stop, tick, balanceBots, setBotCount, botName,
    initBot, initPlayer, onJoin, onLeave, onKill, onRespawn, onHurt, onShot,
    handle, checkMove, checkShoot, checkChat, relayMove, relayShot,
    takePickup, throwGrenade, canDamage, eyeY, hitSpheres,
    decoratePlayer, decorateScores, scoresForBroadcast, welcomeExtra, aliveInfo, broadcastAlive,
    phaseInfo, setMode, respawnDelay, zoneActive, canFight, spawnPos,
    get phase(){ return phase; },
    stats(){ return {...stats, phase, mode:cfg.mode, match:cfg.match,
      players:named().length, bots:named().filter(p=>p.isBot).length,
      avgTickMs:stats.ticks?Math.round(stats.tickMsTotal/stats.ticks*100)/100:0}; } };
  return api;
}

module.exports={ createV3, SKILLS, DEFAULTS, buildCoverPoints, MAG, RELOAD_MS };
