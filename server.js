// ============================================================================
// Yasir Gun Fight 3D v3 - Server (koi npm install nahi chahiye, sirf Node.js)
// Chalao: node server.js   phir browser me http://localhost:3000
//
// SINGLE-OWNER table (QA P0 decisions, qa-checklist.md):
//   Grenades ........ gameplay.js (player + bot dono grenadeThrow/explosion)
//   Pickups (human).. gameplay.js medkit item (H = 3s heal); bots internal
//                     instant-heal loot sirf bots ke liye (takePickup)
//   Weapons ......... gameplay.js WEAPONS_V3 ek hi table (6 weapons);
//                     bots-server rate/mag/reload wahi se leta hai
//   Crouch .......... p.crouch ek hi field; hitSpheres gameplay wale
//   Move relay ...... bots-server flushMoves (state batch) chute/inVeh ke saath;
//                     koi dusra move broadcast nahi (broadcast() t:'move' drop)
//   Match ........... BR phases (lobby->countdown->playing->ended), solo=ffa,
//                     squad=teams (host ke join mode se), botCount host join
//                     se 10/25/50/100 (default 25, cap 100)
//   Map ............. map.js pure-data block neeche (320x320, BOUND 156)
// Files: gameplay.js + bots-server.js server ke saath, public/ me
//        index.html + ui.js + map.js + gameplay.js
// ============================================================================
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { createServerGameplay, WEAPONS_V3 } = require('./gameplay');
const { createV3 } = require('./bots-server');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg' };

// ---- map.js pure-data block (server copy, map worker) ----
//   BOUND = MAP_BOUND, BOXES = MAP_BOXES, SPAWNS = SPAWN_POINTS,

const MAP_SIZE = 320;          // playable square is MAP_SIZE x MAP_SIZE
const MAP_BOUND = 156;         // player clamp: |x|,|z| <= 156 (v2 was 78)
const RIVER_X = 62;            // river runs north-south at x = 62
const RIVER_HALF = 9;          // water band roughly x 53..71

// deterministic RNG so every client + server builds the identical map
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);
  t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
const rng = mulberry32(20261219);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const lerp=(a,b,t)=>a+(b-a)*t;
const sstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};

// Roads as rects [cx, cz, w, d]. Used for: drawing, tree clearing,
// terrain flattening, minimap. Horizontal roads crossing the river are
// drawn in two segments with a bridge deck over the gap.
const ROAD_RECTS = [
  [0,0,320,9],        // main east-west highway (main bridge at river)
  [-10,0,9,320],      // main north-south road
  [-100,-62,9,124],[-68,-62,9,124],[-36,-62,9,124],   // city verticals
  [-68,-100,112,9],[-68,-68,112,9],[-68,-36,112,9],   // city horizontals
  [4,-130,260,8],     // north road (footbridge at river)
  [108,-62,8,124],    // camp road (north-south, east bank)
  [108,-72,56,8],     // camp street
  [-68,92,116,8],     // village road (east-west)
  [-100,62,8,124],    // village road (north-south)
  [4,124,212,8],      // south road (footbridge at river)
  [104,62,8,124],     // farm road (north-south)
  [104,98,64,8],      // farm street
];

// Flat building areas [cx, cz, halfW, halfD, feather, targetY].
// Terrain blends to targetY inside these (city/village/camp/farm = 0,
// NE hilltop tower plateau = 8.6).
const FLAT_ZONES = [
  [-68,-68,57,57,12,0],     // Yasir City
  [-100,92,36,34,14,0],     // village
  [108,-72,38,36,14,0],     // military camp
  [104,100,38,34,14,0],     // farm
  [-42,18,20,16,10,0],      // gas station
  [-24,26,12,12,10,0],      // south watch-tower clearing
  [142,-146,9,9,6,8.6],     // NE hilltop plateau (tower)
  [-56,120,16,16,8,0],      // pond clearing
];

// Hills [x, z, radius, height] — smooth domes, flattened near roads/zones.
const HILLS = [
  [142,-146,54,9.5],   // NE hill (tower on top)
  [-138,-138,46,8],    // NW hill
  [24,142,46,7],       // south-center hill
  [-138,26,46,6],      // west hill
  [144,146,44,7.5],    // SE corner hill
  [138,30,44,5.5],     // east hill
  [-30,-140,44,5],     // north-center rise
];
const POND = {x:-56, z:120, r:13};

function rectDist(x,z,cx,cz,hw,hd){
  const dx=Math.max(Math.abs(x-cx)-hw,0), dz=Math.max(Math.abs(z-cz)-hd,0);
  return Math.hypot(dx,dz);
}
// Ground height of the terrain itself (no buildings/props).
// Client: groundHeightAt() below combines this with colliders.
// Server: bots/spawns use this for their y.
function terrainHeight(x,z){
  let h=0;
  for(const [hx,hz,r,hh] of HILLS){
    const d=Math.hypot(x-hx,z-hz)/r;
    if(d<1) h+=hh*Math.pow(Math.cos(d*Math.PI)*0.5+0.5,1.25);
  }
  h+=Math.sin(x*0.045)*Math.cos(z*0.05)*0.45
    +Math.sin(x*0.013+2.1)*Math.cos(z*0.017)*0.7;      // gentle rolling
  // flatten near building zones and roads
  for(const [cx,cz,hw,hd,feather,ty] of FLAT_ZONES){
    const k=1-sstep(0,feather,rectDist(x,z,cx,cz,hw,hd));
    if(k>0) h=lerp(h,ty,k);
  }
  for(const [cx,cz,w,d] of ROAD_RECTS){
    const k=1-sstep(0,11,rectDist(x,z,cx,cz,w/2,d/2));
    if(k>0) h=lerp(h,0,k);
  }
  // river channel (wadeable, ~1.7 deep, water surface at y=-0.35)
  const rt=Math.abs(x-RIVER_X);
  h=lerp(h,-1.7,1-sstep(9,17,rt));
  // village pond dip
  const pd=Math.hypot(x-POND.x,z-POND.z);
  h=lerp(h,-0.9,1-sstep(7,14,pd));
  return h;
}

