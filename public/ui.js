// ============================================================
// Yasir Gun Fight 3D v3 — UI / HUD / SOUND / MOBILE  (Worker 4)
// ------------------------------------------------------------
// Drop-in ES module. No assets, no dependencies, no THREE.
// It injects its own CSS + DOM (ids prefixed "ygf-") so it can
// sit on top of the v2 single-file game without id clashes.
//
//   import { initUI, updateHUD, showHUD, sfx } from './ui.js';
//   initUI({ onPlay, onAction, onMove, onLook, onSettingsChange });
//
// See ui-notes.md for the full integration contract.
// ============================================================

const LS_SETTINGS = 'ygf_settings_v3';
const LS_NAME = 'ygf_name'; // v2 compatibility key

export const DEFAULT_SETTINGS = {
  name: '',
  mode: 'solo',              // 'solo' | 'squad'
  botCount: 25,              // 10 | 25 | 50 | 100 (host ka join bhejta hai)
  skin: '#2e7d32',           // character preview / outfit colour
  sensitivity: 1.0,          // 0.3 .. 2.5 multiplier
  graphics: 'medium',        // 'low' | 'medium' | 'high'
  sound: true,               // master SFX on/off
  music: true,               // lobby music on/off
  volume: 0.9,               // 0 .. 1 master volume
  layout: {
    preset: 'classic',       // 'classic' | 'pro' | 'lefty'
    size: 1.0,               // mobile button scale 0.7 .. 1.4
    opacity: 0.85,           // mobile button opacity 0.3 .. 1
    positions: {},           // { controlId: {left:%, top:%} } custom drag
  },
};

let settings = loadSettings();
let opts = {};
let root = null;             // injected container
let els = {};                // cached elements
let inGame = false;
let editingLayout = false;

function deepMerge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(over || {})) {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])
        && base[k] && typeof base[k] === 'object') out[k] = deepMerge(base[k], over[k]);
    else if (over[k] !== undefined) out[k] = over[k];
  }
  return out;
}

export function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch (e) { saved = {}; }
  const s = deepMerge(DEFAULT_SETTINGS, saved);
  if (!s.name) { try { s.name = localStorage.getItem(LS_NAME) || ''; } catch (e) {} }
  s.sensitivity = Math.min(2.5, Math.max(0.3, +s.sensitivity || 1));
  s.volume = Math.min(1, Math.max(0, Number.isFinite(+s.volume) ? +s.volume : 0.9));
  if (!['low', 'medium', 'high'].includes(s.graphics)) s.graphics = 'medium';
  if (!['solo', 'squad'].includes(s.mode)) s.mode = 'solo';
  if (![10, 25, 50, 100].includes(+s.botCount)) s.botCount = 25; else s.botCount = +s.botCount;
  return s;
}

export function saveSettings() {
  try {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
    if (settings.name) localStorage.setItem(LS_NAME, settings.name);
  } catch (e) {}
}

export function getSettings() { return JSON.parse(JSON.stringify(settings)); }
export function getSensitivity() { return settings.sensitivity; }

function emit(name, detail) {
  try { window.dispatchEvent(new CustomEvent('ygf:' + name, { detail })); } catch (e) {}
}

function settingsChanged(key) {
  saveSettings();
  applyAudioSettings();
  applyLayoutVars();
  if (typeof opts.onSettingsChange === 'function') opts.onSettingsChange(getSettings(), key);
  emit('settings', { settings: getSettings(), key });
}

