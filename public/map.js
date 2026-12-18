// ============================================================================
// Yasir Gun Fight 3D v3 — MAP / GRAPHICS module (Worker 1)
// Bigger detailed map: 320x320 playable, city + village + military camp +
// farm + river with 3 bridges + hills + watch towers + props.
//
// HOW TO USE (client, in index.html module script):
//   import { createMap, MAP_BOUND, MAP_BOXES, groundHeightAt, collideXZ,
//            drawMinimapBase } from './map.js';   // put map.js in public/
//   const BOUND = MAP_BOUND;          // 156  (was 78)
//   const BOXES = MAP_BOXES;          // colliders, v2-compatible format
//   const gameMap = createMap(THREE, scene, { renderer });
//   // in animate():  gameMap.update(dt, px, pz);
//   // movement:      const g = groundHeightAt(px, pz, py);
//   //                [px, pz] = collideXZ(px, pz, py);
// Full step-by-step integration (client + server) is in map-notes.md.
//
// COLLIDER FORMAT (same as v2, one optional extra):
//   [x, z, w, d, topY]            solid box from y=0 up to topY   (v2 format)
//   [x, z, w, d, topY, baseY]     solid box from baseY up to topY
//                                 (bridge decks, tower platforms, canopy,
//                                  roof rims — you can walk/shoot UNDER them)
// Old v2 collision code still works with these (it just treats elevated
// boxes as solid columns); groundHeightAt/collideXZ below handle baseY
// properly and are drop-in replacements. Server needs the same treatment
// for rayBox/losClear — exact snippets in map-notes.md.
//
// This file has NO imports. THREE is passed in, so the pure-data block
// below can be copy-pasted into server.js (Node) unchanged.
// ============================================================================

// ==================== PURE DATA START (server copy) =========================
// Everything between PURE DATA START/END is plain JS: no THREE, no DOM.
// Coordinator: copy this whole block into server.js, then use
//   BOUND = MAP_BOUND, BOXES = MAP_BOXES, SPAWNS = SPAWN_POINTS,
//   PICKUP_POINTS = LOOT_POINTS, ZONE_STAGES = ZONE_STAGES_V3.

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
// ===================== PURE DATA END (server copy) ==========================