// ---- City buildings [x, z, w, d, h, style, sign?]
// style: 0 office glass, 1 apartment, 2 brick, 3 shop, 4 hospital
// South row (z=-20) are low shops with roof stairs (sniper spots).
const BUILDINGS = [
  [-114,-114,16,16,11,2],[-114,-84,16,18,9,1],[-114,-52,16,18,13,0],[-114,-20,16,16,7,3,'CAFE'],
  [-84,-114,20,16,15,0],[-84,-84,20,20,21,0,'YASIR TOWER'],[-84,-52,20,18,17,1],[-84,-20,20,16,6,3,'PIZZA'],
  [-52,-114,20,16,12,1],[-52,-84,20,20,19,4,'HOSPITAL'],[-52,-52,20,18,16,0],[-52,-20,20,16,6,3,'BANK'],
  [-23,-114,13,16,10,2],[-23,-84,13,18,14,1],[-23,-52,13,18,11,2],[-23,-20,13,16,8,3,'GYM'],
];
// ---- Village houses [x, z, w, d, h, colourIdx] (+ church, taller)
const HOUSES = [
  [-116,78,10,8,5.2,0],[-84,78,9,8,4.8,1],[-118,104,10,8,5.4,2],[-82,104,9,7,4.6,3],
  [-112,116,10,8,5.0,1],[-88,116,9,8,5.2,0],[-126,90,8,10,5.0,2],[-74,90,8,10,4.8,3],
  [-122,66,9,8,4.6,0],[-78,66,9,8,5.0,2],
];
const CHURCH = [-100,64,11,15,9];            // spire visual on top
const WAREHOUSES = [                          // military camp [x,z,w,d,h]
  [92,-90,20,12,7],[124,-90,20,12,7],[108,-50,24,12,8],
];
const BARN = [88,112,16,11,8];
const SILO = [100,112,3.2,11];                // x,z,radius,h
const FARMHOUSE = [124,84,11,9,5.5];
const GAS_SHOP = [-50,24,14,10,5];
const GAS_CANOPY = [-33,15,17,11,5.4];        // x,z,w,d,topY (baseY 4.9)
// Shipping containers [x, z, rotated90, colourIdx] — stackable cover
const CONTAINERS = [
  [86,-64,0,0],[86,-60.8,0,1],[86,-64,0,2,2.6],   // 5th = baseY (stacked)
  [96,-64,0,3],[118,-64,0,1],[118,-60.8,0,0],
  [130,-52,1,2],[130,-40,1,3],[84,-38,0,1],
  [-128,-36,1,0],[-128,-24,1,2],                    // city west alley
  [70,116,0,3],[70,119.2,0,0],                      // south bridge east end
  [-64,84,0,1],                                     // village east
];
// Watch towers [x, z] — platform top = terrain+7, switchback stairs south
const TOWERS = [[132,-64],[-124,74],[142,-146],[-24,26]];
// Bridges over the river: [z, deckWidth, deckTopY, kind]
const BRIDGES = [[0,10,2.8,'road'],[-130,3.6,2.4,'foot'],[124,3.6,2.4,'foot']];
const FOUNTAIN = [-10,0];                     // plaza roundabout centre
const WELL = [-90,84];
const HELIPAD = [88,-52];
const WINDMILL = [136,74];

// Parked car wrecks (visual cover, NOT drivable) [x, z, rotated90, colourIdx]
const PARKED_CARS = [
  [-68,-44,1,0],[-44,-68,0,1],[-100,-28,1,2],[-16,14,1,3],
  [-92,92,0,4],[116,-72,0,5],[96,98,1,1],[-36,8,0,2],[76,0,0,0],
];
// Concrete barriers [x, z, length, dir] dir 0 = along x, 1 = along z
const BARRIERS = [
  [-10,-16,6,0],[-10,18,6,0],[24,0,6,1],[-52,-36,7,0],[-84,-68,7,1],
  [44,-130,6,1],[80,124,6,1],[108,-34,8,0],[-100,74,6,0],[62,44,6,1],
  [20,92,7,0],[-140,-68,6,1],
];
// Sandbag walls [x, z, length, dir]
const SANDBAGS = [
  [96,-72,7,0],[120,-72,7,0],[108,-58,6,1],[88,-80,6,1],[128,-80,6,1],
  [-24,18,6,0],[-16,32,6,1],[48,6,6,1],[76,-6,6,1],[-112,92,6,1],
];
// Fence segments [x1, z1, x2, z2] (axis-aligned, jumpable h=1.1)
const FENCES = [
  // camp perimeter (gates left open on south + west)
  [78,-100,138,-100],[138,-100,138,-40],[78,-100,78,-76],[78,-64,78,-40],
  [78,-40,100,-40],[116,-40,138,-40],
  // farm fields + yard
  [74,76,102,76],[74,76,74,94],[102,76,102,94],
  [110,102,138,102],[110,102,110,122],[138,102,138,122],
  [80,120,108,120],
  // village yards
  [-122,84,-110,84],[-90,84,-78,84],[-122,98,-110,98],[-90,98,-78,98],
  [-106,122,-94,122],
  // gas station back lot
  [-58,32,-24,32],[-58,32,-58,18],
];
// Crate stacks [x, z, levels] — each level is a 1.3 cube collider
const CRATE_SPOTS = [
  [0,8,2],[4,10,1],[-20,8,2],[14,-10,1],[-68,-60,2],[-60,-76,1],[-92,-44,2],
  [-44,-92,1],[-108,-68,1],[-28,-44,2],[30,14,1],[-40,34,2],[92,-70,2],
  [104,-80,1],[124,-58,2],[82,-46,1],[118,-96,1],[-96,84,1],[-106,100,2],
  [92,104,1],[116,92,2],[48,-8,2],[78,8,1],[44,118,1],[84,-118,2],
  [-136,40,1],[136,52,2],[16,-96,1],[-16,64,2],[128,116,1],[-64,-128,1],
];
// Barrel clusters [x, z, count]
const BARREL_SPOTS = [
  [-26,12,4],[18,-14,3],[-76,-30,4],[-56,-64,3],[98,-66,5],[132,-96,4],
  [84,-56,3],[-104,72,3],[94,120,4],[-44,28,3],[52,10,3],[72,-14,4],
  [-132,-52,3],[24,120,3],[120,64,3],[-72,108,3],
];
// Hay bales in/near farm fields [x, z, rotated90]
const HAY = [[82,84,0],[90,88,1],[96,80,0],[116,110,1],[126,114,0],[120,106,1],
             [84,124,0],[132,92,1],[-70,104,0],[98,66,1]];