// ------------------------------------------------------------
// CSS
// ------------------------------------------------------------
const CSS = `
#ygf-root{position:fixed;inset:0;z-index:90;pointer-events:none;
  font-family:"Segoe UI",Arial,Helvetica,sans-serif;color:#fff;
  --ygf-yellow:#f7b500;--ygf-yellow2:#ffd60a;--ygf-panel:rgba(10,14,10,.72);
  --ygf-line:rgba(255,255,255,.22);--ygf-btn-scale:1;--ygf-btn-opacity:.85}
#ygf-root *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
#ygf-root button{font-family:inherit;cursor:pointer;color:#fff}
.ygf-hidden{display:none!important}

/* ---------- LOBBY ---------- */
#ygf-lobby{position:absolute;inset:0;pointer-events:auto;overflow:hidden;
  background:
    radial-gradient(ellipse 90% 55% at 50% 108%,rgba(247,181,0,.28),transparent 60%),
    radial-gradient(ellipse 60% 45% at 50% 30%,rgba(70,130,70,.5),transparent 70%),
    linear-gradient(180deg,#0a1a2e 0%,#123524 46%,#0b2417 78%,#06150d 100%)}
#ygf-lobby:before{content:"";position:absolute;left:0;right:0;bottom:0;height:34%;
  background:
    linear-gradient(180deg,transparent,rgba(0,0,0,.55)),
    repeating-linear-gradient(90deg,transparent 0 46px,rgba(0,0,0,.35) 46px 50px);
  clip-path:polygon(0 62%,6% 38%,13% 55%,20% 26%,28% 50%,36% 34%,45% 58%,54% 30%,63% 52%,71% 24%,79% 48%,87% 36%,94% 56%,100% 40%,100% 100%,0 100%);
  opacity:.8}
#ygf-lobby:after{content:"";position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(ellipse at center,transparent 55%,rgba(0,0,0,.55) 100%)}
.ygf-topbar{position:absolute;top:0;left:0;right:0;z-index:5;display:flex;align-items:center;gap:10px;
  padding:calc(10px + env(safe-area-inset-top)) calc(14px + env(safe-area-inset-right)) 10px calc(14px + env(safe-area-inset-left))}
.ygf-logo{font-size:clamp(19px,3.4vw,30px);font-weight:900;letter-spacing:2px;color:var(--ygf-yellow2);
  text-shadow:0 2px 0 #92400e,0 4px 14px rgba(0,0,0,.8);white-space:nowrap}
.ygf-logo span{color:#ff4757}
.ygf-logo small{display:block;font-size:10px;letter-spacing:5px;color:#cfe8d4;text-shadow:none;font-weight:700}
.ygf-spacer{flex:1}
.ygf-chip{display:flex;align-items:center;gap:6px;background:rgba(0,0,0,.55);border:1px solid var(--ygf-line);
  border-radius:999px;padding:6px 13px;font-weight:800;font-size:14px;white-space:nowrap}
.ygf-chip b{color:var(--ygf-yellow2)}
.ygf-iconbtn{width:44px;height:44px;border-radius:12px;border:1px solid var(--ygf-line);
  background:rgba(0,0,0,.55);font-size:21px;display:flex;align-items:center;justify-content:center}
.ygf-iconbtn:active{transform:scale(.94)}
.ygf-lobby-grid{position:absolute;inset:0;z-index:4;display:grid;
  grid-template-columns:minmax(190px,300px) 1fr minmax(230px,330px);gap:12px;align-items:end;
  padding:74px calc(16px + env(safe-area-inset-right)) calc(18px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))}
.ygf-panel{background:var(--ygf-panel);border:1px solid var(--ygf-line);border-radius:16px;
  padding:14px;backdrop-filter:blur(6px);box-shadow:0 10px 30px rgba(0,0,0,.45)}
.ygf-panel h3{font-size:12px;letter-spacing:3px;color:#b9d8c0;margin:0 0 10px;font-weight:800}
.ygf-mode{display:flex;align-items:center;gap:12px;width:100%;text-align:left;margin-bottom:10px;
  background:rgba(255,255,255,.06);border:2px solid transparent;border-radius:14px;padding:12px 13px}
.ygf-mode .ic{font-size:27px;line-height:1}
.ygf-mode b{display:block;font-size:18px;letter-spacing:1px}
.ygf-mode small{opacity:.8;font-size:12px}
.ygf-mode.sel{border-color:var(--ygf-yellow);background:linear-gradient(90deg,rgba(247,181,0,.3),rgba(247,181,0,.08))}
.ygf-mode:active{transform:scale(.98)}
.ygf-help{font-size:12.5px;line-height:1.65;opacity:.92}
.ygf-help b{color:var(--ygf-yellow2)}
/* character preview */
.ygf-preview-wrap{position:relative;height:100%;min-height:260px;display:flex;align-items:flex-end;justify-content:center}
#ygf-preview-mount{position:relative;width:min(340px,42vw);height:min(62vh,520px);min-height:250px}
.ygf-spotlight{position:absolute;left:50%;top:-6%;width:78%;height:96%;transform:translateX(-50%);
  background:linear-gradient(180deg,rgba(255,240,180,.34),rgba(255,240,180,.02) 78%);
  clip-path:polygon(38% 0,62% 0,100% 100%,0 100%);pointer-events:none}
.ygf-platform{position:absolute;left:50%;bottom:2%;width:88%;height:44px;transform:translateX(-50%);
  border-radius:50%;background:radial-gradient(ellipse at center,rgba(247,181,0,.75),rgba(120,70,0,.25) 62%,transparent 72%);
  box-shadow:0 0 42px rgba(247,181,0,.45)}
.ygf-soldier{position:absolute;left:50%;bottom:5%;height:88%;transform:translateX(-50%);
  filter:drop-shadow(0 14px 16px rgba(0,0,0,.65));animation:ygf-bob 2.6s ease-in-out infinite}
@keyframes ygf-bob{0%,100%{transform:translateX(-50%) translateY(0)}50%{transform:translateX(-50%) translateY(-7px)}}
.ygf-preview-name{position:absolute;left:50%;bottom:calc(5% + 2px);transform:translate(-50%,100%);
  font-weight:900;letter-spacing:2px;font-size:clamp(14px,2.2vw,20px);color:#fff;text-shadow:0 2px 8px #000;white-space:nowrap}
.ygf-skins{position:absolute;left:50%;bottom:-34px;transform:translateX(-50%);display:flex;gap:9px}
.ygf-skin{width:26px;height:26px;border-radius:50%;border:3px solid rgba(255,255,255,.55);padding:0}
.ygf-skin.sel{border-color:var(--ygf-yellow2);transform:scale(1.18)}
/* right column: name + play */
.ygf-name-label{font-size:12px;letter-spacing:3px;color:#b9d8c0;font-weight:800;margin-bottom:7px}
#ygf-name{width:100%;padding:13px 15px;font-size:19px;font-weight:700;border-radius:12px;
  border:2px solid var(--ygf-line);background:rgba(0,0,0,.6);color:#fff;text-align:center;outline:none}
#ygf-name:focus{border-color:var(--ygf-yellow)}
#ygf-play{width:100%;margin-top:13px;padding:19px 10px;font-size:clamp(26px,4vw,36px);font-weight:900;
  letter-spacing:4px;color:#1a1000;border:none;
  background:linear-gradient(180deg,#ffe45e,#f7b500 55%,#e08a00);
  clip-path:polygon(14px 0,100% 0,calc(100% - 14px) 100%,0 100%);
  box-shadow:0 8px 26px rgba(247,181,0,.4);animation:ygf-pulse 1.8s ease-in-out infinite}
#ygf-play:active{transform:translateY(3px) scale(.99)}
#ygf-play[disabled]{opacity:.6;animation:none}
@keyframes ygf-pulse{0%,100%{filter:brightness(1)}50%{filter:brightness(1.13)}}
.ygf-lobby-row{display:flex;gap:10px;margin-top:11px}
.ygf-lobby-row button{flex:1;padding:12px 6px;font-size:15px;font-weight:800;letter-spacing:1px;
  border-radius:12px;border:1px solid var(--ygf-line);background:rgba(255,255,255,.08)}
.ygf-lobby-row button:active{transform:scale(.97)}
#ygf-status{margin-top:10px;min-height:19px;text-align:center;color:#7bed9f;font-size:14px;font-weight:700}
.ygf-tagline{text-align:center;font-size:13px;opacity:.9;margin-top:2px}

/* ---------- SETTINGS ---------- */
#ygf-settings{position:absolute;inset:0;z-index:40;pointer-events:auto;display:flex;
  align-items:center;justify-content:center;background:rgba(0,0,0,.62);padding:14px}
.ygf-settings-card{width:min(560px,96vw);max-height:92vh;max-height:92dvh;overflow-y:auto;
  background:linear-gradient(180deg,#16241a,#0b1710);border:1px solid var(--ygf-line);
  border-radius:18px;padding:18px 20px;box-shadow:0 22px 60px rgba(0,0,0,.7)}
.ygf-settings-card h2{margin:0 0 4px;font-size:23px;letter-spacing:2px;color:var(--ygf-yellow2)}
.ygf-set-row{display:flex;align-items:center;justify-content:space-between;gap:14px;
  padding:13px 2px;border-bottom:1px solid rgba(255,255,255,.09)}
.ygf-set-row .lab b{display:block;font-size:16px}
.ygf-set-row .lab small{opacity:.75;font-size:12.5px}
.ygf-seg{display:flex;background:rgba(0,0,0,.55);border:1px solid var(--ygf-line);border-radius:11px;overflow:hidden}
.ygf-seg button{border:none;background:transparent;padding:10px 15px;font-weight:800;font-size:14px;letter-spacing:.5px}
.ygf-seg button.sel{background:var(--ygf-yellow);color:#1a1000}
.ygf-switch{position:relative;width:60px;height:32px;border-radius:999px;border:1px solid var(--ygf-line);
  background:rgba(255,255,255,.14);flex:none;padding:0}
.ygf-switch:after{content:"";position:absolute;top:3px;left:4px;width:24px;height:24px;border-radius:50%;
  background:#fff;transition:left .16s}
.ygf-switch.on{background:#2ed573}
.ygf-switch.on:after{left:30px}
.ygf-slider-wrap{display:flex;align-items:center;gap:10px;min-width:min(230px,46vw)}
.ygf-slider-wrap output{font-weight:900;color:var(--ygf-yellow2);min-width:44px;text-align:right}
input.ygf-range{-webkit-appearance:none;appearance:none;flex:1;height:8px;border-radius:99px;
  background:linear-gradient(90deg,var(--ygf-yellow),rgba(255,255,255,.2));outline:none}
input.ygf-range::-webkit-slider-thumb{-webkit-appearance:none;width:26px;height:26px;border-radius:50%;
  background:#fff;border:3px solid var(--ygf-yellow);box-shadow:0 2px 8px rgba(0,0,0,.5)}
input.ygf-range::-moz-range-thumb{width:22px;height:22px;border-radius:50%;background:#fff;border:3px solid var(--ygf-yellow)}
.ygf-wide-btn{width:100%;margin-top:14px;padding:14px;font-size:16px;font-weight:900;letter-spacing:1px;
  border-radius:12px;border:1px solid var(--ygf-line);background:rgba(255,255,255,.09)}
.ygf-wide-btn.primary{background:linear-gradient(180deg,#ffe45e,#f7b500);color:#1a1000;border:none}
.ygf-wide-btn:active{transform:scale(.98)}

/* ---------- HUD ---------- */
#ygf-hud{position:absolute;inset:0;pointer-events:none}
#ygf-look{position:absolute;inset:0;pointer-events:none}
@media (pointer:coarse){#ygf-look{pointer-events:auto}}
.ygf-compass{position:absolute;top:calc(8px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);
  width:min(430px,52vw);height:34px;overflow:hidden;border-radius:9px;
  background:linear-gradient(90deg,transparent,rgba(0,0,0,.5) 18%,rgba(0,0,0,.5) 82%,transparent)}
.ygf-compass-strip{position:absolute;top:0;left:50%;height:100%;white-space:nowrap;will-change:transform}
.ygf-compass-strip span{position:absolute;top:3px;transform:translateX(-50%);font-size:13px;font-weight:800;
  text-shadow:0 1px 3px #000;color:#dfeee2}
.ygf-compass-strip span.card{font-size:17px;color:#fff}
.ygf-compass-strip span.north{color:#ff4757}
.ygf-compass-strip i{position:absolute;bottom:3px;width:2px;height:8px;background:rgba(255,255,255,.65);transform:translateX(-50%)}
.ygf-compass-mark{position:absolute;left:50%;top:0;transform:translateX(-50%);color:var(--ygf-yellow2);
  font-size:13px;text-shadow:0 1px 3px #000;z-index:2}
.ygf-hud-topright{position:absolute;top:calc(10px + env(safe-area-inset-top));
  right:calc(12px + env(safe-area-inset-right));display:flex;gap:8px;align-items:center}
.ygf-alive,.ygf-kills{background:rgba(0,0,0,.55);border:1px solid var(--ygf-line);border-radius:10px;
  padding:7px 13px;font-weight:900;font-size:16px;text-shadow:0 1px 3px #000}
.ygf-alive b{color:#7bed9f}.ygf-kills b{color:var(--ygf-yellow2)}
.ygf-hud-gear{pointer-events:auto;width:40px;height:40px;border-radius:10px;font-size:19px;
  border:1px solid var(--ygf-line);background:rgba(0,0,0,.55)}
/* crosshair + hitmarker */
.ygf-cross{position:absolute;left:50%;top:50%;width:34px;height:34px;transform:translate(-50%,-50%)}
.ygf-cross i{position:absolute;background:#fff;box-shadow:0 0 4px #000;border-radius:2px}
.ygf-cross i:nth-child(1){left:50%;top:0;width:2px;height:10px;transform:translateX(-50%)}
.ygf-cross i:nth-child(2){left:50%;bottom:0;width:2px;height:10px;transform:translateX(-50%)}
.ygf-cross i:nth-child(3){left:0;top:50%;width:10px;height:2px;transform:translateY(-50%)}
.ygf-cross i:nth-child(4){right:0;top:50%;width:10px;height:2px;transform:translateY(-50%)}
.ygf-cross:after{content:"";position:absolute;left:50%;top:50%;width:3px;height:3px;border-radius:50%;
  background:var(--ygf-yellow2);transform:translate(-50%,-50%);box-shadow:0 0 4px #000}
#ygf-hitmark{position:absolute;left:50%;top:41%;transform:translate(-50%,-50%);font-size:38px;font-weight:900;
  color:var(--ygf-yellow2);text-shadow:0 0 7px #000;opacity:0;transition:opacity .15s;white-space:nowrap}
#ygf-banner{position:absolute;left:50%;top:24%;transform:translate(-50%,-50%) scale(.9);text-align:center;
  font-size:clamp(24px,5vw,42px);font-weight:900;letter-spacing:2px;color:var(--ygf-yellow2);
  text-shadow:0 3px 0 #92400e,0 6px 22px rgba(0,0,0,.8);opacity:0;transition:all .22s;white-space:nowrap}
#ygf-banner.show{opacity:1;transform:translate(-50%,-50%) scale(1)}
/* health + boost */
.ygf-vitals{position:absolute;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));
  transform:translateX(-50%);width:min(380px,44vw)}
.ygf-boostbar{height:9px;margin-bottom:4px;border-radius:5px;overflow:hidden;position:relative;
  background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.5)}
#ygf-boostfill{height:100%;width:0;background:linear-gradient(90deg,#ffa502,#ffd60a);transition:width .25s}
.ygf-boostbar:after{content:"";position:absolute;inset:0;
  background:repeating-linear-gradient(90deg,transparent 0 calc(25% - 2px),rgba(0,0,0,.75) calc(25% - 2px) 25%)}
.ygf-hpbar{height:19px;border-radius:6px;overflow:hidden;position:relative;
  background:rgba(0,0,0,.6);border:2px solid rgba(255,255,255,.85);transform:skewX(-12deg)}
#ygf-hpfill{height:100%;width:100%;background:linear-gradient(90deg,#2ed573,#7bed9f);transition:width .2s}
#ygf-hptext{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  font-weight:900;font-size:14px;text-shadow:0 1px 3px #000;transform:skewX(12deg)}
.ygf-vitals.low #ygf-hpfill{background:linear-gradient(90deg,#ff4757,#ff6b81)}
.ygf-vitals.low{animation:ygf-lowhp .7s ease-in-out infinite}
@keyframes ygf-lowhp{50%{filter:brightness(1.5)}}
/* weapon slots */
.ygf-weapons{position:absolute;right:calc(14px + env(safe-area-inset-right));
  bottom:calc(14px + env(safe-area-inset-bottom));display:flex;gap:8px;align-items:flex-end}
.ygf-slot{pointer-events:auto;width:78px;padding:7px 8px 6px;text-align:left;border-radius:11px;
  border:2px solid rgba(255,255,255,.28);background:rgba(0,0,0,.52);backdrop-filter:blur(3px)}
.ygf-slot .key{display:inline-block;background:rgba(255,255,255,.22);border-radius:4px;
  padding:0 6px;font-size:11px;font-weight:900;margin-bottom:3px}
.ygf-slot .wname{display:block;font-size:13px;font-weight:900;letter-spacing:1px;color:#dfeee2;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ygf-slot .wammo{font-size:17px;font-weight:900;line-height:1.1}
.ygf-slot .wammo small{font-size:13px;opacity:.75}
.ygf-slot.sel{border-color:var(--ygf-yellow);background:linear-gradient(180deg,rgba(247,181,0,.4),rgba(0,0,0,.55))}
.ygf-slot.sel .wname{color:var(--ygf-yellow2)}
.ygf-slot:active{transform:scale(.96)}
@media (pointer:coarse){.ygf-weapons{bottom:calc(112px + env(safe-area-inset-bottom));right:auto;left:50%;transform:translateX(-50%)}
  .ygf-slot{width:60px;padding:5px 6px}.ygf-slot .wname{font-size:10px}.ygf-slot .wammo{font-size:14px}.ygf-vitals{width:min(320px,38vw)}}
.ygf-bots{display:flex;gap:8px;margin-top:11px}
.ygf-bots button{flex:1;padding:11px 4px;font-size:16px;font-weight:900;border-radius:11px;
  border:1px solid var(--ygf-line);background:rgba(255,255,255,.08)}
.ygf-bots button.sel{background:var(--ygf-yellow);color:#1a1000;border-color:var(--ygf-yellow)}

/* ---------- MOBILE CONTROLS ---------- */
.ygf-mctrl{display:none;position:absolute;z-index:30;border-radius:50%;
  border:2px solid rgba(255,255,255,.7);background:rgba(0,0,0,.42);color:#fff;font-weight:900;
  align-items:center;justify-content:center;text-align:center;pointer-events:auto;
  opacity:var(--ygf-btn-opacity);touch-action:none;user-select:none;-webkit-user-select:none;
  transform:scale(var(--ygf-btn-scale));line-height:1.15}
.ygf-mctrl .ic{font-size:21px;display:block}
.ygf-mctrl .tx{font-size:10px;letter-spacing:.5px;display:block}
.ygf-mctrl.pressed{background:rgba(247,181,0,.65)!important;transform:scale(calc(var(--ygf-btn-scale)*.92))}
.ygf-mctrl.toggled{background:rgba(247,181,0,.6)!important;border-color:var(--ygf-yellow2)}
@media (pointer:coarse){.ygf-mctrl{display:flex}#ygf-joy{display:block}}
#ygf-root.ygf-force-mobile .ygf-mctrl{display:flex}
#ygf-root.ygf-force-mobile #ygf-joy{display:block}
#ygf-root.ygf-editing .ygf-mctrl{display:flex;border-style:dashed;border-color:var(--ygf-yellow2)}
#ygf-root.ygf-editing #ygf-joy{display:block;border-style:dashed;border-color:var(--ygf-yellow2)}
#ygf-joy{display:none;position:absolute;left:calc(24px + env(safe-area-inset-left));
  bottom:calc(24px + env(safe-area-inset-bottom));width:132px;height:132px;border-radius:50%;z-index:30;
  border:2px solid rgba(255,255,255,.55);background:rgba(0,0,0,.3);pointer-events:auto;
  opacity:var(--ygf-btn-opacity);touch-action:none}
#ygf-stick{position:absolute;left:50%;top:50%;width:54px;height:54px;border-radius:50%;
  background:radial-gradient(circle at 35% 30%,rgba(255,255,255,.95),rgba(255,255,255,.45));
  transform:translate(-50%,-50%);box-shadow:0 4px 14px rgba(0,0,0,.5)}
#ygf-fire-r{right:calc(26px + env(safe-area-inset-right));bottom:calc(92px + env(safe-area-inset-bottom));
  width:96px;height:96px;background:rgba(255,60,60,.5)}
#ygf-fire-r .ic{font-size:32px}
#ygf-fire-l{left:calc(30px + env(safe-area-inset-left));bottom:calc(176px + env(safe-area-inset-bottom));
  width:72px;height:72px;background:rgba(255,60,60,.45)}
#ygf-fire-l .ic{font-size:24px}
#ygf-jump{right:calc(140px + env(safe-area-inset-right));bottom:calc(28px + env(safe-area-inset-bottom));width:66px;height:66px}
#ygf-ads{right:calc(40px + env(safe-area-inset-right));bottom:calc(206px + env(safe-area-inset-bottom));width:64px;height:64px}
#ygf-weapon{right:calc(142px + env(safe-area-inset-right));bottom:calc(112px + env(safe-area-inset-bottom));width:64px;height:64px}
#ygf-reload{right:calc(224px + env(safe-area-inset-right));bottom:calc(30px + env(safe-area-inset-bottom));width:58px;height:58px}
#ygf-crouch{right:calc(228px + env(safe-area-inset-right));bottom:calc(104px + env(safe-area-inset-bottom));width:56px;height:56px}
#ygf-grenade{right:calc(126px + env(safe-area-inset-right));bottom:calc(196px + env(safe-area-inset-bottom));width:56px;height:56px}
#ygf-interact{left:50%;bottom:calc(118px + env(safe-area-inset-bottom));margin-left:-34px;width:68px;height:68px;
  background:rgba(46,213,115,.45)}
#ygf-editbar{position:absolute;left:50%;top:calc(52px + env(safe-area-inset-top));transform:translateX(-50%);
  z-index:45;pointer-events:auto;display:flex;gap:10px;align-items:center;background:rgba(0,0,0,.75);
  border:1px solid var(--ygf-yellow);border-radius:14px;padding:10px 14px;font-weight:800;font-size:14px}
#ygf-editbar button{padding:9px 16px;border-radius:10px;border:none;font-weight:900;background:var(--ygf-yellow);color:#1a1000}
#ygf-editbar button.ghost{background:rgba(255,255,255,.15);color:#fff}
@media (max-height:500px){
  .ygf-lobby-grid{padding-top:62px;padding-bottom:12px}
  .ygf-help{display:none}
  #ygf-preview-mount{height:56vh;min-height:210px}
  #ygf-play{padding:14px 10px}
  .ygf-mode{padding:9px 11px}.ygf-mode b{font-size:16px}
}
@media (max-width:760px){
  .ygf-lobby-grid{grid-template-columns:minmax(150px,32vw) 1fr minmax(190px,38vw);gap:8px}
  .ygf-chip.hide-sm{display:none}
  .ygf-slot{width:76px}
}
`;

