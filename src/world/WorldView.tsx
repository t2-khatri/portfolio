import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Bot, Clapperboard, Flower2, Gamepad2, House, Package, Store, type LucideIcon } from "lucide-react";
import { file, hero } from "../content";
import { World, onMap } from "./engine";
import { panels } from "./Panel";
import { Sound, defaults, trackForNow, tracks, type Choice, type Settings } from "./sound";
import { stops, type StopId } from "./stops";
import "./world.css";

// Remember the choice, if the browser lets us.
const saved = (): Settings => {
  try {
    const s = { ...defaults, ...JSON.parse(localStorage.getItem("valley-music") ?? "{}") };
    return s.track === "auto" || tracks.some((t) => t.id === s.track) ? s : defaults;
  } catch { return defaults; }
};

const icons: Record<StopId, LucideIcon> = { robot: Bot, chest: Package, willow: Flower2, cinema: Clapperboard, arcade: Gamepad2, market: Store, home: House };

const alt = /Mac/.test(navigator.platform) ? "Option (Alt)" : "Alt";
const touch = window.matchMedia("(pointer: coarse)").matches;

export default function WorldView({ onFail }: { onFail: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const world = useRef<World | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [near, setNear] = useState<StopId | null>(null);
  const [open, setOpen] = useState<StopId | null>(null);
  const [places, setPlaces] = useState(false);
  const [shots, setShots] = useState<Partial<Record<StopId, string>>>({});
  const [map, setMap] = useState({ url: "", x: 0, z: 0 });
  const [seen, setSeen] = useState<StopId[]>([]);
  const [hint, setHint] = useState<"drive" | "look" | "">("drive");
  const [turned, setTurned] = useState(false);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const [note, setNote] = useState("");
  const [audio, setAudio] = useState(saved);
  const [mixer, setMixer] = useState(false);
  const sound = useRef<Sound | null>(null);

  useEffect(() => {
    let alive = true;
    let w: World | null = null;
    // Wait for the typefaces, because the signs in the valley are drawn with them.
    const fonts = Promise.all(["700 20px 'Libre Caslon Text'", "20px 'Libre Caslon Text'", "500 20px Karla", "700 20px Karla", "800 20px Karla"].map((f) => document.fonts.load(f)));
    Promise.race([fonts, new Promise((r) => setTimeout(r, 2500))]).then(() => {
      if (!alive) return;
      try {
        w = new World(canvas.current!, {
          near: setNear,
          goal: (n) => setNote(n === 1 ? "Goal!" : `Goal! That makes ${n}.`),
          moved: () => setHint((h) => (h === "drive" ? "look" : h)),
          looked: (on) => { setTurned(on); if (on) setHint(""); },
        });
      } catch (e) {
        console.error(e);
        onFail();
        return;
      }
      world.current = w;
      if (import.meta.env.DEV) (window as unknown as { world: World }).world = w;
      if (!(import.meta.env.DEV && location.search.includes("still"))) w.start();
      setReady(true);
    });
    return () => { alive = false; w?.dispose(); world.current = null; sound.current?.dispose(); sound.current = null; };
  }, [onFail]);

  // Browsers only allow sound after a click, so it starts with the drive.
  const begin = useCallback(() => {
    setPlaying(true); world.current?.play(); canvas.current?.focus();
    try { sound.current ??= new Sound(saved()); if (world.current) world.current.sound = sound.current; } catch (e) { console.warn("No sound here", e); }
  }, []);
  const toggleSound = useCallback(() => setAudio((a) => ({ ...a, on: !a.on })), []);
  const tune = (part: Partial<Settings>) => setAudio((a) => ({ ...a, on: true, ...part }));
  useEffect(() => {
    sound.current?.change(audio);
    try { localStorage.setItem("valley-music", JSON.stringify(audio)); } catch { /* private window */ }
  }, [audio]);
  const show = useCallback((id: StopId) => {
    setOpen(id); setPlaces(false); setMixer(false);
    setShots((s) => (s[id] || !world.current ? s : { ...s, [id]: world.current.portrait(id) }));
    setSeen((s) => (s.includes(id) ? s : [...s, id]));
  }, []);
  const close = useCallback(() => {
    setOpen(null); setPlaces(false); setMixer(false); canvas.current?.focus();
  }, []);

  const travel = (id: StopId) => { world.current?.go(id); close(); };
  const toggleMap = useCallback(() => {
    const w = world.current;
    if (!w) return;
    setOpen(null); setMixer(false);
    setMap((m) => ({ url: m.url || w.photograph(), ...w.where() }));
    setPlaces((p) => !p);
  }, []);

  useEffect(() => { world.current?.hold(!!open || places || mixer, !!open || places); if (open || places || mixer) panel.current?.focus(); }, [open, places, mixer]);
  useEffect(() => { if (seen.length === stops.length && !open) setNote("You have seen the whole valley. Thank you for driving."); }, [seen, open]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(""), 4200); return () => clearTimeout(t); }, [note]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      const el = e.target as HTMLElement;
      if (playing && !e.repeat && !e.ctrlKey && !e.metaKey) {
        if (e.key.toLowerCase() === "m") toggleMap();
        if (e.key.toLowerCase() === "n") toggleSound();
      }
      if ((e.key === "Enter" || e.key === "e") && playing && near && !open && !places && !mixer && !["A", "BUTTON", "INPUT"].includes(el.tagName)) { e.preventDefault(); show(near); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [near, open, places, mixer, playing, close, show, toggleSound, toggleMap]);

  // Hold and drag to drive. Alt, the right button or two fingers turn the camera instead, as in Maya.
  const last = useRef({ x: 0, y: 0 });
  const stopDriving = () => { drag.current = null; world.current?.steer(0, 0); if (knob.current) knob.current.style.display = "none"; };
  const down = (e: PointerEvent) => {
    if (!playing || open || places || mixer) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last.current = { x: e.clientX, y: e.clientY };
    if (fingers.current.size > 1 || e.altKey || e.button !== 0) stopDriving();
    else drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent) => {
    const w = world.current, all = fingers.current, before = all.get(e.pointerId);
    const dx = e.clientX - last.current.x, dy = e.clientY - last.current.y;
    if (e.pointerType !== "touch") {
      last.current = { x: e.clientX, y: e.clientY };
      if (e.altKey && e.buttons & 2) { w?.zoom(Math.exp((dy - dx) * 0.006)); return; } // Alt and right drag zooms
      if (e.altKey || e.buttons & 6) { stopDriving(); w?.look(dx, dy); return; }
    } else if (before && all.size === 2) {
      const other = [...all].find(([id]) => id !== e.pointerId)![1];
      const was = Math.hypot(before.x - other.x, before.y - other.y), is = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      w?.look((e.clientX - before.x) / 2, (e.clientY - before.y) / 2);
      if (is > 20) w?.zoom(was / is);
      all.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (before) all.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    let x = (e.clientX - d.x) / 60, y = (e.clientY - d.y) / 60;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    w?.steer(x, y);
    const k = knob.current!;
    k.style.cssText = `display:block;left:${d.x}px;top:${d.y}px;--x:${x * 38}px;--y:${y * 38}px`;
  };
  const up = (e: PointerEvent) => { fingers.current.delete(e.pointerId); if (drag.current?.id === e.pointerId) stopDriving(); };
  useEffect(() => {
    const c = canvas.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); world.current?.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.0022)); };
    const cursor = (e: KeyboardEvent) => { if (e.key === "Alt") c.style.cursor = e.type === "keydown" ? "move" : ""; };
    c.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", cursor);
    window.addEventListener("keyup", cursor);
    return () => { c.removeEventListener("wheel", wheel); window.removeEventListener("keydown", cursor); window.removeEventListener("keyup", cursor); };
  }, []);
  useEffect(() => { if (hint !== "look") return; const t = setTimeout(() => setHint(""), 14000); return () => clearTimeout(t); }, [hint]);

  const at = stops.find((s) => s.id === near);
  const Body = open && panels[open];

  return (
    <main className="w-root">
      <canvas
        ref={canvas} tabIndex={-1} aria-label="A small 3D valley you can drive a robot around. Everything in it is also on the page version."
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}
      />
      <div ref={knob} className="w-stick" aria-hidden="true"><i /></div>
      {!ready && <p className="w-load" role="status">Building the valley</p>}

      {ready && !playing && (
        <section className="w-intro">
          <h1>{hero.titleStart} {hero.titleItalic} {hero.titleEnd}</h1>
          <p>I am Jeewan, a digital media student in Bristol. This is my robot. Take it for a drive and see what I have made.</p>
          <div>
            <button className="w-btn" onClick={begin} autoFocus>Start driving</button>
            <a className="w-btn plain" href="#top">Read it as a page</a>
          </div>
        </section>
      )}

      {playing && (
        <>
          <nav className="w-bar" aria-label="Valley">
            <button className="w-chip" aria-expanded={places} onClick={toggleMap}>Map <span>{seen.length} of {stops.length}</span></button>
            <div>
              <button className="w-chip" aria-expanded={mixer} onClick={() => { setOpen(null); setPlaces(false); setMixer((m) => !m); }}>Sound{!audio.on && <span>off</span>}</button>
              <a className="w-chip" href="#top">Page version</a>
            </div>
          </nav>
          {!open && !places && !mixer && at && (
            <button className="w-prompt" onClick={() => show(at.id)}>
              <strong>{at.name}</strong><span>{touch ? "Tap to look" : "Press Enter to look"}</span>
            </button>
          )}
          {!open && !places && !mixer && !at && hint && (
            <p className="w-hint">{hint === "look" ? (touch ? "Use two fingers to look around and pinch to zoom." : `Hold ${alt} and move the mouse to look all around, like in Maya. Scroll to zoom.`) : touch ? "Hold and drag anywhere to drive." : "Drive with WASD or the arrow keys. Shift goes faster, Space hops, M opens the map."}</p>
          )}
          {turned && !open && !places && !mixer && <button className="w-chip w-reset" onClick={() => { world.current?.resetView(); canvas.current?.focus(); }}>Reset view{!touch && <span>F</span>}</button>}
          {touch && !open && !places && !mixer && <button className="w-hop" onClick={() => world.current?.hop()}>Hop</button>}
        </>
      )}
      <p className="w-note" role="status" data-on={!!note}>{note}</p>

      {Body && (
        <div className="w-shade" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <section ref={panel} className="w-card" tabIndex={-1} role="dialog" aria-label={stops.find((s) => s.id === open)!.name}>
            <nav aria-label="Places">
              {stops.map((s) => {
                const Icon = icons[s.id];
                return <button key={s.id} onClick={() => show(s.id)} aria-label={s.name} title={s.name} aria-current={s.id === open}><Icon size={24} strokeWidth={1.9} /></button>;
              })}
              <button className="w-close" onClick={close}>Close</button>
            </nav>
            <img className="w-shot" src={shots[open!]} alt="" />
            <div className="w-panel" key={open}><Body /></div>
          </section>
        </div>
      )}
      {mixer && (
        <div className="w-shade light" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <section ref={panel} className="w-map w-mixer" tabIndex={-1} role="dialog" aria-label="Sound">
            <header>
              <h2>Sound</h2>
              <p>Pick the music for your drive.</p>
              <button className="w-close" onClick={close}>Close</button>
            </header>
            <fieldset>
              <legend className="sr-only">Music</legend>
              {[{ id: "auto" as Choice, name: "Match the time of day", what: `Now playing ${tracks.find((t) => t.id === trackForNow())!.name}` }, ...tracks].map((t) => (
                <label key={t.id}>
                  <input type="radio" name="track" checked={audio.track === t.id} onChange={() => tune({ track: t.id })} />
                  <span>{t.name}<small>{t.what}</small></span>
                </label>
              ))}
            </fieldset>
            <label className="w-level"><span>Music volume</span><output>{audio.music}</output>
              <input type="range" min={0} max={100} step={5} value={audio.music} onChange={(e) => tune({ music: +e.target.value })} />
            </label>
            <label className="w-level"><span>Robot and nature volume</span><output>{audio.effects}</output>
              <input type="range" min={0} max={100} step={5} value={audio.effects} onChange={(e) => tune({ effects: +e.target.value })} onPointerUp={() => sound.current?.arrive()} onKeyUp={() => sound.current?.arrive()} />
            </label>
            <button className="w-btn plain" onClick={toggleSound}>{audio.on ? "Turn all sound off" : "Turn sound on"}{!touch && <small>N</small>}</button>
          </section>
        </div>
      )}
      {places && (
        <div className="w-shade" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <section ref={panel} className="w-map" tabIndex={-1} role="dialog" aria-label="Map of the valley">
            <header>
              <h2>Map of the valley</h2>
              <p>Pick a place and the robot goes straight there.</p>
              <button className="w-close" onClick={close}>Close</button>
            </header>
            <div className="w-land">
              <img src={map.url} alt="The valley seen from above" />
              {stops.map((s, i) => (
                <button key={s.id} className="w-pin" style={onMap(s.x, s.z)} data-seen={seen.includes(s.id)} onClick={() => travel(s.id)} aria-label={`${s.name}, ${s.what}`}>
                  <i>{i + 1}</i><span>{s.name}</span>
                </button>
              ))}
              <span className="w-here" style={onMap(map.x, map.z)} role="img" aria-label="The robot is here">
                <img src={file("favicon.svg")} alt="" />
              </span>
            </div>
            <ol>
              {stops.map((s, i) => (
                <li key={s.id}>
                  <button onClick={() => travel(s.id)} data-seen={seen.includes(s.id)}><i>{i + 1}</i><span>{s.name}<small>{s.what}</small></span></button>
                </li>
              ))}
            </ol>
            <p className="w-key"><i /> Not seen yet <i data-seen="true" /> Seen</p>
          </section>
        </div>
      )}
    </main>
  );
}