// Crop fields [cx, cz, w, d] (visual only)
const FIELDS = [[88,85,26,16],[124,112,26,18]];
// Street lamps: generated along main roads in placements below.
const SIGNS = [ // [x, z, text, yaw] big roadside boards
  [-1,-20,'YASIR CITY',Math.PI],[100,-36,'MILITARY CAMP',0],
  [-92,80,'VILLAGE',Math.PI/2],[44,-122,'NORTH BRIDGE',Math.PI],
];

// ---- generated placements (seeded => identical everywhere) ----
function insideRect(x,z,cx,cz,hw,hd,pad){return Math.abs(x-cx)<hw+pad&&Math.abs(z-cz)<hd+pad;}
function clearOf(x,z,pad){
  if(Math.abs(x)>MAP_BOUND-3||Math.abs(z)>MAP_BOUND-3) return false;
  if(Math.abs(x-RIVER_X)<RIVER_HALF+3.5) return false;                 // river
  if(Math.hypot(x-POND.x,z-POND.z)<POND.r+2) return false;             // pond
  for(const [cx,cz,w,d] of ROAD_RECTS) if(insideRect(x,z,cx,cz,w/2,d/2,pad)) return false;
  for(const b of BUILDINGS) if(insideRect(x,z,b[0],b[1],b[2]/2,b[3]/2,pad+1)) return false;
  for(const b of HOUSES) if(insideRect(x,z,b[0],b[1],b[2]/2,b[3]/2,pad+1)) return false;
  for(const b of WAREHOUSES) if(insideRect(x,z,b[0],b[1],b[2]/2,b[3]/2,pad+1)) return false;
  if(insideRect(x,z,CHURCH[0],CHURCH[1],CHURCH[2]/2,CHURCH[3]/2,pad+1)) return false;
  if(insideRect(x,z,BARN[0],BARN[1],BARN[2]/2,BARN[3]/2,pad+1)) return false;
  if(insideRect(x,z,FARMHOUSE[0],FARMHOUSE[1],FARMHOUSE[2]/2,FARMHOUSE[3]/2,pad+1)) return false;
  if(insideRect(x,z,GAS_SHOP[0],GAS_SHOP[1],GAS_SHOP[2]/2,GAS_SHOP[3]/2,pad+1)) return false;
  for(const [cx,cz,w,d] of FIELDS) if(insideRect(x,z,cx,cz,w/2,d/2,1)) return false;
  for(const [tx,tz] of TOWERS) if(Math.hypot(x-tx,z-tz)<9) return false;
  if(Math.hypot(x-FOUNTAIN[0],z-FOUNTAIN[1])<8) return false;
  if(Math.hypot(x-HELIPAD[0],z-HELIPAD[1])<9) return false;
  return true;
}
// forest cluster centres [x,z,radius] — trees denser here, sparse in city
const FORESTS=[[-128,-120,44],[-136,30,40],[16,132,42],[136,36,38],[132,-120,40],
               [-60,132,34],[36,-132,36],[-140,120,36],[140,132,36],[30,60,30]];
const TREES=[];   // {x,z,s,type} type 0=pine cone, 1=round
for(let i=0;i<1400&&TREES.length<210;i++){
  let x,z;
  if(rng()<0.72){const f=FORESTS[(rng()*FORESTS.length)|0];
    const a=rng()*Math.PI*2,r=Math.sqrt(rng())*f[2];
    x=f[0]+Math.cos(a)*r; z=f[1]+Math.sin(a)*r;
  }else{x=(rng()*2-1)*152; z=(rng()*2-1)*152;}
  if(!clearOf(x,z,1.6)) continue;
  if(insideRect(x,z,-68,-68,58,58,0)&&rng()<0.88) continue;   // city: few trees
  if(insideRect(x,z,108,-72,34,32,0)&&rng()<0.8) continue;    // camp: few
  if(TREES.some(t=>Math.hypot(t.x-x,t.z-z)<3.4)) continue;
  TREES.push({x,z,s:0.85+rng()*0.75,type:rng()<0.55?0:1});
}
const ROCKS=[];   // {x,z,s,ry} big ones (s>1.05) get colliders
for(let i=0;i<700&&ROCKS.length<52;i++){
  const x=(rng()*2-1)*154,z=(rng()*2-1)*154;
  if(Math.abs(x-RIVER_X)>RIVER_HALF+2&&!clearOf(x,z,1)) continue;
  if(Math.abs(x-RIVER_X)<=RIVER_HALF+2&&rng()<0.5) continue;  // some in river
  ROCKS.push({x,z,s:0.45+rng()*1.25,ry:rng()*Math.PI*2});
}
const LAMPS=[];   // {x,z,ry} along main roads, alternating sides
for(let t=-144;t<=144;t+=24){
  if(Math.abs(t-RIVER_X)>14) LAMPS.push({x:t,z:-6.2,ry:0},{x:t+12,z:6.2,ry:Math.PI});
  LAMPS.push({x:-16.2,z:t,ry:Math.PI/2},{x:-3.8,z:t+12,ry:-Math.PI/2});
}
for(let t=-120;t<=-24;t+=24) LAMPS.push({x:-68+6.2,z:t,ry:-Math.PI/2});
const BARRELS=[]; // {x,z,c} individual barrels from clusters
for(const [bx,bz,n] of BARREL_SPOTS)
  for(let i=0;i<n;i++) BARRELS.push({x:bx+(rng()*2-1)*1.1,z:bz+(rng()*2-1)*1.1,c:(rng()*4)|0});
const CRATES=[];  // {x,y,z,s,ry} individual crates from stacks
for(const [cx,cz,levels] of CRATE_SPOTS){
  const gy=terrainHeight(cx,cz);
  for(let l=0;l<levels;l++) CRATES.push({x:cx,y:gy+0.65+l*1.3,z:cz,s:1.3,ry:(l%2)*0.12});
  if(levels>1&&rng()<0.7) CRATES.push({x:cx+1.45,y:gy+0.65,z:cz+0.4,s:1.3,ry:0.3});
}