// ------------------------------------------------------------
// DOM
// ------------------------------------------------------------
const SKINS = ['#2e7d32', '#1565c0', '#c62828', '#6a1b9a', '#ef6c00', '#37474f'];

function soldierSVG(color) {
  return `
  <svg class="ygf-soldier" viewBox="0 0 200 340" aria-hidden="true">
    <ellipse cx="100" cy="326" rx="52" ry="10" fill="rgba(0,0,0,.45)"/>
    <rect x="72" y="196" width="24" height="118" rx="9" fill="#263238"/>
    <rect x="104" y="196" width="24" height="118" rx="9" fill="#1c262c"/>
    <rect x="64" y="306" width="36" height="16" rx="5" fill="#111"/>
    <rect x="100" y="306" width="36" height="16" rx="5" fill="#111"/>
    <rect x="58" y="96" width="84" height="112" rx="20" fill="${color}"/>
    <rect x="70" y="112" width="60" height="72" rx="10" fill="#263238"/>
    <rect x="78" y="124" width="20" height="26" rx="4" fill="#455a64"/>
    <rect x="102" y="124" width="20" height="26" rx="4" fill="#455a64"/>
    <rect x="58" y="188" width="84" height="14" fill="#111"/>
    <rect x="30" y="104" width="26" height="86" rx="12" fill="${color}" transform="rotate(14 43 104)"/>
    <rect x="144" y="104" width="26" height="86" rx="12" fill="${color}" transform="rotate(-24 157 104)"/>
    <g transform="rotate(24 150 190)">
      <rect x="142" y="120" width="15" height="118" rx="5" fill="#15181c"/>
      <rect x="146" y="96" width="7" height="34" fill="#15181c"/>
      <rect x="136" y="176" width="13" height="34" rx="4" fill="#3e2723"/>
      <rect x="154" y="150" width="10" height="30" rx="3" fill="#37474f"/>
    </g>
    <circle cx="100" cy="66" r="34" fill="#f2c79b"/>
    <path d="M62 66 a38 38 0 0 1 76 0 l4 8 -84 0 z" fill="${color}"/>
    <rect x="58" y="70" width="84" height="9" rx="4" fill="#1c262c"/>
    <rect x="76" y="60" width="48" height="13" rx="6" fill="#10222e"/>
    <rect x="82" y="62" width="15" height="5" rx="2" fill="#9fd8ff"/>
  </svg>`;
}