// ============================ GRAPHICS =====================================
// createMap(THREE, scene, opts) builds the whole visible map.
// opts: { renderer, quality:'auto'|'low'|'high' }
// Returns { group, colliders, spawns, loot, vehicleSpawns, sun,
//           update(dt, playerX, playerZ), stats }
// It sets scene.background/fog and adds its own lights — remove the v2
// hemisphere/sun/sunBall/ground/roads/buildings/trees/clouds code.
function createMap(THREE, scene, opts){
  opts=opts||{};
  const low = opts.quality==='low' ||
    (opts.quality!=='high' && typeof navigator!=='undefined' &&
     ((navigator.hardwareConcurrency||8)<=4 ||
      (typeof innerWidth!=='undefined'&&innerWidth<900)));
  const group=new THREE.Group(); scene.add(group);
  const vrng=mulberry32(777); // visual-only randomness (grass, clouds...)
  let meshCount=0;

  // ---------- procedural canvas textures ----------
  function tex(w,h,draw){
    const c=document.createElement('canvas'); c.width=w; c.height=h;
    draw(c.getContext('2d'),w,h);
    const t=new THREE.CanvasTexture(c);
    t.wrapS=t.wrapT=THREE.RepeatWrapping; t.colorSpace=THREE.SRGBColorSpace;
    t.anisotropy=4; return t;
  }
  const speckle=(g,w,h,n,cols,s)=>{for(let i=0;i<n;i++){
    g.fillStyle=cols[i%cols.length]; g.fillRect(vrng()*w,vrng()*h,s,s);}};
  const grassTex=tex(256,256,(g,w,h)=>{g.fillStyle='#54963c';g.fillRect(0,0,w,h);
    for(let i=0;i<26;i++){g.fillStyle=i%2?'rgba(70,140,50,.35)':'rgba(110,170,70,.3)';
      g.beginPath();g.arc(vrng()*w,vrng()*h,14+vrng()*30,0,7);g.fill();}
    speckle(g,w,h,2400,['#5fa845','#4a8a34','#6cb84f','#417c2c'],3);});
  const dirtTex=tex(256,256,(g,w,h)=>{g.fillStyle='#9a7b52';g.fillRect(0,0,w,h);
    speckle(g,w,h,1500,['#8a6c46','#aa8a5e','#7c6040','#b89a6c'],4);});
  const sandTex=tex(256,256,(g,w,h)=>{g.fillStyle='#d9c08a';g.fillRect(0,0,w,h);
    speckle(g,w,h,1200,['#cdb37c','#e6cf9c','#c2a66e'],3);});
  const asphaltTex=tex(128,256,(g,w,h)=>{g.fillStyle='#383c41';g.fillRect(0,0,w,h);
    speckle(g,w,h,700,['#41464c','#31353a','#484e55'],3);
    g.fillStyle='#e8e8e8';g.fillRect(5,0,5,h);g.fillRect(w-10,0,5,h);
    g.fillStyle='#ffd60a';g.fillRect(w/2-3,18,6,64);g.fillRect(w/2-3,146,6,64);});
  const slabTex=tex(256,256,(g,w,h)=>{g.fillStyle='#a9adb0';g.fillRect(0,0,w,h);
    speckle(g,w,h,800,['#9fa4a7','#b5b9bc','#969ca0'],3);
    g.strokeStyle='rgba(70,74,78,.55)';g.lineWidth=3;
    g.strokeRect(0,0,w,h);g.beginPath();g.moveTo(w/2,0);g.lineTo(w/2,h);
    g.moveTo(0,h/2);g.lineTo(w,h/2);g.stroke();});
  const concreteTex=tex(128,128,(g,w,h)=>{g.fillStyle='#b0b3b6';g.fillRect(0,0,w,h);
    speckle(g,w,h,500,['#a2a6a9','#bec1c4','#979ca0'],3);});
  // facade tile = 6m wide x 3m tall (one floor, two window bays)
  function facadeTex(kind,base){
    return tex(256,128,(g,w,h)=>{
      g.fillStyle=base;g.fillRect(0,0,w,h);
      if(kind===2){g.strokeStyle='rgba(90,40,30,.35)';g.lineWidth=2;
        for(let y=0;y<h;y+=14){g.beginPath();g.moveTo(0,y);g.lineTo(w,y);g.stroke();}
        for(let y=0;y<h;y+=14)for(let x=(y/14%2)*22;x<w;x+=44){
          g.beginPath();g.moveTo(x,y);g.lineTo(x,y+14);g.stroke();}}
      if(kind===0){g.fillStyle='rgba(255,255,255,.10)';g.fillRect(0,0,w,10);}
      for(let bay=0;bay<2;bay++){
        const x=26+bay*128, lit=vrng()<0.22;
        if(kind===0){ // office glass
          g.fillStyle='#1d2c38';g.fillRect(x-8,14,92,100);
          g.fillStyle=lit?'#ffd98a':'#7fb6d9';g.fillRect(x-4,18,84,92);
          g.fillStyle='rgba(255,255,255,.5)';g.fillRect(x+6,18,20,92);
          g.fillStyle='#1d2c38';g.fillRect(x+36,14,5,100);g.fillRect(x-8,60,92,5);
        }else{        // apartment / brick / hospital window
          g.fillStyle=kind===4?'#8a9299':'#f2ead8';g.fillRect(x,20,76,84);
          g.fillStyle=lit?'#ffcf7a':'#5f87a0';g.fillRect(x+6,26,64,72);
          g.fillStyle='rgba(255,255,255,.45)';g.fillRect(x+12,26,16,72);
          g.fillStyle=kind===4?'#8a9299':'#f2ead8';
          g.fillRect(x+36,20,5,84);g.fillRect(x,58,76,5);
          if(kind===1){g.fillStyle='rgba(60,50,40,.75)';       // balcony rail
            for(let i=0;i<7;i++)g.fillRect(x-2+i*13,88,4,20);
            g.fillRect(x-4,86,84,5);
            g.fillStyle='#d8d8d8';g.fillRect(x+52,104,26,18);} // AC unit
        }
      }
      g.fillStyle='rgba(0,0,0,.16)';g.fillRect(0,h-7,w,7);
    });
  }
  // shop facade = full height in one tile (storefront + sign band + windows)
  function shopTex(base,accent){
    return tex(256,256,(g,w,h)=>{
      g.fillStyle=base;g.fillRect(0,0,w,h);
      g.fillStyle=accent;g.fillRect(0,96,w,34);               // sign band
      for(let bay=0;bay<2;bay++){const x=24+bay*128;
        g.fillStyle='#f2ead8';g.fillRect(x,18,80,64);
        g.fillStyle='#6f9ab5';g.fillRect(x+6,24,68,52);
        g.fillStyle='rgba(255,255,255,.45)';g.fillRect(x+14,24,16,52);}
      g.fillStyle='#22303a';g.fillRect(14,140,150,116);       // storefront glass
      g.fillStyle='#8fc3dd';g.fillRect(20,146,138,104);
      g.fillStyle='rgba(255,255,255,.5)';g.fillRect(34,146,30,104);
      g.fillStyle='#22303a';g.fillRect(84,140,6,116);
      g.fillStyle='#3a2a1a';g.fillRect(184,140,56,116);       // door
      g.fillStyle='#ffd60a';g.fillRect(228,196,6,14);
    });
  }
  function houseTex(base){
    return tex(256,128,(g,w,h)=>{
      g.fillStyle=base;g.fillRect(0,0,w,h);
      speckle(g,w,h,300,['rgba(0,0,0,.06)','rgba(255,255,255,.08)'],4);
      g.fillStyle='#6b4a2c';                                  // timber frame
      g.fillRect(0,0,w,10);g.fillRect(0,h-10,w,10);
      g.fillRect(0,0,10,h);g.fillRect(w-10,0,10,h);g.fillRect(w/2-5,0,10,h);
      for(const x of[52,180]){                                // windows
        g.fillStyle='#f7f2e2';g.fillRect(x,30,52,62);
        g.fillStyle=vrng()<0.3?'#ffcf7a':'#6f9ab5';g.fillRect(x+5,35,42,52);
        g.fillStyle='#f7f2e2';g.fillRect(x+24,30,4,62);g.fillRect(x,58,52,4);
        g.fillStyle='#c0392b';g.fillRect(x-4,92,60,8);}       // flower box
    });
  }
  const roofTex=tex(128,128,(g,w,h)=>{g.fillStyle='#8a4632';g.fillRect(0,0,w,h);
    for(let y=0;y<h;y+=16){g.fillStyle=y%32?'#7c3e2c':'#97523a';g.fillRect(0,y,w,14);
      g.fillStyle='rgba(0,0,0,.25)';g.fillRect(0,y+13,w,3);}
    for(let y=0;y<h;y+=16)for(let x=(y/16%2)*16;x<w;x+=32){
      g.fillStyle='rgba(0,0,0,.18)';g.fillRect(x,y,2,14);}});
  const flatRoofTex=tex(128,128,(g,w,h)=>{g.fillStyle='#5c6064';g.fillRect(0,0,w,h);
    speckle(g,w,h,500,['#52565a','#686c70','#4a4e52'],3);});
  const corrugatedTex=tex(128,128,(g,w,h)=>{g.fillStyle='#7d8a8f';g.fillRect(0,0,w,h);
    for(let x=0;x<w;x+=16){g.fillStyle='#93a1a6';g.fillRect(x,0,7,h);
      g.fillStyle='#66737a';g.fillRect(x+11,0,5,h);}
    g.fillStyle='rgba(120,70,40,.35)';g.fillRect(0,h-18,w,18);});
  const containerTex=tex(256,128,(g,w,h)=>{g.fillStyle='#cfd4d6';g.fillRect(0,0,w,h);
    for(let x=0;x<w;x+=22){g.fillStyle='rgba(0,0,0,.20)';g.fillRect(x,0,6,h);
      g.fillStyle='rgba(255,255,255,.35)';g.fillRect(x+8,0,5,h);}
    g.strokeStyle='rgba(0,0,0,.4)';g.lineWidth=5;g.strokeRect(3,3,w-6,h-6);
    g.fillStyle='rgba(0,0,0,.45)';g.font='bold 26px Arial';
    g.fillText('YASIR CARGO',52,72);});
  const crateTex=tex(128,128,(g,w,h)=>{g.fillStyle='#9a6b3f';g.fillRect(0,0,w,h);
    for(let y=0;y<h;y+=26){g.fillStyle=y%52?'#8a5f36':'#a87a4a';g.fillRect(0,y,w,24);}
    g.strokeStyle='#5f3f22';g.lineWidth=9;g.strokeRect(4,4,w-8,h-8);
    g.beginPath();g.moveTo(0,0);g.lineTo(w,h);g.moveTo(w,0);g.lineTo(0,h);g.stroke();});
  const plankTex=tex(128,128,(g,w,h)=>{g.fillStyle='#8a6844';g.fillRect(0,0,w,h);
    for(let x=0;x<w;x+=22){g.fillStyle=x%44?'#7c5c3a':'#987450';g.fillRect(x,0,20,h);
      g.fillStyle='rgba(0,0,0,.3)';g.fillRect(x+19,0,3,h);}});
  const barnTex=tex(256,128,(g,w,h)=>{g.fillStyle='#a93226';g.fillRect(0,0,w,h);
    for(let x=0;x<w;x+=26){g.fillStyle='rgba(0,0,0,.18)';g.fillRect(x,0,4,h);}
    g.fillStyle='#f4f0e6';g.fillRect(88,18,80,110);
    g.fillStyle='#922b21';g.fillRect(96,26,64,102);
    g.strokeStyle='#f4f0e6';g.lineWidth=8;
    g.beginPath();g.moveTo(96,26);g.lineTo(160,128);g.moveTo(160,26);
    g.lineTo(96,128);g.stroke();});
  const waterTex=tex(128,128,(g,w,h)=>{g.fillStyle='#2e7fb8';g.fillRect(0,0,w,h);
    for(let i=0;i<46;i++){g.strokeStyle=i%2?'rgba(255,255,255,.35)':'rgba(20,80,130,.4)';
      g.lineWidth=2;g.beginPath();
      const y=vrng()*h;g.moveTo(vrng()*w*0.6,y);g.lineTo(w*0.4+vrng()*w*0.6,y+3);g.stroke();}});
  waterTex.repeat.set(3,42);
  const soilTex=tex(128,128,(g,w,h)=>{g.fillStyle='#6e5136';g.fillRect(0,0,w,h);
    for(let x=0;x<w;x+=18){g.fillStyle='#5d4330';g.fillRect(x,0,9,h);
      g.fillStyle='#7f6042';g.fillRect(x+11,0,5,h);}});
  const helipadTex=tex(256,256,(g,w,h)=>{g.fillStyle='#4a4f54';g.fillRect(0,0,w,h);
    g.strokeStyle='#ffd60a';g.lineWidth=10;
    g.beginPath();g.arc(128,128,104,0,7);g.stroke();
    g.fillStyle='#ffd60a';g.font='bold 130px Arial';g.textAlign='center';
    g.fillText('H',128,176);});
  const bladeTex=tex(64,64,(g,w,h)=>{g.clearRect(0,0,w,h);
    for(let i=0;i<15;i++){const x=6+i*3.6;g.strokeStyle=i%2?'#4e9b3a':'#63b84e';
      g.lineWidth=3;g.beginPath();g.moveTo(x,h);
      g.lineTo(x+(vrng()*10-5),h-26-vrng()*30);g.stroke();}});
  function signTex(text,bg,fg){
    return tex(512,128,(g,w,h)=>{g.fillStyle=bg;g.fillRect(0,0,w,h);
      g.strokeStyle=fg;g.lineWidth=8;g.strokeRect(8,8,w-16,h-16);
      g.fillStyle=fg;g.font='bold 58px Arial';g.textAlign='center';
      g.fillText(text,w/2,h/2+21);});
  }

  // ---------- shared materials ----------
  const L=(o)=>new THREE.MeshLambertMaterial(o);
  const facadeMats=[
    L({map:facadeTex(0,'#5a6d7d')}),L({map:facadeTex(1,'#d9c39a')}),
    L({map:facadeTex(2,'#b06a52')}),null,L({map:facadeTex(4,'#e8ecec')}),
  ];
  const shopMats=[['#e8dcc0','#c0392b'],['#dfe8ee','#2471a3'],
                  ['#f0e2c8','#b7950b'],['#e2eee2','#1e8449']]
    .map(([b,a])=>L({map:shopTex(b,a)}));
  const houseMats=['#f0e2c4','#f2d7c9','#dfeccf','#f6ecd2'].map(c=>L({map:houseTex(c)}));
  const M={
    grass:L({map:grassTex,vertexColors:true}),
    outer:L({color:0x4a8a3e}),
    dirt:L({map:dirtTex}), sand:L({map:sandTex}),
    road:L({map:asphaltTex}), slab:L({map:slabTex}),
    concrete:L({map:concreteTex}), flatRoof:L({map:flatRoofTex}),
    roof:L({map:roofTex}), corrugated:L({map:corrugatedTex}),
    crate:L({map:crateTex}), plank:L({map:plankTex}),
    barn:L({map:barnTex}), soil:L({map:soilTex}),
    trunk:L({color:0x6b4a2a}),
    pine:L({color:0x2e7d32,flatShading:true}),
    leaf:L({color:0x43a047,flatShading:true}),
    leaf2:L({color:0x66bb4a,flatShading:true}),
    rock:L({color:0x8d9299,flatShading:true}),
    mountain:L({color:0x5d8a6a,flatShading:true}),
    snow:L({color:0xffffff,flatShading:true}),
    wood:L({color:0x8a6844}), darkWood:L({color:0x5f452a}),
    metal:L({color:0x707880}), dark:L({color:0x2b3036}),
    white:L({color:0xf4f4f4}), red:L({color:0xc0392b}),
    sandbag:L({color:0xb3a06e}), hay:L({color:0xd9b95c}),
    crop:L({color:0x7ab648,flatShading:true}),
    water:new THREE.MeshLambertMaterial({map:waterTex,transparent:true,opacity:0.82}),
    cloud:L({color:0xffffff,transparent:true,opacity:0.88,flatShading:true}),
    lampHead:new THREE.MeshBasicMaterial({color:0xfff2b0}),
    yellow:L({color:0xffd60a}),
    glass:L({color:0x9fd8ff}),
  };
  const containerMats=[0xd35450,0x2e86c1,0x229954,0xd4ac0d,0x7d3c98]
    .map(c=>L({map:containerTex,color:c}));
  const barrelMats=[0xc0392b,0x2471a3,0x229954,0xb7950b].map(c=>L({color:c}));
  const carMats=[0xe74c3c,0x3498db,0xf1c40f,0xecf0f1,0x2ecc71,0x95a5a6]
    .map(c=>L({color:c}));

  // ---------- small build helpers (shared geo cache, UV scaling) ----------
  const geoCache=new Map();
  function boxGeo(w,h,d,uvU,uvV){
    const key=w+'|'+h+'|'+d+'|'+uvU+'|'+uvV;
    if(geoCache.has(key)) return geoCache.get(key);
    const g=new THREE.BoxGeometry(w,h,d);
    if(uvU){const uv=g.attributes.uv;
      const dims=[[d,h],[d,h],[w,d],[w,d],[w,h],[w,h]]; // px nx py ny pz nz
      for(let f=0;f<6;f++)for(let v=0;v<4;v++){
        const i=f*4+v;
        uv.setXY(i,uv.getX(i)*dims[f][0]/uvU,uv.getY(i)*dims[f][1]/(uvV||uvU));
      }
      uv.needsUpdate=true;
    }
    geoCache.set(key,g); return g;
  }
  function add(parent,mesh,x,y,z,o){
    o=o||{}; mesh.position.set(x,y,z);
    if(o.ry)mesh.rotation.y=o.ry; if(o.rx)mesh.rotation.x=o.rx; if(o.rz)mesh.rotation.z=o.rz;
    mesh.castShadow=!!o.cast; mesh.receiveShadow=o.receive!==false;
    parent.add(mesh); meshCount++; return mesh;
  }
  function box(parent,x,y,z,w,h,d,mat,o){
    o=o||{}; return add(parent,new THREE.Mesh(boxGeo(w,h,d,o.uvU,o.uvV),mat),x,y,z,o);
  }
  function cyl(parent,x,y,z,rT,rB,h,mat,o){
    o=o||{}; return add(parent,new THREE.Mesh(
      new THREE.CylinderGeometry(rT,rB,h,o.seg||12),mat),x,y,z,o);
  }
  function cone(parent,x,y,z,r,h,mat,o){
    o=o||{}; return add(parent,new THREE.Mesh(
      new THREE.ConeGeometry(r,h,o.seg||10),mat),x,y,z,o);
  }
  function flat(parent,x,y,z,w,d,mat,o){ // ground plane
    o=o||{}; const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),mat);
    if(o.uvRep){const uv=m.geometry.attributes.uv;
      for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*o.uvRep[0],uv.getY(i)*o.uvRep[1]);}
    m.rotation.x=-Math.PI/2; if(o.rz)m.rotation.z=o.rz;
    return add(parent,m,x,y,z,{cast:false,receive:true});
  }
  function vplane(parent,x,y,z,w,h,mat,ry){ // vertical plane (signs, doors)
    const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),mat);
    return add(parent,m,x,y,z,{ry:ry||0,cast:false,receive:false});
  }
  const _m4=new THREE.Matrix4(),_q=new THREE.Quaternion(),
        _e=new THREE.Euler(),_v=new THREE.Vector3(),_s=new THREE.Vector3();
  function instanced(geo,mat,items,o){
    o=o||{};
    const im=new THREE.InstancedMesh(geo,mat,items.length);
    items.forEach((it,i)=>{
      _e.set(it.rx||0,it.ry||0,it.rz||0); _q.setFromEuler(_e);
      _v.set(it.x,it.y,it.z); _s.set(it.sx||1,it.sy||1,it.sz||1);
      _m4.compose(_v,_q,_s); im.setMatrixAt(i,_m4);
      if(it.color!==undefined) im.setColorAt(i,new THREE.Color(it.color));
    });
    im.instanceMatrix.needsUpdate=true;
    if(im.instanceColor) im.instanceColor.needsUpdate=true;
    im.castShadow=!!o.cast; im.receiveShadow=o.receive!==false;
    group.add(im); meshCount++; return im;
  }
  function gableGeo(w,h,d){ // pitched roof, ridge along x
    const hw=w/2,hd=d/2;
    const A=[-hw,0,-hd],B=[hw,0,-hd],C=[hw,0,hd],D=[-hw,0,hd],E=[-hw,h,0],F=[hw,h,0];
    const tris=[D,C,F, D,F,E,  B,A,E, B,E,F,  A,D,E,  C,B,F];
    const pos=new Float32Array(tris.flat());
    const uv=new Float32Array(tris.length*2);
    tris.forEach((p,i)=>{uv[i*2]=(p[0]+hw)/3; uv[i*2+1]=(p[2]+hd+p[1])/3;});
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
    g.computeVertexNormals(); return g;
  }

  // instanced-box collectors: repeated small parts become 1 draw call each
  const iboxLists={concrete:[],wood:[],darkWood:[],metal:[],dark:[],white:[],yellow:[],glass:[],lampHead:[]};
  const ibox=(list,x,y,z,sx,sy,sz,o)=>{o=o||{};
    iboxLists[list].push({x,y,z,sx,sy,sz,ry:o.ry,rx:o.rx,rz:o.rz,color:o.color});};
  const icylLists={metal:[],dark:[]};
  const icyl=(list,x,y,z,r,h,o)=>{o=o||{};
    icylLists[list].push({x,y,z,sx:r,sy:h,sz:r,ry:o.ry,rx:o.rx,rz:o.rz});};
  const coneLists={mountain:[],snow:[]};

  // ---------- sky, sun, fog, lights ----------
  scene.background=new THREE.Color(0xbfe0ee);
  scene.fog=new THREE.Fog(0xc4e2f0,95,430);
  const sunDir=new THREE.Vector3(0.55,0.72,0.38).normalize();
  const sky=new THREE.Mesh(new THREE.SphereGeometry(680,24,14),
    new THREE.ShaderMaterial({
      side:THREE.BackSide,depthWrite:false,fog:false,
      uniforms:{sunDir:{value:sunDir}},
      vertexShader:'varying vec3 vP;void main(){vP=position;'+
        'gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:'varying vec3 vP;uniform vec3 sunDir;void main(){'+
        'vec3 d=normalize(vP);float h=max(d.y,0.0);'+
        'vec3 col=mix(vec3(0.85,0.92,0.97),vec3(0.25,0.55,0.92),pow(h,0.55));'+
        'col=mix(vec3(0.98,0.88,0.72),col,smoothstep(0.0,0.14,h));'+
        'float s=max(dot(d,sunDir),0.0);'+
        'col+=vec3(1.0,0.9,0.6)*pow(s,220.0)*1.4+vec3(1.0,0.85,0.55)*pow(s,8.0)*0.22;'+
        'gl_FragColor=vec4(col,1.0);}',
    }));
  group.add(sky); meshCount++;
  scene.add(new THREE.HemisphereLight(0xcfe8ff,0x5a7c46,0.95));
  const sun=new THREE.DirectionalLight(0xfff1d6,2.2);
  sun.castShadow=true;
  const shadowSpan=low?58:80;
  sun.shadow.mapSize.set(low?1024:2048,low?1024:2048);
  Object.assign(sun.shadow.camera,{left:-shadowSpan,right:shadowSpan,
    top:shadowSpan,bottom:-shadowSpan,near:10,far:340});
  sun.shadow.bias=-0.0006;
  scene.add(sun); scene.add(sun.target);
  if(opts.renderer&&opts.renderer.shadowMap){
    opts.renderer.shadowMap.enabled=true;
    opts.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  }

  // ---------- terrain ground (displaced plane + vertex colours) ----------
  {
    const SEG=low?96:140, SIZE=360;
    const geo=new THREE.PlaneGeometry(SIZE,SIZE,SEG,SEG);
    const pos=geo.attributes.position, uv=geo.attributes.uv;
    const colors=new Float32Array(pos.count*3);
    const cGrass=new THREE.Color(0xffffff), cSand=new THREE.Color(0xe8d9a8),
          cDark=new THREE.Color(0xb9d69a), cRock=new THREE.Color(0xcfd4cc),
          tmp=new THREE.Color();
    for(let i=0;i<pos.count;i++){
      const x=pos.getX(i), z=-pos.getY(i);      // plane local +y = world -z
      const h=terrainHeight(x,z);
      pos.setZ(i,h);
      uv.setXY(i,x/9,z/9);
      tmp.copy(cGrass);
      const patch=Math.sin(x*0.05+3)*Math.cos(z*0.043);
      if(patch>0.45) tmp.lerp(cDark,0.55);
      if(h>4.5) tmp.lerp(cRock,Math.min(0.65,(h-4.5)/7));
      if(Math.abs(x-RIVER_X)<15&&h<0.6) tmp.lerp(cSand,0.85);   // river banks
      if(Math.hypot(x-POND.x,z-POND.z)<POND.r+3&&h<0.4) tmp.lerp(cSand,0.8);
      colors[i*3]=tmp.r; colors[i*3+1]=tmp.g; colors[i*3+2]=tmp.b;
    }
    geo.setAttribute('color',new THREE.BufferAttribute(colors,3));
    geo.computeVertexNormals();
    const ground=new THREE.Mesh(geo,M.grass);
    ground.rotation.x=-Math.PI/2; ground.receiveShadow=true;
    group.add(ground); meshCount++;
    flat(group,0,-0.35,0,1800,1800,M.outer);    // far apron to horizon
  }
  // distant mountain ring + snow caps
  for(let i=0;i<26;i++){
    const a=i/26*Math.PI*2+vrng()*0.14, dist=270+vrng()*150;
    const h=42+vrng()*58, r=52+vrng()*46;
    const x=Math.cos(a)*dist, z=Math.sin(a)*dist;
    coneLists.mountain.push({x,y:h/2-3,z,sx:r,sy:h,sz:r,ry:vrng()*3});
    if(h>68) coneLists.snow.push({x,y:h-3-h*0.16,z,sx:r*0.34,sy:h*0.34,sz:r*0.34,ry:vrng()*3});
  }

  // ---------- ground slabs, roads, fields, water ----------
  flat(group,-68,0.02,-68,124,124,M.slab,{uvRep:[15,15]});        // city pavement
  flat(group,108,0.02,-72,76,72,M.slab,{uvRep:[9,9]});            // camp concrete
  flat(group,-100,0.02,92,64,58,M.dirt,{uvRep:[8,8]});            // village dirt
  flat(group,104,0.02,100,72,62,M.dirt,{uvRep:[9,8]});            // farm dirt
  flat(group,-42,0.03,18,40,30,M.slab,{uvRep:[5,4]});             // petrol forecourt
  for(const [cx,cz,w,d] of FIELDS)
    flat(group,cx,0.04,cz,w,d,M.soil,{uvRep:[w/3,d/3]});
  function roadSegment(cx,cz,w,d){
    const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),M.road);
    const pos=m.geometry.attributes.position, uv=m.geometry.attributes.uv;
    for(let i=0;i<pos.count;i++){               // u across, v along (12m tile)
      if(w>=d) uv.setXY(i,pos.getY(i)/d+0.5,pos.getX(i)/12);
      else uv.setXY(i,pos.getX(i)/w+0.5,pos.getY(i)/12);
    }
    m.rotation.x=-Math.PI/2;
    add(group,m,cx,0.055,cz,{receive:true});
  }
  for(const [cx,cz,w,d] of ROAD_RECTS){
    if(w>d&&cx-w/2<RIVER_X&&cx+w/2>RIVER_X){    // split at river, bridge covers gap
      const wWest=(RIVER_X-13)-(cx-w/2), wEast=(cx+w/2)-(RIVER_X+13);
      roadSegment(cx-w/2+wWest/2,cz,wWest,d);
      roadSegment(RIVER_X+13+wEast/2,cz,wEast,d);
    }else roadSegment(cx,cz,w,d);
  }
  // plaza roundabout island + fountain
  cyl(group,FOUNTAIN[0],0.14,FOUNTAIN[1],6.4,6.4,0.28,M.slab,{seg:24});
  cyl(group,FOUNTAIN[0],0.62,FOUNTAIN[1],2.7,2.9,1.0,M.concrete,{seg:18,cast:true});
  const fountainWater=cyl(group,FOUNTAIN[0],1.06,FOUNTAIN[1],2.45,2.45,0.1,
    L({color:0x4db2e8,transparent:true,opacity:0.85}),{seg:18});
  cyl(group,FOUNTAIN[0],1.7,FOUNTAIN[1],0.32,0.45,1.5,M.concrete,{seg:10,cast:true});
  cyl(group,FOUNTAIN[0],2.55,FOUNTAIN[1],0.95,0.7,0.28,M.concrete,{seg:12});
  // river + pond water
  const river=new THREE.Mesh(new THREE.PlaneGeometry(25,356),M.water);
  river.rotation.x=-Math.PI/2; add(group,river,RIVER_X,-0.35,0,{});
  const pond=new THREE.Mesh(new THREE.CircleGeometry(POND.r,26),M.water);
  pond.rotation.x=-Math.PI/2; add(group,pond,POND.x,-0.28,POND.z,{});
  // little boat + dock on the river
  {
    const boat=new THREE.Group(); boat.position.set(RIVER_X-3,-0.32,34);
    boat.rotation.y=0.5; group.add(boat);
    box(boat,0,0.32,0,1.7,0.65,4.6,M.red,{cast:true});
    box(boat,0,0.72,0,1.35,0.22,3.9,M.wood,{});
    box(boat,0,1.0,-0.6,0.9,0.5,1.1,M.white,{cast:true});
    box(group,RIVER_X-11.5,0.32,30,5,0.22,2.2,M.plank,{cast:true});
    for(const dz of[-0.8,0.8]) cyl(group,RIVER_X-9.4,-0.3,30+dz,0.14,0.14,1.5,M.darkWood,{});
  }
  // helipad
  {
    const hp=new THREE.Mesh(new THREE.CircleGeometry(7,28),L({map:helipadTex}));
    hp.rotation.x=-Math.PI/2; add(group,hp,HELIPAD[0],0.07,HELIPAD[1],{});
  }

  // ---------- city buildings ----------
  const acUnits=[]; // instanced rooftop AC boxes
  BUILDINGS.forEach(([x,z,w,d,h,style,sign],i)=>{
    const isShop=style===3;
    const facade=isShop?shopMats[i%shopMats.length]:facadeMats[style];
    const mats=[facade,facade,M.flatRoof,M.flatRoof,facade,facade];
    // facade tile 6m x 3m; shop texture spans full height
    const geo=boxGeo(w,h,d,6,isShop?h:3);
    add(group,new THREE.Mesh(geo,mats),x,h/2,z,{cast:true});
    // parapet rim
    for(const [rx,rz,rw,rd] of roofRimSegments(x,z,w,d))
      ibox('concrete',rx,h+0.37,rz,rw,0.75,rd);
    // rooftop clutter
    const nAC=1+((vrng()*3)|0);
    for(let k=0;k<nAC;k++) acUnits.push({x:x+(vrng()*2-1)*(w/2-2),y:h+0.45,
      z:z+(vrng()*2-1)*(d/2-2),ry:vrng()*0.6,sx:1.4,sy:0.9,sz:1.1});
    if(h>=14){ // water tank on tall roofs
      cyl(group,x+w/4,h+1.5,z-d/4,1.5,1.5,2.6,M.wood,{seg:12,cast:true});
      cone(group,x+w/4,h+3.3,z-d/4,1.8,1.1,M.darkWood,{seg:12});
    }
    if(sign){ // name sign on south face
      const sm=L({map:signTex(sign,style===4?'#ffffff':'#1c2b3a',
        style===4?'#c0392b':'#ffd60a')});
      vplane(group,x,Math.min(h-1.4,isShop?h*0.62:6.4),z+d/2+0.07,
        Math.min(w*0.8,11),1.9,sm,0);
    }
    if(!isShop){ // entrance door + canopy on south face
      vplane(group,x,1.5,z+d/2+0.06,2.2,3.0,M.dark,0);
      box(group,x,3.25,z+d/2+0.8,4.2,0.18,1.7,M.metal,{cast:true});
    }else{ // shop awning
      const aw=box(group,x,3.6,z+d/2+1.0,w*0.72,0.14,2.1,
        L({color:[0xc0392b,0x2471a3,0xb7950b,0x1e8449][i%4]}),{cast:true});
      aw.rotation.x=0.32;
    }
  });

  // ---------- village houses + church ----------
  function house(x,z,w,d,h,mat,roofMat,ry){
    const g=new THREE.Group(); g.position.set(x,0,z); g.rotation.y=ry||0;
    group.add(g);
    box(g,0,h/2,0,w,h,d,mat,{cast:true,uvU:6,uvV:3});
    const roofH=Math.min(w,d)*0.42;
    const roof=new THREE.Mesh(gableGeo(w+0.9,roofH,d+0.9),roofMat);
    add(g,roof,0,h,0,{cast:true});
    vplane(g,0,1.25,d/2+0.06,1.3,2.5,M.darkWood,0);
    ibox('concrete',x+w/4,h+roofH*0.55,z,0.7,1.6,0.7); // chimney
    return g;
  }
  HOUSES.forEach(([x,z,w,d,h,c],i)=>
    house(x,z,w,d,h,houseMats[c],i%3?M.roof:L({color:0x6d4c41}),0));
  { // church with spire
    const [x,z,w,d,h]=CHURCH;
    box(group,x,h/2,z,w,h,d,L({color:0xf2ead8}),{cast:true,uvU:6,uvV:3});
    add(group,new THREE.Mesh(gableGeo(w+1,3.6,d+1),L({color:0x5d6d7e})),
      x,h,z,{cast:true});
    box(group,x,h+2.2,z+d/2-1.6,3,7,3,L({color:0xf2ead8}),{cast:true});
    cone(group,x,h+8.2,z+d/2-1.6,2.4,5.4,L({color:0x5d6d7e}),{seg:4,cast:true})
      .rotation.y=Math.PI/4;
    vplane(group,x,2,z+d/2+0.06,2.4,4,M.darkWood,0);
    const crossM=L({map:signTex('✚','#ffffff','#c0392b')});
    vplane(group,x,h-1.6,z+d/2+0.06,2.2,2.2,crossM,0);
  }
  // well
  cyl(group,WELL[0],0.55,WELL[1],1.05,1.15,1.1,M.concrete,{seg:12,cast:true});
  for(const dx of[-1,1]) box(group,WELL[0]+dx,1.6,WELL[1],0.16,2.2,0.16,M.darkWood,{});
  add(group,new THREE.Mesh(gableGeo(2.8,0.9,2.2),M.roof),WELL[0],2.7,WELL[1],{cast:true});

  // ---------- camp warehouses, farm, petrol pump ----------
  for(const [x,z,w,d,h] of WAREHOUSES){
    box(group,x,h/2,z,w,h,d,M.corrugated,{cast:true,uvU:4,uvV:4});
    add(group,new THREE.Mesh(gableGeo(w+0.8,2.0,d+0.8),M.corrugated),x,h,z,{cast:true});
    vplane(group,x,2.6,z+d/2+0.06,7,5.2,M.metal,0);          // big shutter door
    for(let i=-2;i<=2;i++) ibox('dark',x+i*1.4,2.6,z+d/2+0.1,0.14,5.2,0.06);
  }
  { // barn + silo + farmhouse + windmill
    const [x,z,w,d,h]=BARN;
    box(group,x,h/2,z,w,h,d,M.barn,{cast:true,uvU:8,uvV:8});
    add(group,new THREE.Mesh(gableGeo(w+1,3.4,d+1),L({color:0x707880})),x,h,z,{cast:true});
    cyl(group,SILO[0],SILO[3]/2,SILO[1],SILO[2],SILO[2],SILO[3],M.metal,{seg:16,cast:true});
    cone(group,SILO[0],SILO[3]+1.1,SILO[1],SILO[2]+0.35,2.2,M.red,{seg:16,cast:true});
    house(FARMHOUSE[0],FARMHOUSE[1],FARMHOUSE[2],FARMHOUSE[3],FARMHOUSE[4],
      houseMats[1],M.roof,0);
  }
  const windmillBlades=new THREE.Group();
  {
    const [x,z]=WINDMILL;
    for(const [dx,dz] of[[-1,-1],[1,-1],[-1,1],[1,1]]){
      const leg=box(group,x+dx*0.85,4.5,z+dz*0.85,0.22,9.4,0.22,M.metal,{cast:true});
      leg.rotation.z=-dx*0.1; leg.rotation.x=dz*0.1;
    }
    box(group,x,9.3,z,1.5,1.3,1.5,M.metal,{cast:true});
    windmillBlades.position.set(x,9.3,z+1.05); group.add(windmillBlades);
    for(let i=0;i<4;i++){
      const blade=box(windmillBlades,0,2.1,0,0.85,4.2,0.08,M.white,{cast:true});
      const holder=new THREE.Group(); holder.rotation.z=i*Math.PI/2;
      windmillBlades.remove(blade); holder.add(blade); windmillBlades.add(holder);
    }
    cone(group,x,9.3,z-1.7,0.9,1.8,M.red,{seg:4}).rotation.x=-Math.PI/2;
  }
  { // petrol pump: shop + canopy + pumps + price sign
    const [x,z,w,d,h]=GAS_SHOP;
    box(group,x,h/2,z,w,h,d,shopMats[1],{cast:true,uvU:6,uvV:h});
    box(group,x,h+0.25,z,w+0.5,0.5,d+0.5,M.red,{cast:true});
    const [cx,cz,cw,cd,top]=GAS_CANOPY;
    box(group,cx,top-0.25,cz,cw,0.5,cd,M.white,{cast:true});
    box(group,cx,top+0.12,cz,cw+0.4,0.28,cd+0.4,M.red,{cast:true});
    for(const px of[-40,-26]) for(const pz of[10.5,19.5])
      cyl(group,px,(top-0.5)/2,pz,0.26,0.26,top-0.5,M.metal,{seg:10,cast:true});
    for(const px of[-37,-29]){
      box(group,px,0.75,15,1.1,1.5,0.8,M.white,{cast:true});
      box(group,px,1.15,14.55,0.8,0.6,0.1,M.dark,{});
    }
    const sm=L({map:signTex('YASIR PETROL','#c0392b','#ffffff')});
    vplane(group,cx,top-0.25,cz-cd/2-0.28,11,1.5,sm,Math.PI);
  }

  // ---------- containers, parked cars, signs ----------
  for(const [x,z,rot,c,baseY] of CONTAINERS){
    const w=rot?2.6:6.2, d=rot?6.2:2.6;
    box(group,x,(baseY||0)+1.3,z,w,2.6,d,containerMats[c],
      {cast:true,uvU:6.2,uvV:2.6});
  }
  const carCols=[0xe74c3c,0x3498db,0xf1c40f,0xecf0f1,0x2ecc71,0x95a5a6];
  function parkedCar(x,z,rot,c){
    const T=(lx,lz)=>rot?[x+lz,z-lx]:[x+lx,z+lz];   // local -> world offset
    const D=(a,b)=>rot?[b,a]:[a,b];                  // local dims -> world dims
    let [px,pz]=T(0,0),[sx,sz]=D(4.5,2.0);
    ibox('white',px,0.62,pz,sx,0.85,sz,{color:carCols[c]});
    [px,pz]=T(-0.2,0);[sx,sz]=D(2.3,1.8);
    ibox('dark',px,1.28,pz,sx,0.72,sz);
    [sx,sz]=D(2.0,1.86); ibox('glass',px,1.32,pz,sx,0.6,sz);
    for(const [wx,wz] of[[-1.55,-0.95],[1.55,-0.95],[-1.55,0.95],[1.55,0.95]]){
      const [vx,vz]=T(wx,wz);
      icyl('dark',vx,0.42,vz,0.42,0.3,rot?{rz:Math.PI/2}:{rx:Math.PI/2});
    }
    for(const hz of[-0.6,0.6]){const [vx,vz]=T(2.28,hz);[sx,sz]=D(0.08,0.5);
      ibox('lampHead',vx,0.72,vz,sx,0.28,sz);}
  }
  for(const [x,z,rot,c] of PARKED_CARS) parkedCar(x,z,rot,c);
  for(const [sx,sz,text,yaw] of SIGNS){
    for(const dx of[-2.6,2.6]) icyl('metal',sx+dx,2.3,sz,0.14,4.6);
    const sm=L({map:signTex(text,'#14532d','#ffffff')});
    const board=box(group,sx,5.4,sz,6.4,2.0,0.22,M.darkWood,{cast:true});
    board.rotation.y=yaw;
    vplane(group,sx+Math.sin(yaw)*0.14,5.4,sz+Math.cos(yaw)*0.14,6.2,1.85,sm,yaw);
  }

  // ---------- bridges ----------
  for(const [bz,bw,deckY,kind] of BRIDGES){
    const deckMat=kind==='road'?M.concrete:M.plank;
    box(group,RIVER_X,deckY-0.28,bz,32,0.55,bw,deckMat,{cast:true,uvU:4,uvV:4});
    if(kind==='road') flat(group,RIVER_X,deckY+0.02,bz,32,bw-1.2,M.road,
      {uvRep:[32/12,1]});
    for(const side of[-1,1]){ // rails: top bar + posts
      box(group,RIVER_X,deckY+1.0,bz+side*(bw/2-0.18),32,0.16,0.3,M.metal,{cast:true});
      box(group,RIVER_X,deckY+0.55,bz+side*(bw/2-0.18),32,0.1,0.12,M.metal,{});
      for(let px=47;px<=77;px+=3.75)
        ibox('metal',px,deckY+0.5,bz+side*(bw/2-0.18),0.16,1.05,0.16);
    }
    for(const [px,pz] of[[54,bz-bw/2+0.7],[70,bz+bw/2-0.7]])
      cyl(group,px,(deckY-0.55)/2-0.8,pz,0.85,1.0,deckY+1.0,M.concrete,{seg:10,cast:true});
    // smooth approach wedges over the stepped colliders
    for(const dir of[-1,1]){
      const len=Math.ceil(deckY/0.45)*0.8, ang=Math.atan2(deckY,len);
      const wedge=box(group,RIVER_X+dir*(16+len/2),deckY/2-0.12,bz,
        Math.hypot(len,deckY),0.24,bw,kind==='road'?M.concrete:M.plank,{cast:true});
      wedge.rotation.z=-dir*ang;
    }
  }

  // ---------- watch towers ----------
  for(const {x,z,baseY,topY} of TOWER_INFO){
    for(const lx of[-2.2,2.2]) for(const lz of[-2.2,2.2])
      ibox('darkWood',x+lx,baseY+(topY-0.4-baseY)/2,z+lz,0.42,topY-0.4-baseY,0.42);
    for(const side of[-1,1]){ // cross braces
      ibox('wood',x,baseY+3.3,z+side*2.2,6.4,0.18,0.18,{rz:0.72});
      ibox('wood',x+side*2.2,baseY+3.3,z,0.18,0.18,6.4,{rx:0.72});
    }
    box(group,x,topY-0.2,z,5.2,0.4,5.2,M.plank,{cast:true,uvU:3,uvV:3});
    box(group,x-3.7,baseY+3.3,z+4.1,1.7,0.4,2.9,M.plank,{cast:true});
    box(group,x+3.3,topY-0.2,z+1.6,1.6,0.4,2.2,M.plank,{cast:true});
    // rails
    const rail=(rx,rz,rw,rd)=>{ibox('wood',rx,topY+0.95,rz,rw,0.14,rd);
      ibox('wood',rx,topY+0.5,rz,rw===0.14?0.1:rw,0.1,rd===0.14?0.1:rd);};
    rail(x,z-2.42,5.2,0.14); rail(x-2.42,z,0.14,5.2);
    rail(x+2.42,z-0.9,0.14,3.4); rail(x-0.9,z+2.42,3.4,0.14);
    // roof on 4 posts
    for(const lx of[-2.3,2.3]) for(const lz of[-2.3,2.3])
      ibox('darkWood',x+lx,topY+1.3,z+lz,0.18,2.6,0.18);
    cone(group,x,topY+3.35,z,4.6,1.7,M.roof,{seg:4,cast:true}).rotation.y=Math.PI/4;
  }

  // ---------- instanced props (one draw call each) ----------
  const unitBox=new THREE.BoxGeometry(1,1,1);
  for(const [name,items] of Object.entries(iboxLists))
    if(items.length) instanced(unitBox,M[name],items,{cast:true});
  for(const [name,items] of Object.entries(icylLists))
    if(items.length) instanced(new THREE.CylinderGeometry(1,1,1,10),M[name],
      items,{cast:true});
  instanced(new THREE.ConeGeometry(1,1,7),M.mountain,coneLists.mountain,{});
  if(coneLists.snow.length)
    instanced(new THREE.ConeGeometry(1,1,7),M.snow,coneLists.snow,{});
  instanced(unitBox,M.crate,CRATES.map(c=>({x:c.x,y:c.y,z:c.z,ry:c.ry,
    sx:c.s,sy:c.s,sz:c.s})),{cast:true});
  instanced(unitBox,M.plank,STEP_VISUALS.map(s=>({x:s.x,y:s.y-0.11,z:s.z,
    sx:s.w,sy:0.22,sz:s.d})),{cast:true});
  for(const f of STAIR_FLIGHTS){ // slanted stringer under each flight
    const len=Math.hypot(f.x2-f.x1,f.z2-f.z1,f.y2-f.y1);
    const alongX=Math.abs(f.x2-f.x1)>Math.abs(f.z2-f.z1);
    ibox('darkWood',(f.x1+f.x2)/2,(f.y1+f.y2)/2-0.35,(f.z1+f.z2)/2,
      alongX?len:0.18,0.3,alongX?0.18:len,
      alongX?{rz:Math.atan2(f.y2-f.y1,f.x2-f.x1)}
            :{rx:-Math.atan2(f.y2-f.y1,f.z2-f.z1)});
  }
  instanced(unitBox,M.metal,acUnits,{cast:false});
  // trees: trunks + pine cones + round canopies (2 greens)
  instanced(new THREE.CylinderGeometry(0.2,0.32,1,7),M.trunk,
    TREES.map(t=>({x:t.x,y:terrainHeight(t.x,t.z)+1.1*t.s,z:t.z,
      sx:t.s,sy:2.2*t.s,sz:t.s,ry:t.x})),{cast:true});
  instanced(new THREE.ConeGeometry(1.55,3.8,9),M.pine,
    TREES.filter(t=>t.type===0).map(t=>({x:t.x,
      y:terrainHeight(t.x,t.z)+3.6*t.s,z:t.z,sx:t.s,sy:t.s,sz:t.s,ry:t.z})),
    {cast:true});
  const roundTrees=TREES.filter(t=>t.type===1);
  instanced(new THREE.SphereGeometry(1.65,10,8),M.leaf,
    roundTrees.filter((t,i)=>i%2===0).map(t=>({x:t.x,
      y:terrainHeight(t.x,t.z)+3.3*t.s,z:t.z,sx:t.s,sy:t.s*0.9,sz:t.s,ry:t.x})),
    {cast:true});
  instanced(new THREE.SphereGeometry(1.65,10,8),M.leaf2,
    roundTrees.filter((t,i)=>i%2===1).map(t=>({x:t.x,
      y:terrainHeight(t.x,t.z)+3.3*t.s,z:t.z,sx:t.s,sy:t.s*0.9,sz:t.s,ry:t.x})),
    {cast:true});
  instanced(new THREE.IcosahedronGeometry(1,0),M.rock,
    ROCKS.map(r=>({x:r.x,y:terrainHeight(r.x,r.z)+r.s*0.42,z:r.z,ry:r.ry,
      rx:r.ry*0.7,sx:r.s,sy:r.s*0.78,sz:r.s})),{cast:true});
  const barrelCols=[0xc0392b,0x2471a3,0x229954,0xb7950b];
  instanced(new THREE.CylinderGeometry(0.42,0.42,1.05,12),L({color:0xffffff}),
    BARRELS.map(b=>({x:b.x,y:terrainHeight(b.x,b.z)+0.53,z:b.z,
      color:barrelCols[b.c]})),{cast:true});
  instanced(new THREE.CylinderGeometry(0.85,0.85,1.5,12),M.hay,
    HAY.map(([x,z,rot])=>({x,y:terrainHeight(x,z)+0.85,z,
      rz:rot?0:Math.PI/2,rx:rot?Math.PI/2:0})),{cast:true});
  // street lamps: poles + arms + glowing heads
  instanced(new THREE.CylinderGeometry(0.09,0.13,4.8,8),M.metal,
    LAMPS.map(l=>({x:l.x,y:2.4,z:l.z})),{cast:true});
  instanced(unitBox,M.metal,LAMPS.map(l=>({
    x:l.x+Math.sin(l.ry)*0.95,y:4.78,z:l.z+Math.cos(l.ry)*0.95,ry:l.ry,
    sx:0.14,sy:0.14,sz:2.0})),{});
  instanced(new THREE.SphereGeometry(0.24,10,8),M.lampHead,
    LAMPS.map(l=>({x:l.x+Math.sin(l.ry)*1.85,y:4.68,
      z:l.z+Math.cos(l.ry)*1.85})),{});
  // fences: instanced posts + rail boxes per segment
  const fencePosts=[];
  for(const [x1,z1,x2,z2] of FENCES){
    const len=Math.hypot(x2-x1,z2-z1), n=Math.max(2,Math.round(len/2.4));
    for(let i=0;i<=n;i++) fencePosts.push({
      x:x1+(x2-x1)*i/n,y:terrainHeight(x1+(x2-x1)*i/n,z1+(z2-z1)*i/n)+0.55,
      z:z1+(z2-z1)*i/n,sx:0.16,sy:1.1,sz:0.16});
    const horiz=z1===z2;
    for(const ry of[0.45,0.9])
      ibox('wood',(x1+x2)/2,ry,(z1+z2)/2,horiz?len:0.09,0.13,horiz?0.09:len);
  }
  instanced(unitBox,M.darkWood,fencePosts,{cast:true});
  // concrete barriers with yellow stripe
  for(const [x,z,len,dir] of BARRIERS){
    ibox('concrete',x,0.58,z,dir?0.6:len,1.15,dir?len:0.6);
    ibox('yellow',x,1.02,z,dir?0.66:len,0.22,dir?len:0.66);
  }
  // sandbag walls: two instanced layers of squashed spheres
  const bags=[];
  for(const [x,z,len,dir] of SANDBAGS){
    const n=Math.floor(len/0.95);
    for(let layer=0;layer<2;layer++)for(let i=0;i<n;i++){
      const t=-len/2+0.5+i*0.95+(layer?0.45:0);
      bags.push({x:x+(dir?0:t),y:0.3+layer*0.48,z:z+(dir?t:0),
        ry:dir?Math.PI/2:0,sx:1.05,sy:0.55,sz:0.72});
    }
  }
  instanced(new THREE.SphereGeometry(0.55,8,6),M.sandbag,bags,{cast:true});
  // crop rows in farm fields
  const crops=[];
  for(const [cx,cz,w,d] of FIELDS){
    const step=low?2.4:1.7;
    for(let x=cx-w/2+1;x<cx+w/2-0.5;x+=step)
      for(let z=cz-d/2+1;z<cz+d/2-0.5;z+=step)
        crops.push({x:x+(vrng()*0.5-0.25),y:0.5,z:z+(vrng()*0.5-0.25),
          sx:0.8+vrng()*0.5,sy:0.9+vrng()*0.7,sz:0.8+vrng()*0.5,ry:vrng()*3});
  }
  instanced(new THREE.ConeGeometry(0.55,1.1,7),M.crop,crops,{});
  // grass tufts (alpha-tested blades, visual only)
  {
    const tufts=[], target=low?320:850;
    for(let i=0;i<target*4&&tufts.length<target;i++){
      const x=(vrng()*2-1)*152, z=(vrng()*2-1)*152;
      if(!clearOf(x,z,0.4)) continue;
      if(insideRect(x,z,-68,-68,60,60,0)) continue;   // not on city pavement
      tufts.push({x,y:terrainHeight(x,z)+0.34,z,ry:vrng()*Math.PI,
        sx:0.9+vrng()*0.7,sy:0.8+vrng()*0.6,sz:1});
    }
    const tuftMat=L({map:bladeTex,alphaTest:0.42,side:THREE.DoubleSide});
    instanced(new THREE.PlaneGeometry(1.1,0.75),tuftMat,tufts,{receive:false});
  }
  // clouds: instanced flattened puffs, drift in update()
  const cloudPuffs=[];
  const cloudCount=low?11:18;
  for(let i=0;i<cloudCount;i++){
    const cx=(vrng()*2-1)*270, cy=56+vrng()*24, cz=(vrng()*2-1)*270;
    const n=4+((vrng()*3)|0);
    for(let j=0;j<n;j++) cloudPuffs.push({
      x:cx+j*4.2-n*2.1+(vrng()*2-1),y:cy+(vrng()*2-1)*1.1,z:cz+(vrng()*2-1)*2.4,
      sx:3.4+vrng()*3.6,sy:1.15+vrng()*0.7,sz:2.6+vrng()*2.2});
  }
  const cloudMesh=instanced(new THREE.SphereGeometry(1,10,8),M.cloud,
    cloudPuffs,{receive:false});
  // birds circling high above the plaza
  const birds=[];
  for(let i=0;i<6;i++){
    const b=new THREE.Group(); group.add(b);
    const wl=new THREE.Group(), wr=new THREE.Group(); b.add(wl); b.add(wr);
    box(wl,-0.62,0,0,1.25,0.05,0.34,M.dark,{}); box(wr,0.62,0,0,1.25,0.05,0.34,M.dark,{});
    box(b,0,0,0,0.28,0.22,0.85,M.white,{});
    birds.push({g:b,wl,wr,phase:i*1.13,r:34+i*7,h:36+i*2.4,speed:0.11+i*0.012});
  }

  // ---------- per-frame update ----------
  let elapsed=0;
  function update(dt,playerX,playerZ){
    elapsed+=dt;
    waterTex.offset.y-=dt*0.05;                       // flowing river
    windmillBlades.rotation.z+=dt*1.35;
    fountainWater.scale.setScalar(1+Math.sin(elapsed*3.2)*0.035);
    cloudPuffs.forEach((p,i)=>{                        // drift + wrap
      let x=p.x+elapsed*1.25;
      x=((x+300)%600+600)%600-300;
      _e.set(0,0,0); _q.setFromEuler(_e);
      _v.set(x,p.y,p.z); _s.set(p.sx,p.sy,p.sz);
      _m4.compose(_v,_q,_s); cloudMesh.setMatrixAt(i,_m4);
    });
    cloudMesh.instanceMatrix.needsUpdate=true;
    for(const b of birds){
      const a=elapsed*b.speed+b.phase;
      b.g.position.set(-10+Math.cos(a)*b.r,b.h+Math.sin(elapsed*0.9+b.phase)*1.6,
        Math.sin(a)*b.r);
      b.g.rotation.y=-a;
      const flap=Math.sin(elapsed*9+b.phase*3)*0.55;
      b.wl.rotation.z=flap; b.wr.rotation.z=-flap;
    }
    if(playerX!==undefined){                           // shadow follows player
      const tx=Math.round(playerX/6)*6, tz=Math.round(playerZ/6)*6;
      sun.position.set(tx+sunDir.x*160,sunDir.y*160,tz+sunDir.z*160);
      sun.target.position.set(tx,0,tz);
      if(sun.target.updateMatrixWorld) sun.target.updateMatrixWorld();
    }
  }
  update(0,0,0);
  return {
    group, sun, update,
    colliders:MAP_BOXES, spawns:SPAWN_POINTS, loot:LOOT_POINTS,
    vehicleSpawns:VEHICLE_SPAWNS, bound:MAP_BOUND,
    stats:{meshes:meshCount,colliders:MAP_BOXES.length,trees:TREES.length,
      quality:low?'low':'high'},
  };
}