// ---- stairs: step colliders + visual step transforms ----
// Axis-aligned straight flight. Rise <=0.45/step so the v2 step-up rule
// (groundY accepts top <= y+0.55) lets players walk up without jumping.
const STEP_BOXES=[];    // colliders
const STEP_VISUALS=[];  // {x,y,z,w,d} top surface of each step
const STAIR_FLIGHTS=[]; // {x1,z1,y1,x2,z2,y2,w} for slanted stringer visual
function addStairs(x,z,dx,dz,startY,endY,width){
  const rise=endY-startY, n=Math.max(1,Math.ceil(rise/0.45)), stepRise=rise/n, run=0.8;
  for(let i=0;i<n;i++){
    const cx=x+dx*(i+0.5)*run, cz=z+dz*(i+0.5)*run, top=startY+stepRise*(i+1);
    const w=dx!==0?run:width, d=dx!==0?width:run;
    STEP_BOXES.push([cx,cz,w,d,top,top-0.55]);
    STEP_VISUALS.push({x:cx,y:top,z:cz,w:dx!==0?run+0.12:width,d:dx!==0?width:run+0.12});
  }
  STAIR_FLIGHTS.push({x1:x,z1:z,y1:startY,x2:x+dx*n*run,z2:z+dz*n*run,y2:endY,w:width});
  return [x+dx*n*run, z+dz*n*run];
}
// roof stairs for low city shops (along back/north wall, D-block east wall)
addStairs(-121,-29.2, 1,0, 0,7, 1.3);    // CAFE roof (h7)
addStairs(-93,-29.2, 1,0, 0,6, 1.3);     // PIZZA roof (h6)
addStairs(-61,-29.2, 1,0, 0,6, 1.3);     // BANK roof (h6)
addStairs(-15.2,-12.4, 0,-1, 0,8, 1.3);  // GYM roof (h8, east wall)
// bridge approaches (stepped ramps under smooth wedge visual)
for(const [bz,bw,deckY] of BRIDGES){
  const len=Math.ceil(deckY/0.45)*0.8;         // approach length
  addStairs(46-len,bz, 1,0, 0,deckY, bw);      // west approach, ends at deck
  addStairs(78+len,bz, -1,0, 0,deckY, bw);     // east approach, ends at deck
}
// watch-tower switchback stairs (two flights + landing, south side)
const TOWER_INFO=[]; // {x,z,baseY,topY}
for(const [tx,tz] of TOWERS){
  const baseY=terrainHeight(tx,tz), topY=baseY+7;
  TOWER_INFO.push({x:tx,z:tz,baseY,topY});
  addStairs(tx+3.4,tz+4.85, -1,0, baseY,baseY+3.5, 1.4);   // flight A westward
  addStairs(tx-3.0,tz+3.35, 1,0, baseY+3.5,topY, 1.4);     // flight B eastward
}

// Roof parapet rim segments [x,z,w,d], with a gap where roof stairs arrive
const ROOF_GAPS={'-114,-20':{side:'N',at:-108.2},'-84,-20':{side:'N',at:-81.8},
                 '-52,-20':{side:'N',at:-49.8},'-23,-20':{side:'E',at:-26.4}};
function roofRimSegments(x,z,w,d){
  const gap=ROOF_GAPS[x+','+z], segs=[];
  const side=(name,cx,cz,sw,sd,horiz)=>{
    if(!gap||gap.side!==name){segs.push([cx,cz,sw,sd]);return;}
    const half=(horiz?sw:sd)/2, c=horiz?cx:cz, g0=gap.at-1.3, g1=gap.at+1.3;
    const a0=c-half,a1=c+half;
    if(g0>a0) segs.push(horiz?[ (a0+g0)/2,cz,g0-a0,sd]:[cx,(a0+g0)/2,sw,g0-a0]);
    if(a1>g1) segs.push(horiz?[ (g1+a1)/2,cz,a1-g1,sd]:[cx,(g1+a1)/2,sw,a1-g1]);
  };
  side('N',x,z-d/2+0.18,w,0.36,true);  side('S',x,z+d/2-0.18,w,0.36,true);
  side('W',x-w/2+0.18,z,0.36,d,false); side('E',x+w/2-0.18,z,0.36,d,false);
  return segs;
}
// ---- build the collider list (v2 format + optional baseY) ----
function buildColliders(){
  const B=[];
  const add=(x,z,w,d,top,base)=>B.push(base? [x,z,w,d,top,base] : [x,z,w,d,top]);
  for(const [x,z,w,d,h] of BUILDINGS){
    add(x,z,w,d,h);
    // roof rim (cover when on roof; gap left where roof stairs arrive)
    for(const [rx,rz,rw,rd] of roofRimSegments(x,z,w,d)) add(rx,rz,rw,rd,h+0.75,h);
  }
  for(const [x,z,w,d,h] of HOUSES) add(x,z,w,d,h);
  add(CHURCH[0],CHURCH[1],CHURCH[2],CHURCH[3],CHURCH[4]);
  for(const [x,z,w,d,h] of WAREHOUSES) add(x,z,w,d,h);
  add(BARN[0],BARN[1],BARN[2],BARN[3],BARN[4]);
  add(SILO[0],SILO[1],SILO[2]*1.7,SILO[2]*1.7,SILO[3]);
  add(FARMHOUSE[0],FARMHOUSE[1],FARMHOUSE[2],FARMHOUSE[3],FARMHOUSE[4]);
  add(GAS_SHOP[0],GAS_SHOP[1],GAS_SHOP[2],GAS_SHOP[3],GAS_SHOP[4]);
  add(GAS_CANOPY[0],GAS_CANOPY[1],GAS_CANOPY[2],GAS_CANOPY[3],GAS_CANOPY[4],GAS_CANOPY[4]-0.5);
  for(const px of[-40,-26]) for(const pz of[10.5,19.5]) add(px,pz,0.5,0.5,GAS_CANOPY[4]-0.5);
  for(const px of[-37,-29]) add(px,15,1.1,0.8,1.5);              // petrol pumps
  for(const [x,z,rot,,baseY] of CONTAINERS)
    add(x,z,rot?2.6:6.2,rot?6.2:2.6,(baseY||0)+2.6,baseY||0);
  for(const [x,z,rot] of PARKED_CARS) add(x,z,rot?2.1:4.5,rot?4.5:2.1,1.15);
  for(const [x,z,len,dir] of BARRIERS) add(x,z,dir?0.6:len,dir?len:0.6,1.15);
  for(const [x,z,len,dir] of SANDBAGS) add(x,z,dir?1.1:len,dir?len:1.1,1.05);
  for(const [x1,z1,x2,z2] of FENCES)
    add((x1+x2)/2,(z1+z2)/2,Math.abs(x2-x1)||0.3,Math.abs(z2-z1)||0.3,1.1);
  for(const c of CRATES) add(c.x,c.z,c.s,c.s,c.y+c.s/2,c.y-c.s/2>0.05?c.y-c.s/2:0);
  for(const [bx,bz] of BARREL_SPOTS) add(bx,bz,2.2,2.2,terrainHeight(bx,bz)+1.05);
  for(const [x,z,rot] of HAY) add(x,z,rot?1.7:1.7,1.7,terrainHeight(x,z)+1.55);
  add(FOUNTAIN[0],FOUNTAIN[1],5.4,5.4,1.15);
  add(WELL[0],WELL[1],2.2,2.2,1.1);
  add(WINDMILL[0],WINDMILL[1],2.4,2.4,9);
  for(const [sx,sz] of SIGNS){ add(sx-2.6,sz,0.4,0.4,4.6); add(sx+2.6,sz,0.4,0.4,4.6);
    add(sx,sz,6.4,0.35,6.4,4.4); }
  // bridges: deck + rails + pillars (deck has baseY => swim/walk under)
  for(const [bz,bw,deckY] of BRIDGES){
    add(RIVER_X,bz,32,bw,deckY,deckY-0.55);                       // deck x 46..78
    add(RIVER_X,bz-bw/2+0.18,32,0.36,deckY+1.05,deckY);           // rails
    add(RIVER_X,bz+bw/2-0.18,32,0.36,deckY+1.05,deckY);
    add(54,bz-bw/2+0.7,1.6,1.6,deckY-0.55);                       // pillars
    add(70,bz+bw/2-0.7,1.6,1.6,deckY-0.55);
  }
  // watch towers: legs, platform, landing, entry plank, rails, roof
  for(const {x,z,baseY,topY} of TOWER_INFO){
    for(const lx of[-2.2,2.2]) for(const lz of[-2.2,2.2])
      add(x+lx,z+lz,0.42,0.42,topY-0.4,baseY);
    add(x,z,5.2,5.2,topY,topY-0.4);                               // platform
    add(x-3.7,z+4.1,1.7,2.9,baseY+3.5,baseY+3.1);                 // landing
    add(x+3.3,z+1.6,1.6,2.2,topY,topY-0.4);                       // entry plank
    add(x,z-2.42,5.2,0.36,topY+1.0,topY);                         // rails N/E/W
    add(x-2.42,z,0.36,5.2,topY+1.0,topY);
    add(x+2.42,z-0.9,0.36,3.4,topY+1.0,topY);
    add(x-0.9,z+2.42,3.4,0.36,topY+1.0,topY);                     // rail S (gap at entry)
    add(x,z,6.4,6.4,topY+3.1,topY+2.55);                          // roof slab
  }
  for(const s of STEP_BOXES) B.push(s);
  for(const t of TREES) add(t.x,t.z,0.85,0.85,terrainHeight(t.x,t.z)+3.4);
  for(const r of ROCKS) if(r.s>1.05) add(r.x,r.z,r.s*1.5,r.s*1.5,terrainHeight(r.x,r.z)+r.s*1.15);
  for(const l of LAMPS) add(l.x,l.z,0.38,0.38,4.8);
  return B;
}
const MAP_BOXES = buildColliders();