function compassStripHTML() {
  const names = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  let html = '';
  // 3 copies of the 360deg strip so it can wrap seamlessly.
  for (let copy = -1; copy <= 1; copy++) {
    for (let deg = 0; deg < 360; deg += 15) {
      const x = (copy * 360 + deg) * 2; // 2px per degree
      if (names[deg]) {
        html += `<span class="card${deg === 0 ? ' north' : ''}" style="left:${x}px">${names[deg]}</span>`;
      } else if (deg % 45 === 0 || deg % 30 === 0) {
        html += `<span style="left:${x}px">${deg}</span>`;
      }
      html += `<i style="left:${x}px"></i>`;
    }
  }
  return html;
}

const MOBILE_BUTTONS = [
  { id: 'fire-r',   action: 'fire',     icon: '🔥', label: 'FIRE' },
  { id: 'fire-l',   action: 'fire',     icon: '🔥', label: 'FIRE' },
  { id: 'jump',     action: 'jump',     icon: '⬆',  label: 'JUMP' },
  { id: 'ads',      action: 'ads',      icon: '🎯', label: 'AIM', toggle: true },
  { id: 'weapon',   action: 'weapon',   icon: '🔫', label: 'WEAPON' },
  { id: 'reload',   action: 'reload',   icon: '↻',  label: 'RELOAD' },
  { id: 'crouch',   action: 'crouch',   icon: '⬇',  label: 'CROUCH', toggle: true },
  { id: 'grenade',  action: 'grenade',  icon: '💣', label: 'NADE' },
  { id: 'interact', action: 'interact', icon: '🚗', label: 'USE', hidden: true },
];

function buildDOM() {
  root = document.createElement('div');
  root.id = 'ygf-root';
  if (opts.forceMobile) root.classList.add('ygf-force-mobile');
  root.innerHTML = `
  <!-- ===== LOBBY ===== -->
  <div id="ygf-lobby">
    <div class="ygf-topbar">
      <div class="ygf-logo">YASIR <span>GUN FIGHT</span> 3D<small>BATTLEGROUNDS</small></div>
      <div class="ygf-spacer"></div>
      <div class="ygf-chip hide-sm">🏆 <b id="ygf-chip-wins">0</b>&nbsp;Wins</div>
      <div class="ygf-chip">🪙 <b id="ygf-chip-coins">0</b></div>
      <button class="ygf-iconbtn" id="ygf-lobby-sound" title="Sound on/off">🔊</button>
      <button class="ygf-iconbtn" id="ygf-lobby-settings" title="Settings">⚙️</button>
    </div>
    <div class="ygf-lobby-grid">
      <div>
        <div class="ygf-panel">
          <h3>MODE CHUNO</h3>
          <button class="ygf-mode" data-mode="solo">
            <span class="ic">🧍</span>
            <span><b>SOLO</b><small>Akela sab ke khilaf — aakhri banda jeetega</small></span>
          </button>
          <button class="ygf-mode" data-mode="squad">
            <span class="ic">👥</span>
            <span><b>SQUAD</b><small>Team ke saath fight — bots bhi tumhari team me</small></span>
          </button>
          <div class="ygf-help">
            ⌨️ <b>WASD</b> chalo · 🖱️ mouse dekho · 🔫 click goli<br>
            🎯 Right-click aim · <b>1-6</b> weapons · <b>R</b> reload<br>
            <b>F</b> gaadi · <b>G</b> grenade · <b>H</b> heal · <b>C</b> crouch<br>
            <b>Shift</b> tez bhago · <b>Space</b> jump · <b>Enter</b> chat<br>
            📱 Mobile: joystick + dono taraf FIRE button
          </div>
        </div>
      </div>
      <div class="ygf-preview-wrap">
        <div id="ygf-preview-mount">
          <div class="ygf-spotlight"></div>
          <div class="ygf-platform"></div>
          <div id="ygf-preview-art">${soldierSVG(settings.skin)}</div>
          <div class="ygf-preview-name" id="ygf-preview-name">YASIR</div>
          <div class="ygf-skins" id="ygf-skins">
            ${SKINS.map(c => `<button class="ygf-skin" data-skin="${c}" style="background:${c}" title="Outfit colour"></button>`).join('')}
          </div>
        </div>
      </div>
      <div>
        <div class="ygf-panel">
          <div class="ygf-name-label">APNA NAAM</div>
          <input id="ygf-name" maxlength="16" placeholder="Apna naam likho (jaise Yasir)" autocomplete="off">
          <div class="ygf-name-label" style="margin-top:11px">🤖 BOTS KITNE?</div>
          <div class="ygf-bots" id="ygf-bots">
            ${[10,25,50,100].map(n => `<button data-bots="${n}">🤖 ${n}</button>`).join('')}
          </div>
          <button id="ygf-play">▶ PLAY</button>
          <div class="ygf-lobby-row">
            <button id="ygf-open-settings">⚙️ SETTINGS</button>
            <button id="ygf-open-layout">📱 CONTROLS</button>
          </div>
          <div id="ygf-status"></div>
          <div class="ygf-tagline">🏆 Zone sikudta jayega — aakhri banda / squad jeetega!</div>
        </div>
      </div>
    </div>
  </div>

  <!-- ===== HUD ===== -->
  <div id="ygf-hud" class="ygf-hidden">
    <div id="ygf-look"></div>
    <div class="ygf-compass"><div class="ygf-compass-mark">▼</div>
      <div class="ygf-compass-strip" id="ygf-compass-strip">${compassStripHTML()}</div></div>
    <div class="ygf-hud-topright">
      <div class="ygf-alive">👥 ALIVE <b id="ygf-alive">—</b></div>
      <div class="ygf-kills">☠ KILLS <b id="ygf-kills">0</b></div>
      <button class="ygf-hud-gear" id="ygf-hud-settings" title="Settings">⚙️</button>
    </div>
    <div class="ygf-cross" id="ygf-cross"><i></i><i></i><i></i><i></i></div>
    <div id="ygf-hitmark">✕</div>
    <div id="ygf-banner"></div>
    <div class="ygf-vitals" id="ygf-vitals">
      <div class="ygf-boostbar"><div id="ygf-boostfill"></div></div>
      <div class="ygf-hpbar"><div id="ygf-hpfill"></div><div id="ygf-hptext">❤️ 100</div></div>
    </div>
    <div class="ygf-weapons" id="ygf-weapons"></div>
    <div id="ygf-joy"><div id="ygf-stick"></div></div>
    ${MOBILE_BUTTONS.map(b => `
      <div class="ygf-mctrl${b.hidden ? ' ygf-hidden' : ''}" id="ygf-${b.id}" data-action="${b.action}"
           ${b.toggle ? 'data-toggle="1"' : ''}>
        <span><span class="ic">${b.icon}</span><span class="tx">${b.label}</span></span>
      </div>`).join('')}
    <div id="ygf-editbar" class="ygf-hidden">
      <span>✋ Buttons ko drag karke jagah badlo</span>
      <button class="ghost" id="ygf-edit-reset">RESET</button>
      <button id="ygf-edit-done">DONE ✓</button>
    </div>
  </div>

  <!-- ===== SETTINGS ===== -->
  <div id="ygf-settings" class="ygf-hidden">
    <div class="ygf-settings-card">
      <h2>⚙️ SETTINGS</h2>
      <div class="ygf-set-row">
        <div class="lab"><b>🎯 Sensitivity</b><small>Mouse / ungli ghumane ki speed</small></div>
        <div class="ygf-slider-wrap">
          <input class="ygf-range" id="ygf-set-sens" type="range" min="0.3" max="2.5" step="0.05">
          <output id="ygf-set-sens-out"></output>
        </div>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>🖥️ Graphics Quality</b><small>Phone slow ho to LOW rakho</small></div>
        <div class="ygf-seg" id="ygf-set-graphics">
          <button data-val="low">LOW</button><button data-val="medium">MED</button><button data-val="high">HIGH</button>
        </div>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>🔊 Sound</b><small>Goli, kadam, gaadi — sab awazein</small></div>
        <button class="ygf-switch" id="ygf-set-sound" aria-label="Sound on/off"></button>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>🎵 Lobby Music</b><small>Menu wali background dhun</small></div>
        <button class="ygf-switch" id="ygf-set-music" aria-label="Music on/off"></button>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>🔈 Volume</b><small>Awaz kitni tez ho</small></div>
        <div class="ygf-slider-wrap">
          <input class="ygf-range" id="ygf-set-volume" type="range" min="0" max="1" step="0.05">
          <output id="ygf-set-volume-out"></output>
        </div>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>📱 Controls Layout</b><small>Button ki jagah ka style</small></div>
        <div class="ygf-seg" id="ygf-set-preset">
          <button data-val="classic">CLASSIC</button><button data-val="pro">PRO</button><button data-val="lefty">LEFTY</button>
        </div>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>🔘 Button Size</b><small>Mobile buttons bade/chhote</small></div>
        <div class="ygf-slider-wrap">
          <input class="ygf-range" id="ygf-set-btnsize" type="range" min="0.7" max="1.4" step="0.05">
          <output id="ygf-set-btnsize-out"></output>
        </div>
      </div>
      <div class="ygf-set-row">
        <div class="lab"><b>👁️ Button Opacity</b><small>Buttons kitne saaf dikhein</small></div>
        <div class="ygf-slider-wrap">
          <input class="ygf-range" id="ygf-set-btnopacity" type="range" min="0.3" max="1" step="0.05">
          <output id="ygf-set-btnopacity-out"></output>
        </div>
      </div>
      <button class="ygf-wide-btn" id="ygf-set-edit-layout">✋ BUTTONS KI JAGAH BADLO (DRAG)</button>
      <button class="ygf-wide-btn primary" id="ygf-settings-close">✓ HO GAYA — BAND KARO</button>
    </div>
  </div>`;

  const style = document.createElement('style');
  style.id = 'ygf-style';
  style.textContent = CSS;
  document.head.appendChild(style);
  document.body.appendChild(root);

  els = {};
  root.querySelectorAll('[id]').forEach(el => { els[el.id.replace(/^ygf-/, '')] = el; });
}