// Static minimap background: draw this, then zone + players on top.
// ctx = 2d context, S = canvas size in px (square).
function drawMinimapBase(ctx,S){
  const sc=S/340, X=x=>S/2+x*sc, Y=z=>S/2+z*sc;
  ctx.fillStyle='#3e7d33'; ctx.fillRect(0,0,S,S);
  ctx.fillStyle='#8f979c'; ctx.fillRect(X(-130),Y(-130),124*sc,124*sc); // city
  ctx.fillStyle='#2e7fb8'; ctx.fillRect(X(RIVER_X-9),0,18*sc,S);        // river
  ctx.fillStyle='#4a4f54';
  for(const [cx,cz,w,d] of ROAD_RECTS)
    ctx.fillRect(X(cx-w/2),Y(cz-d/2),Math.max(1.5,w*sc),Math.max(1.5,d*sc));
  ctx.fillStyle='#c8ccd0';
  for(const b of BUILDINGS) ctx.fillRect(X(b[0]-b[2]/2),Y(b[1]-b[3]/2),b[2]*sc,b[3]*sc);
  ctx.fillStyle='#e8d9ae';
  for(const b of HOUSES) ctx.fillRect(X(b[0]-b[2]/2),Y(b[1]-b[3]/2),b[2]*sc,b[3]*sc);
  ctx.fillStyle='#9aa3ab';
  for(const b of WAREHOUSES) ctx.fillRect(X(b[0]-b[2]/2),Y(b[1]-b[3]/2),b[2]*sc,b[3]*sc);
  ctx.fillStyle='rgba(255,255,255,.92)';
  ctx.font='bold '+Math.max(8,S*0.052)+'px Arial'; ctx.textAlign='center';
  for(const zn of MAP_ZONES) if(zn.r>=30) ctx.fillText(zn.name,X(zn.x),Y(zn.z));
}

export {
  MAP_SIZE, MAP_BOUND, RIVER_X, ROAD_RECTS, FLAT_ZONES, HILLS,
  terrainHeight, BUILDINGS, HOUSES, WAREHOUSES, TOWERS, TOWER_INFO, BRIDGES,
  TREES, ROCKS, LAMPS, PARKED_CARS, MAP_BOXES, SPAWN_POINTS, LOOT_POINTS,
  VEHICLE_SPAWNS,
  ZONE_STAGES_V3, MAP_ZONES, groundHeightAt, collideXZ, rayBoxT,
  createMap, drawMinimapBase,
};