// ---- spawn / loot / vehicle points ----
// SPAWN_POINTS: [x, z, yaw, y]  (v2 server only reads [0],[1] — extra
// values are safe; use yaw/y if you patch join/respawn, see notes)
function spawnAt(x,z){return [x,z,Math.atan2(x,z),terrainHeight(x,z)];}
const SPAWN_POINTS = [
  spawnAt(-142,-142),spawnAt(118,-146),spawnAt(-142,142),spawnAt(142,142),
  spawnAt(0,-146),spawnAt(0,146),spawnAt(-146,-20),spawnAt(146,24),
  [-68,-68,0,0],            // city centre crossroads
  [-100,104,0,0],           // village south
  [108,-30,Math.PI,0],      // camp gate
  [104,84,0,0],             // farm road
  [38,-130,Math.PI/2,0],    // north bridge west end
  [86,124,-Math.PI/2,0],    // south bridge east end
  spawnAt(-132,28),         // west hill
  [-20,12,Math.PI/2,0],     // near plaza
];
// LOOT_POINTS: [x, z, type, y]  type 'med'|'ammo' (v2 protocol).
// y = floor height the loot sits on (tower/roof loot). Server pickup
// check should also compare y — snippet in notes.
const LOOT_POINTS = [
  [-68,-68,'ammo',0],[-84,-36,'med',0],[-36,-84,'ammo',0],[-114,-36,'med',0],
  [-52,-28,'ammo',0],[-23,-68,'med',0],[-100,-114,'ammo',0],
  [-114,-20,'ammo',7],[-84,-20,'med',6],[-52,-20,'ammo',6],[-23,-20,'med',8], // shop roofs
  [-100,86,'med',0],[-116,92,'ammo',0],[-72,98,'med',0],[-93,73,'ammo',0],
  [108,-72,'ammo',0],[92,-80,'med',0],[124,-80,'ammo',0],[88,-52,'med',0],
  [108,-42,'ammo',0],[132,-64,'ammo',7],[-124,74,'med',7],                    // tower tops
  [142,-146,'ammo',15.6],[-24,26,'med',7],
  [88,104,'ammo',0],[124,92,'med',0],[104,112,'ammo',0],
  [-33,15,'ammo',0],[-50,17,'med',0],[-10,8,'med',0],[16,0,'ammo',0],
  [44,0,'med',0],[80,0,'ammo',0],[62,0,'med',2.8],                            // main bridge
  [40,-123,'ammo',0],[88,118,'med',0],[-56,112,'med',0],
  [0,-130,'ammo',0],[0,124,'med',0],[136,0,'ammo',0],[-136,0,'med',0],
];
// VEHICLE_SPAWNS for the vehicle worker: {x, z, yaw, type, name}
// yaw uses player convention: forward = (-sin yaw, -cos yaw).
const VEHICLE_SPAWNS = [
  {x:-68,z:-58,yaw:0,type:'car',name:'City Car'},
  {x:-16,z:-14,yaw:Math.PI,type:'car',name:'Plaza Car'},
  {x:-58,z:-68,yaw:-Math.PI/2,type:'van',name:'Hospital Van'},
  {x:-33,z:6,yaw:Math.PI/2,type:'car',name:'Petrol Pump Car'},
  {x:-106,z:92,yaw:Math.PI/2,type:'buggy',name:'Village Buggy'},
  {x:108,z:-44,yaw:0,type:'truck',name:'Army Truck'},
  {x:112,z:98,yaw:-Math.PI/2,type:'buggy',name:'Farm Buggy'},
  {x:82,z:4,yaw:-Math.PI/2,type:'bike',name:'Bridge Bike'},
  {x:20,z:-130,yaw:-Math.PI/2,type:'car',name:'North Road Car'},
  {x:-20,z:124,yaw:Math.PI/2,type:'bike',name:'South Road Bike'},
];
const ZONE_STAGES_V3 = [235,170,118,80,52,32,17];  // suggested for 320 map
const MAP_ZONES = [ // named areas for HUD/minimap labels
  {name:'Yasir City',x:-68,z:-68,r:58},{name:'Village',x:-100,z:92,r:34},
  {name:'Military Camp',x:108,z:-72,r:36},{name:'Farm',x:104,z:100,r:34},
  {name:'River',x:62,z:0,r:20},{name:'Plaza',x:-10,z:0,r:18},
  {name:'Petrol Pump',x:-42,z:18,r:16},{name:'NE Hill',x:142,z:-146,r:30},
];