// ------------------------------------------------------------
// Public: init / screens
// ------------------------------------------------------------
export function initUI(options = {}) {
  opts = options;
  settings = loadSettings();
  if (!document.getElementById('ygf-root')) buildDOM();
  else { root = document.getElementById('ygf-root'); }

  // Hide the v2 menu/HUD pieces this module replaces (opt out with
  // replaceLegacy:false if the integrator deleted them already).
  if (opts.replaceLegacy !== false) {
    ['menu', 'hpwrap', 'ammo', 'cross', 'joy'].forEach(id => {
      const el = document.getElementById(id); if (el) el.style.display = 'none';
    });
    document.querySelectorAll('.mbtn').forEach(el => { el.style.display = 'none'; });
  }

  bindLobby();
  bindSettings();
  bindMobile();
  syncSettingsUI();
  applyLayoutVars();
  applyLayoutPositions();
  updateHUD({ hp: 100, boost: 0, alive: null, kills: 0, yaw: 0 });
  setWeapons(opts.weapons || [
    { id: 'rifle', label: 'RIFLE', ammo: 30, max: 30 },
    { id: 'pistol', label: 'PISTOL', ammo: 12, max: 12 },
    { id: 'sniper', label: 'SNIPER', ammo: 5, max: 5 },
  ], opts.activeWeapon || 'rifle');

  if (typeof opts.onPreviewMount === 'function') {
    opts.onPreviewMount(els['preview-mount'], settings.skin);
  }
  // Browsers need a user gesture before audio: start lobby music on
  // the first tap/click anywhere while the lobby is visible.
  const kickAudio = () => {
    initAudio();
    if (!inGame && settings.music) startLobbyMusic();
    window.removeEventListener('pointerdown', kickAudio);
  };
  window.addEventListener('pointerdown', kickAudio);

  if (typeof opts.onSettingsChange === 'function') opts.onSettingsChange(getSettings(), 'init');
  return YGFUI;
}

export function showLobby(statusText) {
  if (!els.lobby) return;
  inGame = false;
  els.lobby.classList.remove('ygf-hidden');
  els.hud.classList.add('ygf-hidden');
  setPlayLoading(false);
  if (statusText !== undefined) setStatus(statusText);
  if (settings.music) startLobbyMusic();
}

export function showHUD() {
  if (!els.hud) return;
  inGame = true;
  els.lobby.classList.add('ygf-hidden');
  els.hud.classList.remove('ygf-hidden');
  closeSettings();
  stopLobbyMusic();
}

export function setStatus(text) { if (els.status) els.status.textContent = text || ''; }

export function setPlayLoading(loading, text) {
  if (!els.play) return;
  els.play.disabled = !!loading;
  els.play.textContent = loading ? (text || '⏳ CONNECTING…') : '▶ PLAY';
}

export function setLobbyStats({ wins, coins } = {}) {
  if (wins !== undefined && els['chip-wins']) els['chip-wins'].textContent = wins;
  if (coins !== undefined && els['chip-coins']) els['chip-coins'].textContent = coins;
}

export function getPreviewMount() { return els['preview-mount'] || null; }

// ------------------------------------------------------------
// Lobby bindings
// ------------------------------------------------------------
function bindLobby() {
  const nameInput = els.name;
  nameInput.value = settings.name || '';
  syncPreviewName();
  nameInput.addEventListener('input', () => {
    settings.name = nameInput.value.trim();
    syncPreviewName();
    saveSettings();
  });
  nameInput.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') els.play.click();
  });

  root.querySelectorAll('.ygf-mode').forEach(btn => {
    btn.classList.toggle('sel', btn.dataset.mode === settings.mode);
    btn.addEventListener('click', () => {
      initAudio(); sfx.uiClick();
      settings.mode = btn.dataset.mode;
      root.querySelectorAll('.ygf-mode').forEach(b =>
        b.classList.toggle('sel', b.dataset.mode === settings.mode));
      settingsChanged('mode');
    });
  });

  root.querySelectorAll('.ygf-skin').forEach(btn => {
    btn.classList.toggle('sel', btn.dataset.skin === settings.skin);
    btn.addEventListener('click', () => {
      initAudio(); sfx.uiClick();
      settings.skin = btn.dataset.skin;
      root.querySelectorAll('.ygf-skin').forEach(b =>
        b.classList.toggle('sel', b.dataset.skin === settings.skin));
      els['preview-art'].innerHTML = soldierSVG(settings.skin);
      if (typeof opts.onSkinChange === 'function') opts.onSkinChange(settings.skin);
      settingsChanged('skin');
    });
  });

  root.querySelectorAll('#ygf-bots button').forEach(btn => {
    btn.classList.toggle('sel', +btn.dataset.bots === settings.botCount);
    btn.addEventListener('click', () => {
      initAudio(); sfx.uiClick();
      settings.botCount = +btn.dataset.bots;
      root.querySelectorAll('#ygf-bots button').forEach(b =>
        b.classList.toggle('sel', +b.dataset.bots === settings.botCount));
      settingsChanged('botCount');
    });
  });

  els.play.addEventListener('click', () => {
    initAudio(); sfx.play();
    settings.name = nameInput.value.trim() || 'Yasir';
    nameInput.value = settings.name;
    syncPreviewName();
    saveSettings();
    const payload = { name: settings.name, mode: settings.mode, skin: settings.skin, botCount: settings.botCount, settings: getSettings() };
    emit('play', payload);
    if (typeof opts.onPlay === 'function') opts.onPlay(payload);
  });

  const openSettings = () => { initAudio(); sfx.uiClick(); openSettingsPanel(); };
  els['lobby-settings'].addEventListener('click', openSettings);
  els['open-settings'].addEventListener('click', openSettings);
  els['hud-settings'].addEventListener('click', openSettings);
  els['open-layout'].addEventListener('click', () => { initAudio(); sfx.uiClick(); startLayoutEdit(); });
  els['lobby-sound'].addEventListener('click', () => {
    settings.sound = !settings.sound;
    syncSettingsUI(); settingsChanged('sound');
    if (settings.sound) {
      initAudio(); sfx.uiClick();
      if (!inGame && settings.music) startLobbyMusic();
    }
  });
}

function syncPreviewName() {
  if (els['preview-name']) {
    els['preview-name'].textContent = (settings.name || 'YASIR').toUpperCase();
  }
}

// ------------------------------------------------------------
// Settings panel
// ------------------------------------------------------------
export function openSettingsPanel() {
  if (!els.settings) return;
  syncSettingsUI();
  els.settings.classList.remove('ygf-hidden');
  if (document.pointerLockElement) document.exitPointerLock();
}
export function closeSettings() { if (els.settings) els.settings.classList.add('ygf-hidden'); }

function segBind(id, get, set) {
  const seg = els[id];
  seg.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => { initAudio(); sfx.uiClick(); set(btn.dataset.val); syncSettingsUI(); });
  });
  seg._sync = () => seg.querySelectorAll('button').forEach(b =>
    b.classList.toggle('sel', b.dataset.val === get()));
}

function bindSettings() {
  els['settings-close'].addEventListener('click', () => { sfx.uiClick(); closeSettings(); });
  els.settings.addEventListener('pointerdown', e => { if (e.target === els.settings) closeSettings(); });

  els['set-sens'].addEventListener('input', e => {
    settings.sensitivity = +e.target.value;
    els['set-sens-out'].textContent = settings.sensitivity.toFixed(2) + '×';
    settingsChanged('sensitivity');
  });
  els['set-volume'].addEventListener('input', e => {
    settings.volume = +e.target.value;
    els['set-volume-out'].textContent = Math.round(settings.volume * 100) + '%';
    settingsChanged('volume');
  });
  els['set-btnsize'].addEventListener('input', e => {
    settings.layout.size = +e.target.value;
    els['set-btnsize-out'].textContent = Math.round(settings.layout.size * 100) + '%';
    settingsChanged('layout.size');
  });
  els['set-btnopacity'].addEventListener('input', e => {
    settings.layout.opacity = +e.target.value;
    els['set-btnopacity-out'].textContent = Math.round(settings.layout.opacity * 100) + '%';
    settingsChanged('layout.opacity');
  });

  segBind('set-graphics', () => settings.graphics, v => {
    settings.graphics = v; settingsChanged('graphics');
  });
  segBind('set-preset', () => settings.layout.preset, v => {
    settings.layout.preset = v;
    settings.layout.positions = presetPositions(v);
    applyLayoutPositions();
    settingsChanged('layout.preset');
  });

  els['set-sound'].addEventListener('click', () => {
    settings.sound = !settings.sound;
    syncSettingsUI(); settingsChanged('sound');
    if (settings.sound) {
      initAudio(); sfx.uiClick();
      if (!inGame && settings.music) startLobbyMusic();
    }
  });
  els['set-music'].addEventListener('click', () => {
    settings.music = !settings.music;
    if (settings.music) { settings.sound = true; initAudio(); if (!inGame) startLobbyMusic(); }
    else stopLobbyMusic();
    syncSettingsUI(); settingsChanged('music');
  });

  els['set-edit-layout'].addEventListener('click', () => { closeSettings(); startLayoutEdit(); });
}

function syncSettingsUI() {
  if (!els['set-sens']) return;
  els['set-sens'].value = settings.sensitivity;
  els['set-sens-out'].textContent = settings.sensitivity.toFixed(2) + '×';
  els['set-volume'].value = settings.volume;
  els['set-volume-out'].textContent = Math.round(settings.volume * 100) + '%';
  els['set-btnsize'].value = settings.layout.size;
  els['set-btnsize-out'].textContent = Math.round(settings.layout.size * 100) + '%';
  els['set-btnopacity'].value = settings.layout.opacity;
  els['set-btnopacity-out'].textContent = Math.round(settings.layout.opacity * 100) + '%';
  els['set-sound'].classList.toggle('on', !!settings.sound);
  els['set-music'].classList.toggle('on', !!settings.music);
  if (els['lobby-sound']) els['lobby-sound'].textContent = settings.sound ? '🔊' : '🔇';
  if (els['set-graphics']._sync) els['set-graphics']._sync();
  if (els['set-preset']._sync) els['set-preset']._sync();
}

// ------------------------------------------------------------
// HUD updates
// ------------------------------------------------------------
let weaponSlots = [];
let activeWeaponId = null;

export function setWeapons(list, activeId) {
  weaponSlots = (list || []).slice(0, 6); // v3: 6 weapons
  if (activeId) activeWeaponId = activeId;
  if (!els.weapons) return;
  els.weapons.innerHTML = weaponSlots.map((w, i) => `
    <button class="ygf-slot${w.id === activeWeaponId ? ' sel' : ''}" data-weapon="${w.id}">
      <span class="key">${i + 1}</span>
      <span class="wname">${escapeHtml(w.label || w.id)}</span>
      <span class="wammo">${w.ammo ?? '—'} <small>/ ${w.max ?? '—'}</small></span>
    </button>`).join('');
  els.weapons.querySelectorAll('.ygf-slot').forEach(slot => {
    slot.addEventListener('click', () => {
      initAudio();
      fireAction('weapon', true, { weapon: slot.dataset.weapon });
      fireAction('weapon', false, { weapon: slot.dataset.weapon });
      if (typeof opts.onWeaponSelect === 'function') opts.onWeaponSelect(slot.dataset.weapon);
      emit('weapon', { weapon: slot.dataset.weapon });
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Call every frame (cheap) or whenever values change.
// state: { hp, boost, alive, kills, yaw (radians, v2 convention),
//          headingDeg (overrides yaw), weapons, activeWeapon,
//          ammo, maxAmmo, reloading, showInteract, interactLabel }
export function updateHUD(state = {}) {
  if (!els.hud) return;
  if (state.hp !== undefined) {
    const hp = Math.max(0, Math.min(100, state.hp));
    els.hpfill.style.width = hp + '%';
    els.hptext.textContent = '❤️ ' + Math.round(hp);
    els.vitals.classList.toggle('low', hp > 0 && hp <= 25);
  }
  if (state.boost !== undefined) {
    els.boostfill.style.width = Math.max(0, Math.min(100, state.boost)) + '%';
  }
  if (state.alive !== undefined) els.alive.textContent = state.alive === null ? '—' : state.alive;
  if (state.kills !== undefined) els.kills.textContent = state.kills;

  let heading = state.headingDeg;
  if (heading === undefined && state.yaw !== undefined) {
    // v2: yaw=0 faces -Z (North), mouse-right decreases yaw.
    heading = ((-state.yaw * 180 / Math.PI) % 360 + 360) % 360;
  }
  if (heading !== undefined && els['compass-strip']) {
    els['compass-strip'].style.transform = `translateX(${-heading * 2}px)`;
  }

  if (state.weapons || state.activeWeapon) {
    setWeapons(state.weapons || weaponSlots, state.activeWeapon || activeWeaponId);
  } else if (state.ammo !== undefined && weaponSlots.length) {
    const cur = weaponSlots.find(w => w.id === activeWeaponId) || weaponSlots[0];
    cur.ammo = state.ammo;
    if (state.maxAmmo !== undefined) cur.max = state.maxAmmo;
    if (state.reloading !== undefined) {
      cur.label = (cur.baseLabel || cur.label || cur.id).replace(/ …$/, '') + (state.reloading ? ' …' : '');
    }
    setWeapons(weaponSlots, activeWeaponId);
  }

  if (state.showInteract !== undefined && els.interact) {
    els.interact.classList.toggle('ygf-hidden', !state.showInteract);
    if (state.interactLabel) {
      const tx = els.interact.querySelector('.tx');
      if (tx) tx.textContent = state.interactLabel;
    }
  }
}

let hitmarkTimer = null;
export function showHitmarker(headshot, dmg) {
  if (!els.hitmark) return;
  els.hitmark.textContent = headshot ? ('💥 HEADSHOT! -' + (dmg||'')) : ('✕ -' + (dmg||'Hit'));
  els.hitmark.style.opacity = 1;
  clearTimeout(hitmarkTimer);
  hitmarkTimer = setTimeout(() => { els.hitmark.style.opacity = 0; }, 750);
}

let bannerTimer = null;
export function showBanner(text, ms = 2400) {
  if (!els.banner) return;
  els.banner.textContent = text;
  els.banner.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => els.banner.classList.remove('show'), ms);
}

// ------------------------------------------------------------
// Mobile controls (joystick, both-side fire, drag layout)
// ------------------------------------------------------------
const CONTROL_IDS = ['joy', ...MOBILE_BUTTONS.map(b => b.id)];
const joyVec = { x: 0, y: 0, mag: 0 };
export function getJoystick() { return { ...joyVec }; }

function fireAction(action, down, extra = {}) {
  const payload = { action, down, ...extra };
  emit('action', payload);
  if (typeof opts.onAction === 'function') opts.onAction(action, down, extra);
}

function applyLayoutVars() {
  if (!root) return;
  root.style.setProperty('--ygf-btn-scale', settings.layout.size);
  root.style.setProperty('--ygf-btn-opacity', settings.layout.opacity);
}

// Preset positions are % of screen (left/top). 'classic' = CSS defaults.
function presetPositions(name) {
  if (name === 'pro') return {
    'fire-l': { left: 15, top: 34 }, 'fire-r': { left: 84, top: 58 },
    'jump': { left: 74, top: 76 }, 'ads': { left: 88, top: 38 },
    'weapon': { left: 72, top: 52 }, 'reload': { left: 63, top: 78 },
    'crouch': { left: 63, top: 56 }, 'grenade': { left: 80, top: 34 },
  };
  if (name === 'lefty') return {
    'joy': { left: 76, top: 62 },
    'fire-l': { left: 78, top: 34 }, 'fire-r': { left: 4, top: 58 },
    'jump': { left: 16, top: 76 }, 'ads': { left: 4, top: 38 },
    'weapon': { left: 17, top: 52 }, 'reload': { left: 28, top: 78 },
    'crouch': { left: 28, top: 56 }, 'grenade': { left: 12, top: 34 },
  };
  return {};
}

function applyLayoutPositions() {
  if (!root) return;
  const pos = settings.layout.positions || {};
  for (const id of CONTROL_IDS) {
    const el = els[id];
    if (!el) continue;
    if (pos[id]) {
      el.style.left = pos[id].left + '%';
      el.style.top = pos[id].top + '%';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.marginLeft = '0';
    } else {
      el.style.left = el.style.top = el.style.right = el.style.bottom = el.style.marginLeft = '';
    }
  }
}

let editReturnToLobby = false;
export function startLayoutEdit() {
  if (!root || editingLayout) return;
  editingLayout = true;
  editReturnToLobby = !inGame;
  els.lobby.classList.add('ygf-hidden');
  els.hud.classList.remove('ygf-hidden');
  els.editbar.classList.remove('ygf-hidden');
  if (els.interact) els.interact.classList.remove('ygf-hidden');
  root.classList.add('ygf-editing');
  showBanner('✋ Buttons drag karo', 1600);
}
export function endLayoutEdit() {
  if (!editingLayout) return;
  editingLayout = false;
  root.classList.remove('ygf-editing');
  els.editbar.classList.add('ygf-hidden');
  if (els.interact) els.interact.classList.add('ygf-hidden');
  saveSettings();
  settingsChanged('layout.positions');
  if (editReturnToLobby && !inGame) showLobby();
}

function bindMobile() {
  // Ref-count held actions so releasing the left FIRE button does
  // not stop firing while the right one is still held (and v.v.).
  const held = {};
  const heldAction = (action, down, extra) => {
    held[action] = Math.max(0, (held[action] || 0) + (down ? 1 : -1));
    if (down && held[action] === 1) fireAction(action, true, extra);
    if (!down && held[action] === 0) fireAction(action, false, extra);
  };
  // --- action buttons ---
  for (const cfg of MOBILE_BUTTONS) {
    const el = els[cfg.id];
    if (!el) continue;
    let activePointer = null;
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      initAudio();
      if (editingLayout) { startDrag(el, cfg.id, e); return; }
      if (activePointer !== null) return;
      activePointer = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      el.classList.add('pressed');
      if (cfg.toggle) {
        const on = !el.classList.contains('toggled');
        el.classList.toggle('toggled', on);
        fireAction(cfg.action, on, { button: cfg.id, toggled: on });
      } else {
        heldAction(cfg.action, true, { button: cfg.id });
      }
    });
    const release = e => {
      if (e.pointerId !== activePointer) return;
      activePointer = null;
      el.classList.remove('pressed');
      if (!cfg.toggle && !editingLayout) heldAction(cfg.action, false, { button: cfg.id });
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('contextmenu', e => e.preventDefault());
  }

  // --- joystick ---
  const joy = els.joy, stick = els.stick;
  let joyPointer = null;
  const joyMove = e => {
    const r = joy.getBoundingClientRect();
    let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    joyVec.x = dx; joyVec.y = dy; joyVec.mag = Math.min(1, m);
    stick.style.transform =
      `translate(calc(-50% + ${dx * 38}px), calc(-50% + ${dy * 38}px))`;
    if (typeof opts.onMove === 'function') opts.onMove(getJoystick());
    emit('move', getJoystick());
  };
  const joyReset = () => {
    joyPointer = null;
    joyVec.x = joyVec.y = joyVec.mag = 0;
    stick.style.transform = 'translate(-50%,-50%)';
    if (typeof opts.onMove === 'function') opts.onMove(getJoystick());
    emit('move', getJoystick());
  };
  joy.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation(); initAudio();
    if (editingLayout) { startDrag(joy, 'joy', e); return; }
    if (joyPointer !== null) return;
    joyPointer = e.pointerId;
    try { joy.setPointerCapture(e.pointerId); } catch (err) {}
    joyMove(e);
  });
  joy.addEventListener('pointermove', e => { if (e.pointerId === joyPointer) joyMove(e); });
  joy.addEventListener('pointerup', e => { if (e.pointerId === joyPointer) joyReset(); });
  joy.addEventListener('pointercancel', e => { if (e.pointerId === joyPointer) joyReset(); });

  // --- touch look (right-side drag; mouse is left to pointer-lock) ---
  const look = els.look;
  let lookPointer = null, lookLast = null;
  look.addEventListener('pointerdown', e => {
    if (editingLayout || e.pointerType === 'mouse') return;
    if (lookPointer !== null) return;
    lookPointer = e.pointerId;
    lookLast = { x: e.clientX, y: e.clientY };
    initAudio();
  });
  look.addEventListener('pointermove', e => {
    if (e.pointerId !== lookPointer || !lookLast) return;
    const sens = 0.005 * settings.sensitivity;
    const dYaw = -(e.clientX - lookLast.x) * sens;
    const dPitch = -(e.clientY - lookLast.y) * sens;
    lookLast = { x: e.clientX, y: e.clientY };
    if (typeof opts.onLook === 'function') opts.onLook(dYaw, dPitch);
    emit('look', { dYaw, dPitch });
  });
  const lookEnd = e => { if (e.pointerId === lookPointer) { lookPointer = null; lookLast = null; } };
  look.addEventListener('pointerup', lookEnd);
  look.addEventListener('pointercancel', lookEnd);

  // --- layout edit bar ---
  els['edit-done'].addEventListener('click', () => { sfx.uiClick(); endLayoutEdit(); });
  els['edit-reset'].addEventListener('click', () => {
    sfx.uiClick();
    settings.layout.positions = {};
    settings.layout.preset = 'classic';
    applyLayoutPositions();
    syncSettingsUI();
    saveSettings();
  });
}

// Drag a control while in layout-edit mode; stores % position.
function startDrag(el, id, startEvent) {
  const rect = el.getBoundingClientRect();
  const offX = startEvent.clientX - rect.left;
  const offY = startEvent.clientY - rect.top;
  const move = e => {
    const left = Math.max(0, Math.min(94, (e.clientX - offX) / innerWidth * 100));
    const top = Math.max(0, Math.min(90, (e.clientY - offY) / innerHeight * 100));
    settings.layout.positions[id] = {
      left: Math.round(left * 10) / 10,
      top: Math.round(top * 10) / 10,
    };
    settings.layout.preset = 'custom';
    applyLayoutPositions();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    saveSettings();
  };
  move(startEvent);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// ------------------------------------------------------------
// Audio — all synthesized with WebAudio, zero audio files
// ------------------------------------------------------------
let AC = null, masterGain = null, sfxGain = null, musicGain = null, noiseBuf = null;

export function initAudio() {
  if (!AC) {
    try {
      AC = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = AC.createGain();
      sfxGain = AC.createGain();
      musicGain = AC.createGain();
      sfxGain.connect(masterGain);
      musicGain.connect(masterGain);
      masterGain.connect(AC.destination);
      const n = AC.sampleRate * 2;
      noiseBuf = AC.createBuffer(1, n, AC.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      applyAudioSettings();
    } catch (e) { AC = null; }
  }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}

function applyAudioSettings() {
  if (!AC) return;
  const t = AC.currentTime;
  masterGain.gain.setTargetAtTime(settings.volume, t, 0.03);
  sfxGain.gain.setTargetAtTime(settings.sound ? 1 : 0, t, 0.03);
  musicGain.gain.setTargetAtTime(settings.sound && settings.music ? 0.55 : 0, t, 0.1);
}

function dest(pan) {
  if (pan && AC.createStereoPanner) {
    const p = AC.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(sfxGain);
    return p;
  }
  return sfxGain;
}

function tone({ freq = 440, slide = 0, dur = 0.15, vol = 0.15, type = 'sine', delay = 0, pan = 0 }) {
  if (!AC || !settings.sound) return;
  const t0 = AC.currentTime + delay;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(dest(pan));
  o.start(t0); o.stop(t0 + dur + 0.02);
}

function noise({ dur = 0.2, freq = 1200, slideFreq = 0, vol = 0.3, type = 'lowpass', delay = 0, pan = 0, q = 0.8 }) {
  if (!AC || !settings.sound) return;
  const t0 = AC.currentTime + delay;
  const src = AC.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = AC.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(freq, t0);
  if (slideFreq) f.frequency.exponentialRampToValueAtTime(Math.max(30, slideFreq), t0 + dur);
  const g = AC.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(f).connect(g).connect(dest(pan));
  src.start(t0, Math.random());
  src.stop(t0 + dur + 0.02);
}

// --- vehicle engine loop (persistent nodes) ---
let vehicle = null;
function vehicleStart() {
  if (!AC || !settings.sound || vehicle) return;
  const t = AC.currentTime;
  const osc = AC.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 58;
  const sub = AC.createOscillator(); sub.type = 'sine'; sub.frequency.value = 29;
  const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 2;
  const g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.16, t + 0.7); // engine cranks up
  const road = AC.createBufferSource(); road.buffer = noiseBuf; road.loop = true;
  const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 0.6;
  const roadGain = AC.createGain(); roadGain.gain.value = 0;
  osc.connect(lp); sub.connect(lp); lp.connect(g).connect(sfxGain);
  road.connect(bp).connect(roadGain).connect(sfxGain);
  osc.start(); sub.start(); road.start();
  vehicle = { osc, sub, lp, g, road, roadGain };
}
function vehicleSet(speed01 = 0, throttle = 0) {
  if (!vehicle || !AC) return;
  const t = AC.currentTime;
  const s = Math.max(0, Math.min(1, speed01));
  const rpm = 58 + s * 95 + throttle * 28;
  vehicle.osc.frequency.setTargetAtTime(rpm, t, 0.09);
  vehicle.sub.frequency.setTargetAtTime(rpm / 2, t, 0.09);
  vehicle.lp.frequency.setTargetAtTime(420 + s * 900, t, 0.1);
  vehicle.roadGain.gain.setTargetAtTime(s * 0.07, t, 0.15);
}
function vehicleStop() {
  if (!vehicle || !AC) return;
  const v = vehicle; vehicle = null;
  const t = AC.currentTime;
  v.osc.frequency.setTargetAtTime(34, t, 0.25);
  v.g.gain.setTargetAtTime(0.0001, t, 0.22);
  v.roadGain.gain.setTargetAtTime(0, t, 0.1);
  setTimeout(() => { try { v.osc.stop(); v.sub.stop(); v.road.stop(); } catch (e) {} }, 900);
}

// --- footsteps (throttled, alternating feet) ---
let lastStepAt = 0, stepFoot = 0;
function footstep(sprinting = false, surface = 'grass') {
  if (!AC || !settings.sound) return;
  const now = performance.now();
  if (now - lastStepAt < (sprinting ? 210 : 300)) return;
  lastStepAt = now;
  stepFoot = 1 - stepFoot;
  const pan = stepFoot ? -0.14 : 0.14;
  const vol = sprinting ? 0.16 : 0.1;
  if (surface === 'road' || surface === 'concrete') {
    noise({ dur: 0.07, freq: 900, vol, pan });
    tone({ freq: 120, slide: 70, dur: 0.07, vol: vol * 0.7, pan });
  } else if (surface === 'water') {
    noise({ dur: 0.22, freq: 700, slideFreq: 300, vol: vol * 1.3, type: 'bandpass', pan });
  } else { // grass / dirt
    noise({ dur: 0.11, freq: 480, vol, pan });
  }
}

export const sfx = {
  // v2-compatible signatures
  shot(weapon = 'rifle', vol = 0.5, pan = 0) {
    if (weapon === 'sniper') {
      noise({ dur: 0.45, freq: 750, slideFreq: 160, vol, pan });
      tone({ freq: 95, slide: 38, dur: 0.42, vol: vol * 0.75, pan });
      noise({ dur: 0.7, freq: 2400, vol: vol * 0.18, type: 'highpass', delay: 0.06, pan });
    } else if (weapon === 'pistol') {
      noise({ dur: 0.15, freq: 2100, slideFreq: 500, vol: vol * 0.85, pan });
    } else if (weapon === 'shotgun') {
      noise({ dur: 0.38, freq: 950, slideFreq: 200, vol, pan });
      tone({ freq: 80, slide: 36, dur: 0.3, vol: vol * 0.8, pan });
    } else {
      noise({ dur: 0.28, freq: 1500, slideFreq: 300, vol, pan });
      tone({ freq: 110, slide: 42, dur: 0.22, vol: vol * 0.9, pan });
    }
  },
  distantShot(vol = 0.12, pan = 0) {
    noise({ dur: 0.3, freq: 420, slideFreq: 140, vol, pan });
  },
  whiz(pan = 0) { // bullet passing close
    noise({ dur: 0.16, freq: 3200, slideFreq: 900, vol: 0.16, type: 'bandpass', q: 6, pan });
  },
  hit(head) { tone({ freq: head ? 1500 : 1050, dur: 0.09, vol: 0.17, type: 'square' }); },
  hurt() {
    noise({ dur: 0.18, freq: 320, vol: 0.45 });
    tone({ freq: 115, slide: 55, dur: 0.22, vol: 0.3 });
  },
  pickup() {
    tone({ freq: 880, dur: 0.11, vol: 0.15 });
    tone({ freq: 1320, dur: 0.16, vol: 0.15, delay: 0.09 });
  },
  reload() {
    tone({ freq: 480, dur: 0.05, vol: 0.11, type: 'square' });
    noise({ dur: 0.06, freq: 1600, vol: 0.1, delay: 0.2 });
    tone({ freq: 740, dur: 0.05, vol: 0.11, type: 'square', delay: 0.24 });
    tone({ freq: 990, dur: 0.07, vol: 0.13, type: 'square', delay: 0.52 });
  },
  emptyClick() { tone({ freq: 1400, dur: 0.04, vol: 0.1, type: 'square' }); },
  weaponSwitch() {
    noise({ dur: 0.08, freq: 1200, vol: 0.12 });
    tone({ freq: 620, dur: 0.06, vol: 0.1, type: 'square', delay: 0.07 });
  },
  scope(on = true) {
    noise({ dur: 0.12, freq: on ? 900 : 600, slideFreq: on ? 1800 : 350, vol: 0.08, type: 'bandpass' });
  },
  jump() { noise({ dur: 0.14, freq: 500, slideFreq: 950, vol: 0.07, type: 'bandpass' }); },
  land(hard = false) {
    noise({ dur: 0.16, freq: 380, vol: hard ? 0.34 : 0.18 });
    tone({ freq: 85, slide: 45, dur: 0.16, vol: hard ? 0.3 : 0.15 });
  },
  footstep,
  heal() { // medkit / bandage
    noise({ dur: 0.5, freq: 1400, vol: 0.06, type: 'bandpass' });
    tone({ freq: 660, dur: 0.14, vol: 0.1, delay: 0.45 });
    tone({ freq: 990, dur: 0.2, vol: 0.1, delay: 0.58 });
  },
  boostDrink() { // energy drink glug
    [0, 0.16, 0.32].forEach((d, i) =>
      tone({ freq: 300 + i * 90, slide: 520 + i * 90, dur: 0.13, vol: 0.13, delay: d }));
    noise({ dur: 0.12, freq: 2600, vol: 0.08, type: 'highpass', delay: 0.5 }); // fizz
  },
  // grenade
  grenadePin() {
    tone({ freq: 2400, dur: 0.05, vol: 0.12, type: 'square' });
    noise({ dur: 0.07, freq: 3000, vol: 0.1, type: 'highpass', delay: 0.05 });
  },
  grenadeThrow() {
    noise({ dur: 0.45, freq: 500, slideFreq: 1600, vol: 0.11, type: 'bandpass', q: 2.5 });
  },
  grenadeExplode(vol = 0.9, pan = 0) {
    noise({ dur: 1.1, freq: 900, slideFreq: 60, vol, pan });
    tone({ freq: 72, slide: 26, dur: 1.0, vol: vol * 0.95, pan });
    noise({ dur: 0.5, freq: 3500, vol: vol * 0.3, type: 'highpass', pan });
    for (let i = 0; i < 5; i++) { // falling debris ticks
      noise({ dur: 0.05, freq: 1800 + Math.random() * 1600, vol: vol * 0.12,
              type: 'bandpass', delay: 0.35 + Math.random() * 0.7, pan });
    }
  },
  explosion(vol, pan) { sfx.grenadeExplode(vol, pan); },
  // vehicle
  vehicleStart, vehicleSet, vehicleStop,
  vehicleHorn() {
    tone({ freq: 370, dur: 0.5, vol: 0.2, type: 'square' });
    tone({ freq: 466, dur: 0.5, vol: 0.18, type: 'square' });
  },
  vehicleCrash(vol = 0.7) {
    noise({ dur: 0.55, freq: 700, slideFreq: 120, vol });
    noise({ dur: 0.3, freq: 4200, vol: vol * 0.35, type: 'highpass' });
    tone({ freq: 65, slide: 30, dur: 0.5, vol: vol * 0.8 });
  },
  // airdrop
  airdropPlane() { // plane flies over, left -> right
    if (!AC || !settings.sound) return;
    const t0 = AC.currentTime;
    const src = AC.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(240, t0);
    bp.frequency.linearRampToValueAtTime(520, t0 + 2.2);
    bp.frequency.linearRampToValueAtTime(180, t0 + 4.6);
    const g = AC.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.3, t0 + 2.0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 4.8);
    let out = g;
    if (AC.createStereoPanner) {
      const p = AC.createStereoPanner();
      p.pan.setValueAtTime(-0.85, t0);
      p.pan.linearRampToValueAtTime(0.85, t0 + 4.6);
      g.connect(p); out = p;
    }
    src.connect(bp).connect(g);
    out.connect(sfxGain);
    src.start(t0); src.stop(t0 + 5);
    tone({ freq: 98, slide: 65, dur: 4.4, vol: 0.1, type: 'sawtooth' });
  },
  airdropBeep() { // crate beacon — call every ~1s while it falls / waits
    tone({ freq: 1560, dur: 0.12, vol: 0.12, type: 'square' });
    tone({ freq: 1560, dur: 0.12, vol: 0.09, type: 'square', delay: 0.2 });
  },
  airdropLand() {
    noise({ dur: 0.4, freq: 420, slideFreq: 90, vol: 0.55 });
    tone({ freq: 58, slide: 30, dur: 0.45, vol: 0.5 });
    noise({ dur: 0.6, freq: 900, vol: 0.14, type: 'bandpass', delay: 0.1 }); // parachute cloth
  },
  // game events / UI
  zoneWarn() {
    tone({ freq: 740, dur: 0.18, vol: 0.16, type: 'square' });
    tone({ freq: 740, dur: 0.18, vol: 0.16, type: 'square', delay: 0.28 });
  },
  kill() {
    tone({ freq: 784, dur: 0.1, vol: 0.16, type: 'triangle' });
    tone({ freq: 1175, dur: 0.2, vol: 0.16, type: 'triangle', delay: 0.09 });
  },
  death() {
    tone({ freq: 320, slide: 60, dur: 0.9, vol: 0.26, type: 'triangle' });
    noise({ dur: 0.5, freq: 300, vol: 0.2 });
  },
  winner() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) =>
      tone({ freq: f, dur: 0.34, vol: 0.18, type: 'triangle', delay: i * 0.17 }));
  },
  countdown(final = false) {
    tone({ freq: final ? 1320 : 880, dur: final ? 0.45 : 0.16, vol: 0.16, type: 'square' });
  },
  uiClick() { tone({ freq: 950, dur: 0.05, vol: 0.09, type: 'triangle' }); },
  play() {
    tone({ freq: 523, dur: 0.12, vol: 0.16, type: 'triangle' });
    tone({ freq: 784, dur: 0.2, vol: 0.16, type: 'triangle', delay: 0.1 });
  },
};