// ---- collision helpers (drop-in replacements for v2 groundY/collide) ----
// Highest standable surface at (x,z) for a player whose feet are at y:
// terrain, or a collider top you can step/fall onto (top <= y+0.55,
// same rule as v2). Elevated boxes only count if their base is near/below
// your feet, so bridge decks don't teleport swimmers on top.
function groundHeightAt(x,z,y){
  let g=terrainHeight(x,z);
  for(const b of MAP_BOXES){
    if(Math.abs(x-b[0])>b[2]/2||Math.abs(z-b[1])>b[3]/2) continue;
    const top=b[4], base=b[5]||0;
    if(top<=y+0.55&&base<=y+0.55&&top>g) g=top;
  }
  return g;
}
// Push (x,z) out of colliders; y = feet height. Skips boxes you are
// standing on (y >= top) and boxes fully above your head (base >= y+1.7),
// so you can walk under bridges/canopies/tower platforms.
function collideXZ(x,z,y,radius){
  const r=radius===undefined?0.5:radius;
  x=clamp(x,-MAP_BOUND,MAP_BOUND); z=clamp(z,-MAP_BOUND,MAP_BOUND);
  for(const b of MAP_BOXES){
    const top=b[4], base=b[5]||0;
    // skip: standing on it, low enough to step onto (stairs), or overhead
    if(top<=y+0.55||base>=y+1.7) continue;
    const hw=b[2]/2+r, hd=b[3]/2+r;
    if(Math.abs(x-b[0])<hw&&Math.abs(z-b[1])<hd){
      const ox=hw-Math.abs(x-b[0]), oz=hd-Math.abs(z-b[1]);
      if(ox<oz) x=b[0]+Math.sign(x-b[0]||1)*hw;
      else z=b[1]+Math.sign(z-b[1]||1)*hd;
    }
  }
  return [x,z];
}
// Ray vs collider (server shooting/LOS): o,d are [x,y,z], returns t or
// Infinity. Same as v2 rayBox but honours baseY.
function rayBoxT(o,d,b){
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

const BOUND = MAP_BOUND;                 // 156
const BOXES = MAP_BOXES;                 // 786 colliders [x,z,w,d,topY,baseY?]
const SPAWNS = SPAWN_POINTS;
const PICKUP_POINTS = LOOT_POINTS;       // [x,z,type,y]
const ZONE_STAGES = ZONE_STAGES_V3;      // [235,170,118,80,52,32,17]
const WEAPONS = WEAPONS_V3;
const COLORS = [0xff4757,0x1e90ff,0x2ed573,0xffa502,0xeccc68,0xff6b81,0x7bed9f,0x70a1ff,0x5352ed,0xff7f50,0x00d2d3,0xff9f43];
const pickups = PICKUP_POINTS.map((p,i)=>({id:i,x:p[0],z:p[1],type:p[2],y:p[3]||0,active:true}));

// Zone (PUBG jaisa circle)
let zone = { x:0, z:0, r:ZONE_STAGES[0], stage:0, nextIn:50 };
let zoneFrom = { x:0, z:0, r:ZONE_STAGES[0] };
let zoneTo = null, zoneT = 0;
function resetZone(){
  zone = { x:0, z:0, r:ZONE_STAGES[0], stage:0, nextIn:50 };
  zoneFrom = { x:0, z:0, r:ZONE_STAGES[0] }; zoneTo = null; zoneT = 0;
  broadcast({t:'zone',x:zone.x,z:zone.z,r:zone.r,nextIn:zone.nextIn,shrinking:false});
}

const players = new Map(); // real + bots
let nextId = 1;
let GP = null;   // gameplay (grenade/vehicle/chute/airdrop/heal)
let BOTS = null; // bots + phases + anti-cheat + move relay

function broadcast(obj, exceptId){
  if(obj.t === 'move') return; // ek hi move path: BOTS relay (state batch)
  const s = JSON.stringify(obj);
  for(const p of players.values())
    if(p.id!==exceptId && p.name && !p.isBot && p.welcomed) sendFrame(p.sock,s);
}
function publicPlayer(p){
  if(p.isBot) p.y = terrainHeight(p.x,p.z);
  const pub = {id:p.id,name:p.name,color:p.color,x:p.x,y:p.y,z:p.z,yaw:p.yaw,
    hp:p.hp,kills:p.kills,deaths:p.deaths,alive:p.alive,bot:!!p.isBot,
    ...(GP?GP.publicExtras(p):{})};
  if(BOTS) BOTS.decoratePlayer(pub,p); // team (crouch GP wala hi rehta hai)
  return pub;
}
function scoreboard(){
  return [...players.values()].filter(p=>p.name)
    .map(p=>({id:p.id,name:p.name,kills:p.kills,deaths:p.deaths,bot:!!p.isBot}))
    .sort((a,b)=>b.kills-a.kills);
}
function scoresMsg(){ return BOTS ? BOTS.scoresForBroadcast() : scoreboard(); }
function realCount(){ return [...players.values()].filter(p=>!p.isBot&&p.name).length; }
function collide(x,z,y){ return collideXZ(x,z, y===undefined?terrainHeight(x,z):y); }

function killPlayer(killer, victim, head, cause){
  if(!victim.alive) return;
  victim.hp=0; victim.alive=false; victim.deaths++;
  if(killer && killer!==victim) killer.kills++;
  broadcast({t:'kill',killer:killer?killer.name:'☠ Zone',victim:victim.name,
    victimId:victim.id,head:!!head,cause:cause||'gun',scores:scoresMsg()});
  console.log('KILL:',killer?killer.name:'ZONE','->',victim.name,head?'(HEADSHOT)':'');
  if(GP) GP.onKill(killer, victim);       // kill reward + gaadi/heal cleanup
  if(BOTS) BOTS.onKill(killer, victim);   // alive count + winner check
  const delay = BOTS ? BOTS.respawnDelay(victim) : 3000;
  if(delay===null) return;                // BR: eliminated, agla match tak spectate
  setTimeout(()=>{
    if(!players.has(victim.id) || victim.alive) return;
    if(!(GP && GP.onRespawn(victim))){    // bot = ground spawn, human = parachute
      const s=SPAWNS[Math.floor(Math.random()*SPAWNS.length)];
      victim.x=s[0]; victim.z=s[1]; victim.y=terrainHeight(s[0],s[1]);
      victim.hp=100; victim.alive=true;
    }
    if(BOTS){ BOTS.onRespawn(victim); BOTS.initPlayer(victim).anchor=null; }
    broadcast({t:'respawn',player:publicPlayer(victim)});
  }, delay);
}

// Zone loop (sirf match playing me sikudta/damage karta hai)
setInterval(()=>{
  const active = !BOTS || BOTS.zoneActive();
  if(active){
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
        if(GP && zone.stage===1) { /* airdrop apne timer par hai */ }
      }
    }
  }
  broadcast({t:'zone',x:zone.x,z:zone.z,r:zone.r,nextIn:Math.max(0,zone.nextIn),shrinking:!!zoneTo});
  if(!active) return;
  for(const p of [...players.values()]){
    if(!p.alive || !p.name || p.parachuting) continue;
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

const rayBox = rayBoxT; // baseY-aware (bridge/canopy ke neeche goli ja sakti hai)

// Goli chalana (real player + bot dono). Rate/mag accounting caller par
// ek baar per trigger pull hota hai (shotgun pellets yahan 8 baar aate hain).
function doShoot(p, d, weaponName){
  const w = WEAPONS[weaponName] || WEAPONS.rifle;
  const o=[p.x,p.y+(p.crouch?1.15:1.6),p.z];
  const len=Math.hypot(...d)||1; d=d.map(v=>v/len);
  if(BOTS) BOTS.relayShot(p,o,d,weaponName||'rifle'); // door walon ko tracer nahi
  else broadcast({t:'shot',id:p.id,from:o,dir:d,w:weaponName||'rifle'}, p.id);
  let boxT=Infinity;
  for(const b of BOXES){
    // sasta spatial skip: ray ke aas-paas wale boxes hi check karo
    const dx=b[0]-o[0], dz=b[1]-o[2];
    if(dx*d[0]+dz*d[2] < -8) continue;
    boxT=Math.min(boxT,rayBox(o,d,b));
  }
  let best=null,bestT=Infinity,head=false;
  for(const q of players.values()){
    if(q.id===p.id||!q.alive||!q.name) continue;
    if(BOTS && !BOTS.canDamage(p,q)) continue; // squad friendly-fire off
    for(const [cy,r,isHead] of (GP?GP.hitSpheres(q):[[q.y+1.0,0.68,false],[q.y+1.68,0.36,true]])){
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
    // v3.1 (Musa): human gun full power. Bot->human BAHUT kamzor:
    // flat 4-7 damage per hit, headshot par bhi KOI bonus nahi vs player
    // (rifle/pistol 6, AK/sniper 7, SMG 4, shotgun 2/pellet).
    // Bot->bot 70% taaki unka match bhi chale. Human->anyone 100%.
    const BOT_DMG = { rifle:6, pistol:6, sniper:7, smg:4, shotgun:2, ak:7 };
    const dmg = (p.isBot && !best.isBot)
      ? (BOT_DMG[weaponName] || 5)
      : Math.max(1, Math.round((head?w.head:w.body) * (p.isBot?0.70:1) * (GP?GP.damageMultiplier(p):1)));
    best.hp-=dmg;
    if(BOTS) BOTS.onHurt(best,p);
    if(!p.isBot) sendFrame(p.sock, JSON.stringify({t:'hit',target:best.id,head,dmg}));
    if(!best.isBot) sendFrame(best.sock, JSON.stringify({t:'hurt',from:p.name}));
    if(best.hp<=0) killPlayer(p,best,head);
    else broadcast({t:'hp',id:best.id,hp:best.hp});
  }
}

// ---------------- BOTS (add/remove hooks; AI bots-server.js me hai) ----------
let botSeq = 0;
function addBot(){
  const id = nextId++;
  const s = SPAWNS[Math.floor(Math.random()*SPAWNS.length)];
  const bot = { id, name:BOTS?BOTS.botName(botSeq++):('🤖 Bot'+id), isBot:true, sock:null,
    color:COLORS[(id-1)%COLORS.length], x:s[0], y:terrainHeight(s[0],s[1]), z:s[1],
    yaw:Math.random()*6.28, hp:100, kills:0, deaths:0, alive:true, lastShot:0 };
  players.set(id,bot);
  broadcast({t:'join',player:publicPlayer(bot)}); // scores nahi: 100 bots par bhaari
  return bot;
}
function removeBot(b){
  if(players.delete(b.id)) broadcast({t:'leave',id:b.id});
}

// ---------------- Gameplay + Bots wiring -----------------------------------
GP = createServerGameplay({ players, broadcast, sendFrame, killPlayer, doShoot,
  collide:(x,z)=>collide(x,z), BOXES, BOUND, getZone:()=>zone, rayBox,
  canDamage:(a,b)=>!BOTS || BOTS.canDamage(a,b),
  canFight:()=>!BOTS || BOTS.canFight(),
  groundHeight:(x,z)=>terrainHeight(x,z), groundHeightAt });

BOTS = createV3({ players, BOXES, BOUND, pickups, SPAWNS,
  getZone:()=>zone, broadcast, sendFrame, doShoot, killPlayer,
  publicPlayer, scoreboard, collide:(x,z)=>collide(x,z), addBot, removeBot,
  resetZone, rayBox, terrainHeight, groundHeightAt,
  onPhase(phase){ if(phase==='playing' || phase==='lobby') GP.resetAirdropTimer(); },
  onResetPlayer(p, forMatch){
    p.healUntil=0; p.buffUntil=0;
    if(p.isBot) return;
    p.grenades=2; p.medkits=1;
    if(forMatch) GP.onRespawn(p); // match start: sab parachute se giro (BR drop)
  },
  config:{ mode:'ffa', match:'br', botCount:25, maxBots:100,
           grenadeFuseMs:2200, grenadeRadius:7, grenadeMaxDmg:85,
           grenadeSelfDmgMul:1 } });
BOTS.start(); // default 25 bots taiyaar (host join par count badal sakta hai)

function handleMessage(p, msg){
  let m; try{ m=JSON.parse(msg); }catch(e){ return; }
  if(m.t==='join'){
    if(p.name) return; // dobara join nahi
    p.name = String(m.name||'Player').slice(0,16) || 'Player';
    if(typeof m.skin==='string' && /^#[0-9a-fA-F]{6}$/.test(m.skin))
      p.color = parseInt(m.skin.slice(1),16); // lobby outfit colour = character colour
    const isHost = [...players.values()].filter(q=>!q.isBot&&q.name&&q.id!==p.id).length===0;
    if(isHost && BOTS.phase==='lobby')
      BOTS.setMode(m.mode==='squad'?'teams':'ffa','br'); // solo/squad mapping
    GP.onJoin(p);                 // parachute spawn + grenades/medkits
    BOTS.onJoin(p,m);             // host botCount (cap 100) + team + clientV
    BOTS.balanceBots();
    if(BOTS.phase==='lobby') GP.resetAirdropTimer();
    p.welcomed = true;
    sendFrame(p.sock, JSON.stringify({t:'welcome',id:p.id,
      players:[...players.values()].filter(q=>q.name).map(publicPlayer),
      scores:scoresMsg(), pickups, zone:{x:zone.x,z:zone.z,r:zone.r,nextIn:zone.nextIn},
      ...BOTS.welcomeExtra(p), ...GP.welcomeExtras(p)}));
    broadcast({t:'join',player:publicPlayer(p),scores:scoresMsg()}, p.id);
    console.log('JOIN:',p.name,'mode='+BOTS.config.mode,'bots='+BOTS.config.botCount,
      'phase='+BOTS.phase,'('+realCount()+' real players)');
    return;
  }
  if(!p.name) return;
  // 1) gameplay messages (grenade/vehicle/heal/airdrop) - single owner
  if(GP.handleMessage(p,m)){
    if(m.t==='vehMove' || m.t==='vehEnter' || m.t==='vehExit'){
      BOTS.relayMove(p);
      if(m.t!=='vehMove') BOTS.initPlayer(p).anchor=null; // gaadi se utarne par rubber-band nahi
    }
    return;
  }
  // 2) bots messages (ready/setBots/setMode/setTeam)
  if(BOTS.handle(p,m)) return;
  // 3) core v2 messages
  if(m.t==='move' && p.alive){
    if(!GP.onMove(p,m)) return;            // gaadi chala raha hai to ignore
    const c = BOTS.checkMove(p,m);         // anti-cheat (chute/gaadi exempt)
    if(!c) return;
    p.crouch = !!c.crouch && !p.parachuting;
    BOTS.relayMove(p);                     // ek hi move path (state batch)
  }
  else if(m.t==='shoot' && p.alive){
    if(p.inVeh || p.parachuting) return;
    if(!BOTS.checkShoot(p,m)) return;      // phase + rate + server mag (ek baar)
    BOTS.onShot(p);                        // bots goli ki awaz sunte hain (ek baar)
    if(!GP.handleShoot(p,m)) doShoot(p,[+m.dx||0,+m.dy||0,+m.dz||0],m.w||'rifle');
  }
  else if(m.t==='pickup' && p.alive){
    const pk = pickups[m.id];
    if(!pk || !pk.active) return;
    if(Math.hypot(p.x-pk.x,p.z-pk.z) > 3.5) return;
    if(Math.abs((p.y||0)-(pk.y||0)) > 3.5) return; // roof loot neeche se nahi
    if(GP.tryPickup(p,pk)==='full') return; // medkit full: crate wahi rahe
    pk.active=false;
    broadcast({t:'pickupTaken',id:pk.id}, p.id);
    setTimeout(()=>{ pk.active=true; broadcast({t:'pickupBack',id:pk.id}); },20000);
  }
  else if(m.t==='chat'){
    if(!BOTS.checkChat(p)) return;
    broadcast({t:'chat',name:p.name,text:String(m.text||'').slice(0,120)});
  }
}

server.on('upgrade',(req,sock)=>{
  const key=req.headers['sec-websocket-key'];
  if(!key){ sock.destroy(); return; }
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+acceptKey(key)+'\r\n\r\n');
  const id=nextId++;
  const p={id,name:null,isBot:false,color:COLORS[(id-1)%COLORS.length],x:0,y:0,z:0,yaw:0,
    hp:100,kills:0,deaths:0,alive:true,sock,lastShot:0,welcomed:false};
  players.set(id,p);
  let buf=Buffer.alloc(0), frags=[];
  sock.on('data',chunk=>{
    buf=Buffer.concat([buf,chunk]);
    if(buf.length>262144){ sock.destroy(); return; }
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
  let cleaned=false;
  const cleanup=()=>{
    if(cleaned) return; cleaned=true;
    if(p.name){
      GP.onLeave(p); BOTS.onLeave(p);
      players.delete(id);
      broadcast({t:'leave',id,scores:scoresMsg()});
      console.log('LEAVE:',p.name);
      BOTS.balanceBots();
    } else players.delete(id);
  };
  sock.on('close',cleanup); sock.on('error',cleanup);
});

server.listen(PORT,'0.0.0.0',()=>{
  console.log('========================================');
  console.log('  YASIR GUN FIGHT 3D v3 - Server + Bots chal rahe hain!');
  console.log('  Map 320x320 | BR match | bots default 25 (lobby se 10/25/50/100)');
  console.log('========================================');
  console.log('  Apne PC par khelo:  http://localhost:'+PORT);
  const nets=os.networkInterfaces();
  for(const name in nets) for(const n of nets[name])
    if(n.family==='IPv4'&&!n.internal)
      console.log('  Dost (same WiFi):    http://'+n.address+':'+PORT);
  console.log('  Band karne ke liye: Ctrl+C');
  console.log('========================================');
});