// ------------------------------------------------------------
// Lobby music — synthesized loop (Am–F–C–G pad + bass + pluck)
// ------------------------------------------------------------
const MUSIC = {
  timer: null, bar: 0, nextBarAt: 0, barDur: 2.6,
  chords: [
    { root: 110.0,  tones: [220.0, 261.63, 329.63] },  // Am
    { root: 87.31,  tones: [174.61, 220.0, 261.63] },  // F
    { root: 130.81, tones: [261.63, 329.63, 392.0] },  // C
    { root: 98.0,   tones: [196.0, 246.94, 293.66] },  // G
  ],
  melody: [440, 0, 523.25, 0, 659.25, 587.33, 523.25, 0,
           440, 0, 392, 0, 440, 0, 0, 0],
};
export function startLobbyMusic() {
  initAudio();
  if (!AC || MUSIC.timer || !settings.music || !settings.sound) return;
  applyAudioSettings();
  MUSIC.bar = 0;
  MUSIC.nextBarAt = AC.currentTime + 0.08;
  const schedule = () => {
    while (MUSIC.nextBarAt < AC.currentTime + 1.2) {
      scheduleBar(MUSIC.nextBarAt, MUSIC.bar);
      MUSIC.nextBarAt += MUSIC.barDur;
      MUSIC.bar++;
    }
  };
  schedule();
  MUSIC.timer = setInterval(schedule, 350);
}
export function stopLobbyMusic() {
  if (MUSIC.timer) { clearInterval(MUSIC.timer); MUSIC.timer = null; }
}
function musicTone(freq, t0, dur, vol, type) {
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.06);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(musicGain);
  o.start(t0); o.stop(t0 + dur + 0.05);
}
function scheduleBar(t0, bar) {
  const chord = MUSIC.chords[bar % 4];
  // warm pad
  for (const f of chord.tones) {
    const o = AC.createOscillator(), g = AC.createGain(), lp = AC.createBiquadFilter();
    o.type = 'triangle'; o.frequency.value = f; o.detune.value = (Math.random() * 8 - 4);
    lp.type = 'lowpass'; lp.frequency.value = 1100;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.055, t0 + 0.5);
    g.gain.setValueAtTime(0.055, t0 + MUSIC.barDur - 0.5);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + MUSIC.barDur + 0.15);
    o.connect(lp).connect(g).connect(musicGain);
    o.start(t0); o.stop(t0 + MUSIC.barDur + 0.2);
  }
  // bass pulse on beats 1 and 3 (+ octave hop)
  musicTone(chord.root, t0, 0.9, 0.16, 'sine');
  musicTone(chord.root, t0 + MUSIC.barDur / 2, 0.7, 0.13, 'sine');
  musicTone(chord.root * 2, t0 + MUSIC.barDur * 0.75, 0.4, 0.07, 'triangle');
  // pluck melody, 8 steps per bar, pattern rotates each loop
  for (let i = 0; i < 8; i++) {
    const note = MUSIC.melody[((bar % 2) * 8 + i) % MUSIC.melody.length];
    if (note) musicTone(note, t0 + i * (MUSIC.barDur / 8), 0.5, 0.075, 'triangle');
  }
}

// ------------------------------------------------------------
export const YGFUI = {
  initUI, showLobby, showHUD, setStatus, setPlayLoading, setLobbyStats,
  updateHUD, setWeapons, showHitmarker, showBanner,
  openSettingsPanel, closeSettings, startLayoutEdit, endLayoutEdit,
  getSettings, getSensitivity, getJoystick, getPreviewMount,
  initAudio, sfx, startLobbyMusic, stopLobbyMusic,
};
export default YGFUI;
if (typeof window !== 'undefined') window.YGFUI = YGFUI;
