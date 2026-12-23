import * as THREE from "three";
import * as CANNON from "cannon-es";
import { C, Shapes, buildRobot, canvasTexture, picture, rng } from "./kit";
import { stops, type StopId } from "./stops";
import type { Sound } from "./sound";
import { games, projects, threeD } from "../content";

type Events = { near: (id: StopId | null) => void; goal: (n: number) => void; moved: () => void; looked: (turned: boolean) => void };
type Prop = { mesh: THREE.Object3D; body: CANNON.Body; home: CANNON.Vec3 };

const EDGE = 49; // how far you can drive from the middle
const SOUTH = 31;
const POND = { x: -14, z: -37, r: 5.2 };
const START = { x: 0, z: 12 };
const SUN = { x: -34, y: 25, z: 15 }; // low in the west, for long shadows
// The part of the valley the map shows, in metres.
const MAP = { left: -54, right: 54, top: -57, bottom: 35 };
export const onMap = (x: number, z: number) => ({ left: `${((x - MAP.left) / (MAP.right - MAP.left)) * 100}%`, top: `${((z - MAP.top) / (MAP.bottom - MAP.top)) * 100}%` });
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class World {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.5, 420);
  private sun = new THREE.DirectionalLight("#ff9c52", 4.1);
  private solid = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
  private shapes = new Shapes();
  private lit = new Shapes(); // windows and lanterns, which shine by themselves
  private physics = new CANNON.World({ gravity: new CANNON.Vec3(0, -22, 0) });
  private slick = new CANNON.Material("robot");
  private robot = buildRobot();
  private body!: CANNON.Body;
  private props: Prop[] = [];
  private ticks: ((t: number, dt: number) => void)[] = [];
  private wind = { value: 0 };
  sound: Sound | null = null;
  private notOnMap: THREE.Object3D[] = [];
  private keys = new Set<string>();
  private stick = { x: 0, y: 0 };
  private heading = 0;
  private speed = 0;
  private camHeight = 8.5;
  // Maya style camera: where it is, and where it is heading
  private view = { yaw: 0, tilt: 0, zoom: 1 };
  private aim = { yaw: 0, tilt: 0, zoom: 1 };
  private big: { x: number; z: number; w: number; d: number; h: number }[] = [];
  private pull = 1;
  private groundAt: (x: number, z: number) => number = () => 0;
  private playing = false;
  private blocked = false;
  private intro = 1;
  private near: StopId | null = null;
  private raf = 0;
  private last = 0;
  private time = 0;
  private slow = 0;
  private hasMoved = false;
  private ball!: Prop;
  private goals = 0;
  private dust!: { mesh: THREE.InstancedMesh; bits: { p: THREE.Vector3; v: THREE.Vector3; life: number; size: number }[]; next: number };
  private pathMask!: (x: number, z: number) => boolean;
  private tall: { x: number; z: number; w: number }[] = [];
  private videos: HTMLVideoElement[] = [];
  private resizer: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement, private events: Events) {
    const small = Math.min(window.innerWidth, window.innerHeight) < 600;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.5 : 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.physics.allowSleep = true;
    this.physics.defaultContactMaterial.friction = 0.4;
    this.physics.defaultContactMaterial.restitution = 0.25;
    this.physics.addContactMaterial(new CANNON.ContactMaterial(this.slick, this.physics.defaultMaterial, { friction: 0, restitution: 0.05 }));

    this.light();
    this.land();
    this.flags();
    this.studio();
    this.chest();
    this.willow();
    this.cinema();
    this.arcade();
    this.market();
    this.home();
    this.pitch();
    this.signs();
    this.trees(small);
    this.grass(small ? 7000 : 15000);
    this.lanterns();
    this.scene.add(this.shapes.mesh(this.solid));
    this.scene.add(new THREE.Mesh(this.lit.geometry(), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })));
    this.addRobot();
    const ground = this.physics.bodies.find((b) => b.shapes[0] instanceof CANNON.Plane);
    const listen = (body: CANNON.Body, own: "ball" | "wood" | null) =>
      body.addEventListener("collide", (e: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
        const force = Math.abs(e.contact.getImpactVelocityAlongNormal());
        if (own) { if (e.body !== this.body) this.sound?.hit(own, force * 0.7); }
        else this.sound?.hit(e.body === ground ? "ground" : e.body === this.ball.body ? "ball" : e.body.mass ? "wood" : "wall", force);
      });
    listen(this.body, null);
    for (const p of this.props) listen(p.body, p === this.ball ? "ball" : "wood");
    // The no friction rule for the robot only works on bodies that name their material.
    for (const b of this.physics.bodies) b.material ??= this.physics.defaultMaterial;

    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(canvas.parentElement!);
    this.resize();
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", this.onKey);
    window.addEventListener("blur", this.onBlur);
  }

  // ---------- things the page calls ----------
  start() {
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }
  play() { this.playing = true; }
  hold(on: boolean, quiet = on) { this.blocked = on; this.sound?.hush(quiet); if (on) { this.keys.clear(); this.stick.x = this.stick.y = 0; } }
  look(dx: number, dy: number) {
    if (!this.playing || this.blocked) return;
    this.aim.yaw -= dx * 0.0075;
    this.aim.tilt = clamp(this.aim.tilt + dy * 0.005, -0.6, 1.1);
    this.events.looked(true);
  }
  zoom(by: number) {
    if (!this.playing || this.blocked) return;
    this.aim.zoom = clamp(this.aim.zoom * by, 0.42, 1.9);
    this.events.looked(true);
  }
  resetView() {
    this.view.yaw = Math.atan2(Math.sin(this.view.yaw), Math.cos(this.view.yaw)); // unwind the short way
    this.aim = { yaw: 0, tilt: 0, zoom: 1 };
    this.events.looked(false);
  }
  steer(x: number, y: number) { this.stick.x = x; this.stick.y = y; }
  hop() { if (this.playing && !this.blocked && this.body.position.y < 1.15) { this.body.velocity.y = 9; this.sound?.hop(); } }
  go(id: StopId) {
    const s = stops.find((p) => p.id === id)!;
    this.playing = true;
    this.resetView();
    this.body.position.set(s.x - 3.4, 4, s.z + 1.5);
    this.body.velocity.set(0, 0, 0);
    this.heading = Math.PI;
    this.sound?.travel();
    this.puff(s.x - 3.4, s.z + 1.5, 14);
  }
  where() { return { x: this.body.position.x, z: this.body.position.z }; }
  // Photographs the valley from straight above, so the map always matches the world.
  photograph() {
    const w = 1296, h = Math.round((w * (MAP.bottom - MAP.top)) / (MAP.right - MAP.left));
    const above = new THREE.OrthographicCamera(MAP.left, MAP.right, -MAP.top, -MAP.bottom, 1, 200);
    above.position.set(0, 120, 0);
    above.rotation.x = -Math.PI / 2;
    const hide = [this.robot.root, this.dust.mesh, ...this.notOnMap], fog = this.scene.fog;
    hide.forEach((o) => (o.visible = false));
    this.scene.fog = null;
    const url = this.shoot(above, w, h, 0, -10, 72);
    hide.forEach((o) => (o.visible = true));
    this.scene.fog = fog;
    return url;
  }
  // A picture of the robot posing at one of the places, for the panel.
  portrait(id: StopId) {
    const s = stops.find((p) => p.id === id)!, { root, arms } = this.robot;
    const pos = root.position.clone(), turn = root.rotation.y, arm = arms[1].rotation.z;
    root.position.set(s.x - 2.6, 0, s.z + 1);
    root.rotation.y = -0.15;
    arms[1].rotation.z = 2.4;
    const cam = new THREE.PerspectiveCamera(50, 0.84, 0.5, 420);
    cam.position.set(s.x - 5.2, 4.6, s.z + 12);
    cam.lookAt(s.x - 0.6, 3.1, s.z - 3);
    const url = this.shoot(cam, 840, 1000, s.x, s.z - 6, 30);
    root.position.copy(pos);
    root.rotation.y = turn;
    arms[1].rotation.z = arm;
    this.draw();
    return url;
  }
  private shoot(cam: THREE.Camera, w: number, h: number, x: number, z: number, reach: number) {
    const shade = this.sun.shadow.camera, sun = this.sun.position.clone(), aim = this.sun.target.position.clone(), ratio = this.renderer.getPixelRatio(), k = reach / 30;
    const widen = (n: number, far: number) => { Object.assign(shade, { left: -n, right: n, top: n, bottom: -n, far }); shade.updateProjectionMatrix(); };
    widen(reach, 110 * k);
    this.sun.target.position.set(x, 0, z);
    this.sun.position.set(x + SUN.x * k, SUN.y * k, z + SUN.z * k);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.renderer.render(this.scene, cam);
    const url = this.canvas.toDataURL("image/jpeg", 0.88);
    widen(30, 110);
    this.sun.position.copy(sun);
    this.sun.target.position.copy(aim);
    this.renderer.setPixelRatio(ratio);
    this.resize();
    this.draw();
    return url;
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizer.disconnect();
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKey);
    window.removeEventListener("blur", this.onBlur);
    for (const v of this.videos) v.pause();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      for (const mat of m.material ? [m.material].flat() : []) {
        (mat as THREE.MeshBasicMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.renderer.dispose();
  }

  // ---------- input ----------
  private onBlur = () => this.keys.clear();
  private onKey = (e: KeyboardEvent) => {
    if (e.type === "keyup") { this.keys.delete(e.code); return; }
    if (!this.playing || this.blocked || e.ctrlKey || e.metaKey) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.code === "KeyF" && !e.repeat) this.resetView(); // F frames the robot, as in Maya
    if (e.key === "Alt" || e.code.startsWith("Arrow") || (e.code === "Space" && tag !== "BUTTON" && tag !== "A")) e.preventDefault();
    if (e.code === "Space" && !e.repeat && tag !== "BUTTON" && tag !== "A") this.hop();
    this.keys.add(e.code);
  };

  // ---------- small building helpers ----------
  private wall(x: number, z: number, w: number, d: number, h = 6, ry = 0) {
    const b = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)), position: new CANNON.Vec3(x, h / 2, z) });
    b.quaternion.setFromEuler(0, ry, 0);
    this.physics.addBody(b);
    if (w >= 3 && h < 20) this.big.push({ x, z, w: w / 2 + 0.5, d: d / 2 + 0.5, h: h + 0.6 });
  }
  // How far along the line from the robot to the camera we can go before meeting something big (0 to 1).
  private clearTo(a: THREE.Vector3, b: THREE.Vector3) {
    let best = 1;
    for (const o of this.big) {
      let t0 = 0, t1 = 1;
      for (const [from, to, lo, hi] of [[a.x, b.x, o.x - o.w, o.x + o.w], [a.y, b.y, -1, o.h], [a.z, b.z, o.z - o.d, o.z + o.d]]) {
        const d = to - from;
        if (Math.abs(d) < 1e-6) { if (from < lo || from > hi) t0 = 2; continue; }
        const p = (lo - from) / d, q = (hi - from) / d;
        t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
      }
      if (t0 <= t1 && t0 > 0) best = Math.min(best, t0);
    }
    return best;
  }
  private prop(mesh: THREE.Object3D, shape: CANNON.Shape, mass: number, x: number, y: number, z: number, ry = 0) {
    const body = new CANNON.Body({ mass, shape, position: new CANNON.Vec3(x, y, z), allowSleep: true, sleepSpeedLimit: 0.25, sleepTimeLimit: 0.6, angularDamping: 0.25, linearDamping: 0.12 });
    body.quaternion.setFromEuler(0, ry, 0);
    this.physics.addBody(body);
    mesh.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
    this.scene.add(mesh);
    const p = { mesh, body, home: new CANNON.Vec3(x, y, z) };
    this.props.push(p);
    body.sleep();
    return p;
  }
  private crate(x: number, y: number, z: number, s: number, colour: string, ry = 0) {
    const k = new Shapes().box(colour, 0, 0, 0, s, s, s);
    for (const e of [-1, 1]) k.box(C.woodDark, 0, e * s * 0.44, 0, s * 1.04, s * 0.12, s * 1.04);
    this.prop(k.mesh(this.solid), new CANNON.Box(new CANNON.Vec3(s / 2, s / 2, s / 2)), s * 1.2, x, y, z, ry);
  }
  private pot(x: number, z: number) {
    const k = new Shapes().tube(C.clay, 0, -0.18, 0, 0.42, 0.28, 0.6, 10).tube(C.clay, 0, 0.14, 0, 0.48, 0.48, 0.12, 10);
    [[0, 0.42, 0], [0.26, 0.36, 0.1], [-0.24, 0.36, 0.14], [0.02, 0.36, -0.26], [0.06, 0.34, 0.3]].forEach(([a, b, c], i) => k.blob(i % 2 ? C.yellow : C.marigold, a, b, c, 0.2));
    this.prop(k.mesh(this.solid), new CANNON.Cylinder(0.44, 0.34, 1, 10), 0.7, x, 0.5, z);
  }
  private frameUp(x: number, y: number, z: number, w: number, h: number, ry: number, colour = C.woodDark) {
    const s = this.shapes.at(x, 0, z, ry);
    s.box(colour, 0, y, -0.14, w + 0.5, h + 0.5, 0.2);
    for (const e of [-1, 1]) {
      s.box(C.wood, e * w * 0.36, (y + h / 2) / 2, -0.4, 0.26, y + h / 2 + 0.4, 0.26);
      s.box(C.wood, e * w * 0.36, y * 0.42, -1.1, 0.2, y * 1.05, 0.2, { rx: 0.45 });
    }
    this.wall(x, z, w * Math.cos(ry) + 0.4, 0.8 + Math.abs(Math.sin(ry)) * w, y + h / 2);
  }
  private hang(tex: THREE.Texture, x: number, y: number, z: number, w: number, h: number, ry = 0) {
    const p = picture(tex, w, h);
    p.position.set(x, y, z);
    p.rotation.y = ry;
    this.scene.add(p);
    return p;
  }
  private photo(name: string) {
    const t = new THREE.TextureLoader().load(name);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  // Makes the tips of grass, leaves and strands move, without any work for the processor.
  private swaying(material: THREE.MeshStandardMaterial, amount: number, hanging = false) {
    material.onBeforeCompile = (s) => {
      s.uniforms.uWind = this.wind;
      s.vertexShader = "uniform float uWind;\n" + s.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float ph = instanceMatrix[3][0] * .35 + instanceMatrix[3][2] * .22;
        float bend = ${hanging ? "-position.y" : "position.y"};
        transformed.x += (sin(uWind * 1.6 + ph) + .4 * sin(uWind * 3.7 + ph * 2.)) * ${amount.toFixed(2)} * bend;
        transformed.z += cos(uWind * 1.2 + ph) * ${(amount * 0.5).toFixed(2)} * bend;`
      );
      // Light both sides of a leaf the same, or half of them turn black.
      s.fragmentShader = s.fragmentShader.replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = normalize(vNormal);");
    };
    return material;
  }

  // ---------- sky, light and land ----------
  private light() {
    const horizon = new THREE.Color("#ff9a5e");
    this.scene.fog = new THREE.Fog("#c9587f", 60, 620);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(380, 32, 20),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: { low: { value: horizon }, mid: { value: new THREE.Color("#c2487f") }, top: { value: new THREE.Color("#2b1c66") } },
        vertexShader: "varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
        fragmentShader: "uniform vec3 low, mid, top; varying vec3 p; void main(){ float h = p.y; vec3 c = mix(low, mid, smoothstep(-.02, .22, h)); c = mix(c, top, smoothstep(.14, .52, h)); gl_FragColor = vec4(c, 1.);\n#include <colorspace_fragment>\n}",
      })
    );
    sky.onBeforeRender = () => sky.position.copy(this.camera.position);
    sky.frustumCulled = false;
    this.scene.add(sky);
    this.scene.add(new THREE.HemisphereLight("#8a6cff", "#d0466a", 1.75));
    // First stars, high up where the sky is already dark
    const r = rng(3), dots: number[] = [];
    for (let i = 0; i < 420; i++) { const a = r() * 6.283, h = 0.26 + r() * 0.7, q = Math.sqrt(1 - h * h); dots.push(Math.cos(a) * q * 360, h * 360, Math.sin(a) * q * 360); }
    const stars = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(dots, 3)), new THREE.PointsMaterial({ color: "#ffe9d6", size: 2, sizeAttenuation: false, transparent: true, opacity: 0.85, fog: false }));
    stars.onBeforeRender = () => stars.position.copy(this.camera.position);
    stars.frustumCulled = false;
    this.scene.add(stars);
    this.notOnMap.push(stars);
    const s = this.sun;
    s.castShadow = true;
    s.shadow.mapSize.set(2048, 2048);
    Object.assign(s.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 110 });
    s.shadow.bias = -0.0006;
    s.shadow.normalBias = 0.05;
    this.scene.add(s, s.target);
  }

  private land() {
    const size = 130, px = 2048, k = px / size;
    const r = rng(7);
    const curves = stops.map((s) => {
      const mid = new THREE.Vector2(s.x * 0.5 + (s.z - START.z) * 0.12, (START.z + s.z) / 2 + s.x * 0.06);
      return new THREE.QuadraticBezierCurve(new THREE.Vector2(START.x, START.z - 3), mid, new THREE.Vector2(s.x, s.z)).getPoints(40);
    });
    const trail = (c: CanvasRenderingContext2D, scale: number, width: number) => {
      c.lineWidth = width * scale; c.lineCap = c.lineJoin = "round";
      for (const pts of curves) {
        c.beginPath();
        pts.forEach((p) => c.lineTo((p.x + size / 2) * scale, (p.y + size / 2) * scale));
        c.stroke();
      }
      for (const s of stops) { c.beginPath(); c.ellipse((s.x + size / 2) * scale, (s.z + size / 2) * scale, 5 * scale, 3.4 * scale, 0, 0, 7); c.fill(); }
      c.beginPath(); c.arc((START.x + size / 2) * scale, (START.z + size / 2) * scale, 4.6 * scale, 0, 7); c.fill();
    };
    const { texture } = canvasTexture(px, px, (c) => {
      c.fillStyle = C.grass; c.fillRect(0, 0, px, px);
      for (let i = 0; i < 900; i++) {
        c.globalAlpha = 0.16; c.fillStyle = r() > 0.5 ? C.grassLight : C.grassDark;
        c.beginPath(); c.ellipse(r() * px, r() * px, 20 + r() * 90, 14 + r() * 50, r() * 3, 0, 7); c.fill();
      }
      c.globalAlpha = 0.35; c.strokeStyle = c.fillStyle = "#b0583f"; trail(c, k, 4.1);
      c.globalAlpha = 1; c.strokeStyle = c.fillStyle = C.path; trail(c, k, 3.3);
      for (let i = 0; i < 2600; i++) { c.globalAlpha = 0.14; c.fillStyle = r() > 0.5 ? "#ffc79a" : "#a03f45"; c.fillRect(r() * px, r() * px, 2 + r() * 5, 2 + r() * 4); }
      c.globalAlpha = 1;
      // Football pitch
      const X = (v: number) => (v + size / 2) * k;
      c.fillStyle = "#2f8068"; c.fillRect(X(26), X(9), 14 * k, 14 * k);
      c.fillStyle = "#38917a"; for (let i = 0; i < 4; i++) c.fillRect(X(26 + i * 3.5), X(9), 1.75 * k, 14 * k);
      c.strokeStyle = "#fff"; c.lineWidth = 3; c.strokeRect(X(26.4), X(9.4), 13.2 * k, 13.2 * k);
      c.strokeRect(X(30), X(9.4), 6 * k, 3.4 * k);
      c.beginPath(); c.arc(X(33), X(18), 2 * k, 0, 7); c.stroke();
    });
    const mask = document.createElement("canvas"); mask.width = mask.height = 260;
    const mc = mask.getContext("2d", { willReadFrequently: true })!;
    mc.strokeStyle = mc.fillStyle = "#fff"; trail(mc, 2, 3.6); mc.fillRect(181, 147, 30, 30);
    const data = mc.getImageData(0, 0, 260, 260).data;
    this.pathMask = (x, z) => data[(Math.floor((z + 65) * 2) * 260 + Math.floor((x + 65) * 2)) * 4 + 3] > 40;

    const near = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: texture, roughness: 1 }));
    near.receiveShadow = true;
    const far = new THREE.Mesh(new THREE.CircleGeometry(330, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: C.grass, roughness: 1 }));
    far.position.y = -0.08;
    this.scene.add(near, far);

    this.physics.addBody(new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), quaternion: new CANNON.Quaternion().setFromEuler(-Math.PI / 2, 0, 0) }));
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      this.wall(Math.sin(a) * (EDGE + 1), Math.cos(a) * (EDGE + 1), 11, 2, 40, a);
    }
    this.wall(0, SOUTH + 1, 110, 2, 40);

    // Rice terraces that climb away from the valley floor
    const rings = 110, segs = 150, step = 1.5;
    const height = (a: number, d: number) => {
      const south = smooth(10, 45, Math.cos(a) * d); // hills start further back here, behind the camera
      const wave = 1 + 0.35 * Math.sin(a * 3.1 + 1) + 0.2 * Math.sin(a * 7.3);
      const rise = Math.max(0, d - 52 - south * 14 - 2.5 * Math.sin(a * 5)) * 0.42 * wave;
      return 17 * (1 - Math.exp(-rise / 17)) * (1 - south * 0.25);
    };
    const stepped = (h: number) => { const n = Math.floor(h / step), f = h / step - n; return (n + smooth(0.86, 1, f)) * step; };
    const at = (i: number, j: number) => {
      const a = (j / segs) * Math.PI * 2, d = 51 + i * 0.6 + (i > 90 ? (i - 90) * 3 : 0);
      return new THREE.Vector3(Math.sin(a) * d, stepped(height(a, d)) - (i === 0 ? 0.3 : 0), Math.cos(a) * d);
    };
    this.groundAt = (x, z) => stepped(height(Math.atan2(x, z) + (Math.atan2(x, z) < 0 ? Math.PI * 2 : 0), Math.hypot(x, z)));
    const pos: number[] = [], col: number[] = [];
    const crops = [C.grass, C.grassLight, "#d9803c", C.mustard, C.grassDark, "#b5653f"].map((h) => new THREE.Color(h));
    const soil = new THREE.Color("#7a3650"), bank = new THREE.Color("#8c4a48");
    for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
      const q = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
      const level = Math.round(q[0].y / step);
      const steep = Math.max(Math.abs(q[1].y - q[0].y), Math.abs(q[3].y - q[2].y)) > 0.4;
      const c = steep ? (level % 4 ? bank : soil) : crops[Math.abs(level * 7 + Math.floor(j / 11) * 5) % crops.length];
      for (const v of [q[0], q[1], q[2], q[2], q[1], q[3]]) { pos.push(v.x, v.y, v.z); col.push(c.r, c.g, c.b); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const hills = new THREE.Mesh(g, this.solid.clone());
    (hills.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    hills.receiveShadow = true;
    this.scene.add(hills);

    // Little houses on the terraces
    for (const [deg, d] of [[158, 66], [167, 72], [-150, 68], [-163, 77], [-128, 70], [122, 68], [183, 70], [140, 80], [14, 86], [28, 92], [-20, 88], [-41, 84], [52, 82], [82, 70], [-84, 72]]) {
      const a = (deg / 180) * Math.PI, x = Math.sin(a) * d, z = Math.cos(a) * d;
      const s = this.shapes.at(x, stepped(height(a, d)) - 0.3, z, a * 0.2);
      s.box(C.clay, 0, 0.8, 0, 3, 1.8, 2.4).box(C.white, 0, 2.2, 0, 3, 1.2, 2.4);
      s.tube("#4a5568", 0, 3.4, 0, 0.05, 2.6, 1.3, 4, { ry: Math.PI / 4 });
      s.box(C.woodDark, 0, 0.7, 1.22, 0.7, 1.3, 0.1);
      this.lit.at(x, stepped(height(a, d)) - 0.3, z, a * 0.2).box(C.lamp, -0.8, 2.2, 1.22, 0.5, 0.6, 0.06).box(C.lamp, 0.8, 2.2, 1.22, 0.5, 0.6, 0.06);
    }

    // Snow peaks
    const peaks = new Shapes();
    for (let i = 0; i < 31; i++) {
      const a = Math.PI + (i - 7) * 0.2027 + (r() - 0.5) * 0.08, d = 175 + r() * 45, h = 46 + r() * 28 + (i === 6 ? 24 : 0), w = 30 + r() * 16;
      peaks.at(Math.sin(a) * d, -2, Math.cos(a) * d, r() * 6);
      const cone = new THREE.ConeGeometry(w, h, 9, 7).toNonIndexed();
      const p = cone.attributes.position;
      for (let v = 0; v < p.count; v++) {
        const x = p.getX(v), y = p.getY(v), z = p.getZ(v), n = Math.sin(x * 0.9 + y) * Math.cos(z * 0.8 - y * 0.6);
        const f = 1 - (y + h / 2) / h;
        p.setXYZ(v, x * (1 + n * 0.22), y + n * 2.4 * f, z * (1 + n * 0.22));
      }
      const cap = cone.clone();
      const keepLow: number[] = [], keepHigh: number[] = [];
      for (let v = 0; v < p.count; v += 3) {
        const mid = (p.getY(v) + p.getY(v + 1) + p.getY(v + 2)) / 3 + h / 2;
        const list = mid > h * (0.36 + 0.1 * Math.sin(v)) ? keepHigh : keepLow;
        for (let q = 0; q < 3; q++) list.push(p.getX(v + q), p.getY(v + q), p.getZ(v + q));
      }
      cone.setAttribute("position", new THREE.Float32BufferAttribute(keepLow, 3));
      cap.setAttribute("position", new THREE.Float32BufferAttribute(keepHigh, 3));
      for (const x of [cone, cap]) { x.deleteAttribute("normal"); x.deleteAttribute("uv"); }
      peaks.add(cone, C.peak, 0, h / 2, 0).add(cap, C.snow, 0, h / 2, 0);
    }
    this.scene.add(peaks.mesh(this.solid, false));

    // Clouds
    const cloud = new Shapes();
    for (let i = 0; i < 18; i++) {
      if (i < 9) cloud.at((r() - 0.5) * 260, 34 + r() * 16, -120 - r() * 50);
      else { const a = (i - 13) * 0.42, d = 135 + r() * 40; cloud.at(Math.sin(a) * d, 34 + r() * 18, Math.cos(a) * d, a); }
      for (let j = 0; j < 5; j++) cloud.blob("#ffffff", (j - 2) * 4.4, r() * 1.6, r() * 2, 3 + r() * 2.4, 1, { sy: 0.5 });
    }
    const clouds = new THREE.Mesh(cloud.geometry(), new THREE.MeshStandardMaterial({ color: "#fff", emissive: "#ff5f86", emissiveIntensity: 0.4, flatShading: true, fog: false }));
    this.scene.add(clouds);
    this.notOnMap.push(clouds);
    this.ticks.push((t) => (clouds.position.x = Math.sin(t * 0.02) * 26));
  }

  private trees(small: boolean) {
    const r = rng(21);
    const pine = new Shapes().tube(C.woodDark, 0, 0.8, 0, 0.18, 0.28, 1.6, 6);
    [[1.7, 2.4, 2.3], [1.35, 3.8, 2], [0.95, 5, 1.8]].forEach(([w, y, h], i) => pine.tube(["#1c4f66", "#22617a", "#2c7a8c"][i], 0, y, 0, 0.02, w, h, 7, { ry: i }));
    const rhodo = new Shapes().tube(C.wood, 0, 0.9, 0, 0.16, 0.3, 1.9, 6, { rz: 0.1 });
    [[0, 2.8, 0, 1.3], [0.95, 2.4, 0.3, 0.9], [-0.9, 2.5, -0.2, 1], [0.1, 2.5, 0.9, 0.85]].forEach(([x, y, z, s]) => rhodo.blob("#8c2f6b", x, y, z, s));
    for (let i = 0; i < 26; i++) {
      const a = r() * 6.3, e = r() * 1.3 - 0.1;
      rhodo.blob(i % 4 ? C.rhodo : "#ff86ac", Math.cos(a) * Math.cos(e) * 1.65, 2.7 + Math.sin(e) * 1.2, Math.sin(a) * Math.cos(e) * 1.5, 0.24, 0);
    }
    const spots: [number, number, number, boolean][] = [];
    const clear = (x: number, z: number) =>
      !this.pathMask(x, z) && stops.every((s) => Math.abs(s.x - x) > 11 || z - s.z < -18 || z - s.z > 15) &&
      Math.hypot(x - POND.x, z - POND.z) > 11 && Math.hypot(x, z - 8) > 13 && !(x > 22 && z > 3 && z < 27) && !(Math.abs(x) < 9 && z > 0);
    for (let n = 0; n < 4000 && spots.length < 58; n++) {
      const x = (r() - 0.5) * 98, z = (r() - 0.62) * 84;
      if (Math.hypot(x, z) > 47 || z > 22 || !clear(x, z) || spots.some((s) => Math.hypot(s[0] - x, s[1] - z) < 4)) continue;
      spots.push([x, z, 0.8 + r() * 0.5, r() > 0.45]);
      this.wall(x, z, 0.7, 0.7, 4);
    }
    const inside = spots.length;
    for (let n = 0; n < (small ? 110 : 230); n++) {
      const a = r() * 6.283, d = 50 + r() * 3 + smooth(10, 42, Math.cos(a) * 50) * (9 + r() * 5);
      spots.push([Math.sin(a) * d, Math.cos(a) * d, 0.9 + r() * 0.7, r() > 0.75]);
    }
    for (const kind of [true, false]) {
      const list = spots.filter((s) => s[3] === kind);
      const m = new THREE.InstancedMesh((kind ? rhodo : pine).geometry(), this.solid, list.length);
      const o = new THREE.Object3D();
      list.forEach(([x, z, s], i) => { o.position.set(x, -0.05, z); o.rotation.y = x * 3; o.scale.setScalar(s); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      this.scene.add(m);
    }
    // Rocks at the foot of some trees
    const s = this.shapes.at(0, 0, 0);
    for (let i = 0; i < inside; i += 2) s.blob(i % 4 ? C.rock : C.rockLight, spots[i][0] + 1.3, 0.15, spots[i][1] + 0.8, 0.45 + r() * 0.4, 0, { ry: i, sy: 0.7 });
  }

  private grass(count: number) {
    const r = rng(99);
    const blade = new THREE.BufferGeometry();
    blade.setAttribute("position", new THREE.Float32BufferAttribute([-0.07, 0, 0, 0.07, 0, 0, 0, 0.62, 0.05, 0.05, 0, -0.06, 0.2, 0, 0, 0.24, 0.44, 0.1], 3));
    blade.setAttribute("normal", new THREE.Float32BufferAttribute(Array(6).fill([0, 1, 0]).flat(), 3));
    const mat = this.swaying(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 1 }), 0.16);
    const m = new THREE.InstancedMesh(blade, mat, count);
    const bloom = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.13, 0).translate(0, 0.62, 0), this.swaying(new THREE.MeshStandardMaterial({ roughness: 0.8 }), 0.16), Math.floor(count / 4));
    const o = new THREE.Object3D(), c = new THREE.Color();
    const tones = [C.grassLight, C.grassDark, "#e0803a", "#b8653a"];
    let i = 0, b = 0;
    for (let n = 0; n < count * 6 && (i < count || b < bloom.count); n++) {
      const a = r() * 6.283, d = Math.sqrt(r()) * 52, x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (z > 40 || this.pathMask(x, z) || Math.hypot(x - POND.x, z - POND.z) < POND.r + 0.3) continue;
      o.position.set(x, 0, z); o.rotation.y = r() * 6.3; o.scale.setScalar(0.6 + r() * 0.75); o.updateMatrix();
      const field = Math.sin(x * 0.16 + 1) + Math.cos(z * 0.19 - x * 0.05); // drifts of mustard flowers
      if (field > 0.75 && b < bloom.count) { bloom.setMatrixAt(b, o.matrix); bloom.setColorAt(b++, c.set(r() > 0.12 ? C.mustard : "#fff6cf")); }
      if (i < count) { m.setMatrixAt(i, o.matrix); m.setColorAt(i++, c.set(tones[Math.floor(r() * 4)])); }
    }
    m.count = i; bloom.count = b;
    m.receiveShadow = true;
    m.frustumCulled = bloom.frustumCulled = false;
    this.scene.add(m, bloom);
  }

  // ---------- the places ----------
  private flags() {
    // His name on two strings of flags, in the five colours of prayer flags.
    const z = 2, half = 6.1;
    const s = this.shapes.at(0, 0, z);
    for (const e of [-1, 1]) {
      s.tube(C.woodLight, e * half, 4.6, 0, 0.12, 0.18, 9.2, 8).blob(C.marigold, e * half, 9.3, 0, 0.3);
      for (let i = 0; i < 6; i++) s.blob(i % 2 ? C.rockLight : C.rock, e * half + Math.cos(i * 1.05) * 0.5, 0.18, Math.sin(i * 1.05) * 0.5, 0.36, 0, { ry: i });
      this.wall(e * half, z, 1.1, 1.1, 9);
    }
    const colours = [C.blue, C.white, C.red, C.green, C.yellow];
    ["JEEWAN", "KHATRI"].forEach((word, row) => {
      const top = 8.7 - row * 2.75;
      const sag = (x: number) => top - 0.65 * (1 - (x / half) ** 2);
      const pts = Array.from({ length: 25 }, (_, i) => { const x = -half + (i / 24) * half * 2; return new THREE.Vector3(x, sag(x), z); });
      const rope = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035, 5), new THREE.MeshStandardMaterial({ color: "#efe3cc" }));
      this.scene.add(rope);
      [...word].forEach((ch, i) => {
        const bg = colours[(i + row * 2) % 5];
        const print = (letter: string) => canvasTexture(192, 240, (c) => {
          c.fillStyle = bg; c.fillRect(0, 0, 192, 240);
          c.fillStyle = bg === C.white || bg === C.yellow ? C.ink : "#fff";
          c.font = "700 176px 'Libre Caslon Text', Georgia, serif"; c.textAlign = "center"; c.textBaseline = "alphabetic";
          c.fillText(letter, 96, 182, 176);
        }).texture;
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.62, 2.02).translate(0, -1.01, 0), new THREE.MeshStandardMaterial({ map: print(ch), roughness: 0.9 }));
        // The other side carries the letter that belongs there when you read it from behind
        const back = new THREE.Mesh(flag.geometry, new THREE.MeshStandardMaterial({ map: print(word[word.length - 1 - i]), roughness: 0.9 }));
        back.rotation.y = Math.PI;
        flag.add(back);
        const x = (i - 2.5) * 1.82;
        flag.position.set(x, sag(x), z);
        flag.castShadow = true;
        this.scene.add(flag);
        this.ticks.push((t) => { flag.rotation.x = 0.08 + Math.sin(t * 1.9 + i * 0.7 + row) * 0.13; flag.rotation.y = Math.sin(t * 1.3 + i) * 0.07; });
      });
    });
    for (const [x, zz] of [[-5, 4.6], [5, 4.6], [-7.6, 4], [7.6, 4]]) this.pot(x, zz);
  }

  private studio() {
    const { x } = stops[0], z = -14;
    this.shapes.at(x, 0, z + 1.5).box("#8a7ab0", 0, 0.06, 0, 18, 0.12, 6);
    this.frameUp(x + 1, 4.1, z, 10.6, 5.96, 0);
    this.hang(this.photo(threeD.lead.image), x + 1, 4.1, z + 0.02, 10.6, 5.96);
    this.frameUp(x - 8.8, 2.7, z + 1.6, 5.2, 2.93, 0.5);
    this.hang(this.photo(threeD.pieces[0].image!), x - 8.8, 2.7, z + 1.63, 5.2, 2.93, 0.5);
    this.tall.push({ x, z, w: 11 });
    // Studio lamps
    for (const e of [-6.4, 7.6]) {
      const s = this.shapes.at(x + e, 0, z + 3, e < 0 ? 0.5 : -0.5);
      for (let i = 0; i < 3; i++) s.box("#2b2f36", Math.sin(i * 2.1) * 0.4, 0.8, Math.cos(i * 2.1) * 0.4, 0.09, 1.8, 0.09, { rx: -Math.cos(i * 2.1) * 0.45, rz: Math.sin(i * 2.1) * 0.45 });
      s.box("#2b2f36", 0, 2.6, 0, 0.1, 2.4, 0.1).box("#2b2f36", 0, 3.9, -0.1, 1.5, 1.1, 0.5);
      this.lit.at(x + e, 0, z + 3, e < 0 ? 0.5 : -0.5).box("#ffe2b0", 0, 3.9, 0.17, 1.35, 0.95, 0.06);
      this.wall(x + e, z + 3, 1, 1, 4);
    }
    // The shapes every model starts from. Drive into them.
    const mat = (c: string) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.4 });
    this.prop(new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.3, 1.3), mat("#e0241f")), new CANNON.Box(new CANNON.Vec3(0.65, 0.65, 0.65)), 1, x + 5.4, 0.66, z + 7, 0.4);
    this.prop(new THREE.Mesh(new THREE.SphereGeometry(0.75, 24, 16), mat("#1fbf35")), new CANNON.Sphere(0.75), 0.8, x + 7.4, 0.76, z + 8);
    this.prop(new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.5, 24), mat("#1c3aa8")), new CANNON.Cylinder(0.6, 0.6, 1.5, 14), 1, x - 5.6, 0.76, z + 7.4);
    this.prop(new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.8, 1.3, 24), mat("#c21f88")), new CANNON.Cylinder(0.25, 0.8, 1.3, 14), 1, x - 7.6, 0.66, z + 8.4);
  }

  private chest() {
    const x = stops[1].x, z = 9;
    const s = this.shapes.at(x, 0, z);
    s.tube(C.rockLight, 0, 0.15, 0, 3.4, 3.7, 0.3, 9);
    for (const [px, h] of [[-3.2, 4.4], [3.2, 4.4], [-4.9, 1.8], [4.9, 2.6]]) {
      for (let y = 0; y < h; y += 0.9) s.box(Math.round(y * 10) % 2 ? C.rock : C.rockLight, px, y + 0.45, -1.8, 1.1 - y * 0.03, 0.86, 1.1, { ry: y * 0.2 });
      this.wall(x + px, z - 1.8, 1.2, 1.2);
    }
    s.box(C.rock, 0, 4.95, -1.8, 7.9, 0.9, 1.2, { rz: 0.03 });
    s.box(C.wood, 0, 0.95, 0, 2.6, 1.3, 1.6);
    for (const e of [-1, 0, 1]) s.box(C.yellow, e * 1.05, 0.95, 0, 0.18, 1.34, 1.66);
    this.wall(x, z, 2.7, 1.7, 2);
    this.tall.push({ x, z, w: 6 });
    const lid = new Shapes().tube(C.wood, 0, 0, 0.8, 0.8, 0.8, 2.6, 12, { rz: Math.PI / 2 });
    for (const e of [-1, 0, 1]) lid.tube(C.yellow, e * 1.05, 0, 0.8, 0.84, 0.84, 0.18, 12, { rz: Math.PI / 2 });
    const top = lid.mesh(this.solid);
    top.position.set(x, 1.6, z - 0.8);
    this.scene.add(top);
    const glow = new THREE.PointLight("#ffc247", 0, 14, 1.6);
    glow.position.set(x, 2.2, z + 0.4);
    this.scene.add(glow);
    const books = ["#d2322b", "#2458b8", "#2e9447", "#f7c52b", "#c21f88"].map((c, i) => {
      const b = new Shapes().box(c, 0, 0, 0, 0.7, 0.16, 0.95).box("#fff8e6", 0.04, 0, 0, 0.68, 0.1, 0.88).mesh(this.solid);
      this.scene.add(b);
      return { b, i };
    });
    let open = 0;
    this.ticks.push((t, dt) => {
      open += ((this.near === "chest" ? 1 : 0) - open) * Math.min(1, dt * 3);
      top.rotation.x = -open * 1.75;
      glow.intensity = open * 60;
      for (const { b, i } of books) {
        const a = t * 0.7 + (i / 5) * 6.283;
        b.position.set(x + Math.cos(a) * 1.9 * open, 1.1 + open * (2 + Math.sin(t * 1.5 + i) * 0.35), z + Math.sin(a) * 1 * open);
        b.rotation.set(Math.sin(t + i) * 0.4, a, 0.3 * open);
        b.scale.setScalar(0.3 + open * 0.7);
      }
    });
    this.pot(x + 3.6, z + 2.6); this.pot(x - 3.6, z + 2.4);
    this.film("chest", "Unity environment", x - 7.6, z - 1.5, 5.6, 3.5, 0.42);
  }

  private willow() {
    const r = rng(5), { x, z } = POND;
    const water = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: C.water, roughness: 0.12, metalness: 0.25 }));
    water.position.set(x, 0.06, z); water.receiveShadow = true;
    this.scene.add(water);
    const s = this.shapes.at(x, 0, z);
    for (let i = 0; i < 26; i++) { const a = (i / 26) * 6.283; s.blob(i % 3 ? C.rock : C.rockLight, Math.cos(a) * 5.4, 0.12, Math.sin(a) * 5.4, 0.45 + r() * 0.35, 0, { ry: i, sy: 0.7 }); }
    for (let i = 0; i < 9; i++) { const a = r() * 6.3, d = 1.5 + r() * 2.6; s.tube("#4f9a4a", Math.cos(a) * d, 0.1, Math.sin(a) * d, 0.42, 0.42, 0.05, 9); if (i % 3 === 0) s.blob("#ffb3cf", Math.cos(a) * d, 0.24, Math.sin(a) * d, 0.2, 0); }
    const pond = new CANNON.Body({ mass: 0, shape: new CANNON.Cylinder(POND.r + 0.2, POND.r + 0.2, 5, 18), position: new CANNON.Vec3(x, 2.5, z) });
    this.physics.addBody(pond);

    // Tree
    const tx = x - 5.6, tz = z - 3.6;
    const w = this.shapes.at(tx, 0, tz);
    w.tube(C.wood, 0, 2.2, 0, 0.62, 1.05, 4.6, 9, { rz: -0.1 }).tube(C.wood, 0.9, 5.4, 0.2, 0.32, 0.6, 3.2, 8, { rz: -0.55 }).tube(C.wood, -0.9, 5.3, 0, 0.3, 0.55, 3, 8, { rz: 0.6 }).tube(C.wood, 0.3, 5.4, 1, 0.24, 0.5, 2.8, 8, { rx: 0.7 });
    for (const [bx, by, bz, br] of [[0, 7.6, 0, 2.6], [2.3, 6.9, 0.6, 1.9], [-2.2, 6.9, 0, 2], [0.4, 6.9, 2, 1.8], [0, 6.8, -2, 1.9]]) w.blob("#3a8f86", bx, by, bz, br, 1, { sy: 0.62 });
    this.wall(tx, tz, 2.2, 2.2);
    const strand = new THREE.PlaneGeometry(0.22, 1, 1, 6).translate(0, -0.5, 0);
    const strands = new THREE.InstancedMesh(strand, this.swaying(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 1 }), 0.11, true), 330);
    const o = new THREE.Object3D(), c = new THREE.Color();
    for (let i = 0; i < 330; i++) {
      const a = r() * 6.283, d = 1.7 + Math.sqrt(r()) * 2.9;
      if (Math.sin(a) > 0.55 && d < 3.6 && r() > 0.3) { o.scale.set(0, 0, 0); } else o.scale.set(1, 2.6 + r() * 2.8, 1);
      o.position.set(tx + Math.cos(a) * d, 7.7 - (d / 4.6) ** 2 * 1.5, tz + Math.sin(a) * d); o.rotation.y = r() * 3; o.updateMatrix();
      strands.setMatrixAt(i, o.matrix); strands.setColorAt(i, c.set(["#3f9f90", "#58b89a", "#2f7f80", "#7acca0"][i % 4]));
    }
    strands.castShadow = true; strands.frustumCulled = false;
    this.scene.add(strands);
    // The nest
    w.box(C.wood, 0.9, 4.35, 2.4, 0.22, 0.22, 3.4, { rx: -0.12 });
    w.add(new THREE.TorusGeometry(0.62, 0.24, 6, 12), "#8a5a30", 0.9, 4.85, 3.5, { rx: Math.PI / 2 }).add(new THREE.TorusGeometry(0.5, 0.2, 6, 11), "#a97843", 0.9, 4.68, 3.5, { rx: Math.PI / 2 });
    for (let i = 0; i < 3; i++) w.blob("#cfeaf2", 0.9 + Math.cos(i * 2.1) * 0.22, 5, 3.5 + Math.sin(i * 2.1) * 0.22, 0.22, 1, { sy: 1.3 });

    // Floating rocks, the bee and the sunflower, all from the film
    for (let i = 0; i < 6; i++) {
      const k = new Shapes().blob(C.rock, 0, 0, 0, 0.5 + (i % 3) * 0.28, 1, { sy: 0.6, ry: i }).mesh(this.solid);
      const a = (i / 6) * 6.283;
      this.scene.add(k);
      this.ticks.push((t) => { k.position.set(x + Math.cos(a) * 3.2, 1.7 + (i % 3) * 0.7 + Math.sin(t * 0.8 + i) * 0.25, z + Math.sin(a) * 2.6); k.rotation.y = t * 0.1 + i; });
    }
    const bee = new THREE.Group();
    const bb = new Shapes();
    for (let i = 0; i < 5; i++) bb.blob(i % 2 ? "#1d1a14" : C.yellow, 0, 0, -0.5 + i * 0.2, 0.24 + (i === 2 ? 0.06 : 0), 1);
    bb.blob("#1d1a14", 0, 0.02, 0.52, 0.19);
    bee.add(bb.mesh(this.solid));
    const wings = [-1, 1].map((e) => { const q = new THREE.Mesh(new THREE.CircleGeometry(0.32, 10).scale(1, 0.55, 1).translate(e * 0.32, 0, 0).rotateX(-1.4), new THREE.MeshStandardMaterial({ color: "#fff", transparent: true, opacity: 0.7, side: THREE.DoubleSide })); q.position.y = 0.24; bee.add(q); return q; });
    this.scene.add(bee);
    this.ticks.push((t) => {
      const a = t * 0.6; const p = (q: number) => new THREE.Vector3(x + Math.cos(q) * 5 + Math.sin(q * 2.3) * 1.2, 2.7 + Math.sin(q * 3) * 0.6, z + 1.5 + Math.sin(q) * 3.6);
      bee.position.copy(p(a)); bee.lookAt(p(a + 0.08));
      wings.forEach((q, i) => (q.rotation.z = Math.sin(t * 60) * 0.5 * (i ? 1 : -1)));
    });
    const flower = new Shapes().tube("#3f8a38", 0, 1.7, 0, 0.09, 0.13, 3.4, 7);
    flower.blob("#4d9c42", 0.42, 1.2, 0, 0.36, 0, { sy: 0.25 }).blob("#4d9c42", -0.42, 1.8, 0, 0.36, 0, { sy: 0.25 });
    for (let i = 0; i < 14; i++) { const a = (i / 14) * 6.283; flower.blob(C.yellow, Math.cos(a) * 0.82, 3.6 + Math.sin(a) * 0.82, 0.1, 0.36, 0, { rz: a, sy: 0.45, sz: 0.25 }); }
    flower.tube("#5a3216", 0, 3.6, 0.14, 0.58, 0.58, 0.2, 14, { rx: Math.PI / 2 });
    const sun = flower.mesh(this.solid);
    sun.position.set(x + 4.4, 0, z + 5.2);
    this.scene.add(sun);
    let grow = 0.25;
    this.ticks.push((t, dt) => { grow += ((this.near === "willow" ? 1.15 : 0.25) - grow) * Math.min(1, dt * 1.6); sun.scale.setScalar(grow); sun.rotation.z = Math.sin(t) * 0.04; });

    this.film("willow", "The Nest in the Willow", x + 10.2, z + 0.5, 6.4, 3.6, -0.22);
    this.tall.push({ x: x + 2, z, w: 13 });
  }

  // A screen that starts playing when you are close to its place
  private film(id: StopId, title: string, x: number, z: number, w: number, h: number, ry: number) {
    this.frameUp(x, 3, z, w, h, ry);
    const piece = threeD.pieces.find((p) => p.title === title)!;
    const screen = this.hang(this.photo(piece.image!), x + Math.sin(ry) * 0.03, 3, z + 0.03, w, h, ry);
    let video: HTMLVideoElement | null = null;
    this.ticks.push(() => {
      const on = this.near === id;
      if (on && !video) {
        const v = (video = document.createElement("video"));
        Object.assign(v, { src: piece.video, muted: true, loop: true, playsInline: true });
        this.videos.push(v);
        v.addEventListener("playing", () => {
          const live = new THREE.VideoTexture(v), mt = screen.material as THREE.MeshBasicMaterial;
          live.colorSpace = THREE.SRGBColorSpace;
          mt.map = live;
          mt.needsUpdate = true;
        }, { once: true });
      }
      if (video && on === video.paused) { if (on) video.play().catch(() => {}); else video.pause(); }
    });
  }

  private cinema() {
    const x = stops[3].x, z = -38;
    const s = this.shapes.at(x, 0, z);
    s.box("#20242c", 0, 4.9, -0.2, 13.4, 7.7, 0.3);
    for (const e of [-1, 1]) { s.tube(C.woodLight, e * 6.9, 5, -0.2, 0.2, 0.26, 10, 8); s.tube(C.woodLight, e * 6.9, 2.4, -1.6, 0.14, 0.18, 5.6, 7, { rx: 0.5 }); this.wall(x + e * 6.9, z, 0.8, 1.4, 9); }
    s.box(C.woodLight, 0, 9.2, -0.2, 14.4, 0.26, 0.26);
    this.wall(x, z, 13.6, 0.8, 9);
    this.tall.push({ x, z, w: 9 });
    const { texture, ctx: c } = canvasTexture(1024, 576, () => {});
    this.hang(texture, x, 4.9, z, 12.8, 7.2);
    const titles = [["Real Magicians", "Camera operator, live action short"], ["Night shoot", "Camera, live action"], ["Roka Is On", "Eight years of films on YouTube"]];
    let lastDraw = -1;
    const draw = (t: number) => {
      const cycle = t % 24, n = Math.floor(cycle / 8), into = cycle % 8;
      c.fillStyle = into < 3 ? "#d8d3c6" : "#12141a"; c.fillRect(0, 0, 1024, 576);
      c.textAlign = "center"; c.textBaseline = "middle";
      if (into < 3) { // film leader countdown
        const left = 3 - Math.floor(into), part = into % 1;
        c.fillStyle = "#b9b3a4"; c.beginPath(); c.moveTo(512, 288); c.arc(512, 288, 700, -Math.PI / 2, -Math.PI / 2 + part * 6.283); c.fill();
        c.strokeStyle = "#2a2c33"; c.lineWidth = 5;
        for (const q of [170, 205]) { c.beginPath(); c.arc(512, 288, q, 0, 7); c.stroke(); }
        c.beginPath(); c.moveTo(0, 288); c.lineTo(1024, 288); c.moveTo(512, 0); c.lineTo(512, 576); c.stroke();
        c.fillStyle = "#1b1d24"; c.font = "700 230px Karla, sans-serif"; c.fillText(String(left), 512, 304);
      } else {
        c.globalAlpha = Math.min(1, (into - 3) * 1.6, (8 - into) * 1.6);
        c.fillStyle = "#fff"; c.font = "92px 'Libre Caslon Text', Georgia, serif"; c.fillText(titles[n][0], 512, 262);
        c.fillStyle = "#f7c52b"; c.font = "500 36px Karla, sans-serif"; c.fillText(titles[n][1], 512, 356);
        c.globalAlpha = 1;
      }
      texture.needsUpdate = true;
    };
    draw(4);
    this.ticks.push((t) => { if (this.body.position.z < 4 && t - lastDraw > 0.08) { lastDraw = t; draw(t); } });
    // Benches you can shove, and a film camera
    for (const [bx, bz] of [[-3.4, 6.8], [3.4, 6.8], [-3.4, 9], [3.4, 9]]) {
      const b = new Shapes().box(C.woodLight, 0, 0.2, 0, 3.6, 0.16, 0.8).box(C.wood, -1.4, -0.14, 0, 0.2, 0.56, 0.7).box(C.wood, 1.4, -0.14, 0, 0.2, 0.56, 0.7);
      this.prop(b.mesh(this.solid), new CANNON.Box(new CANNON.Vec3(1.8, 0.4, 0.4)), 2.2, x + bx, 0.42, z + bz);
    }
    const k = this.shapes.at(x + 8.2, 0, z + 9.5, Math.PI - 0.5);
    for (let i = 0; i < 3; i++) k.box("#23262d", Math.sin(i * 2.1) * 0.6, 1.2, Math.cos(i * 2.1) * 0.6, 0.11, 2.6, 0.11, { rx: -Math.cos(i * 2.1) * 0.45, rz: Math.sin(i * 2.1) * 0.45 });
    k.box("#2d3038", 0, 2.9, 0, 0.8, 0.9, 1.5).tube("#15171c", 0, 2.9, 1, 0.34, 0.26, 0.7, 14, { rx: Math.PI / 2 }).box("#15171c", 0, 2.95, 1.4, 0.95, 0.7, 0.24);
    for (const e of [-0.42, 0.42]) k.tube(C.red, 0, 3.75, e, 0.46, 0.46, 0.3, 14, { rz: Math.PI / 2 });
    this.wall(x + 8.2, z + 9.5, 1.6, 1.6, 4);
  }

  private arcade() {
    const x = stops[4].x, z = -14;
    this.shapes.at(x, 0, z).box("#4a3a78", 0, 0.08, 1, 15, 0.16, 6);
    this.tall.push({ x, z, w: 9 });
    const paint: ((c: CanvasRenderingContext2D, t: number) => void)[] = [
      (c, t) => { // football
        c.fillStyle = "#2f8f45"; c.fillRect(0, 0, 160, 120); c.fillStyle = "#37a050"; for (let i = 0; i < 4; i++) c.fillRect(i * 40, 0, 20, 120);
        c.strokeStyle = "#fff"; c.lineWidth = 2; c.strokeRect(6, 6, 148, 108); c.beginPath(); c.moveTo(80, 6); c.lineTo(80, 114); c.stroke(); c.beginPath(); c.arc(80, 60, 18, 0, 7); c.stroke();
        for (let i = 0; i < 10; i++) { c.fillStyle = i % 2 ? "#ffd23c" : "#e33b30"; c.fillRect(20 + ((i * 37) % 120) + Math.sin(t * 1.4 + i) * 9, 16 + ((i * 23) % 84) + Math.cos(t + i * 2) * 7, 7, 7); }
        c.fillStyle = "#fff"; c.fillRect(80 + Math.sin(t * 1.7) * 60, 60 + Math.sin(t * 2.9) * 36, 5, 5);
      },
      (c, t) => { // himalayan platformer
        c.fillStyle = "#7cc4ee"; c.fillRect(0, 0, 160, 120);
        for (let i = 0; i < 5; i++) { const q = ((i * 50 - t * 8) % 250 + 250) % 250 - 50; c.fillStyle = "#5c74a8"; c.beginPath(); c.moveTo(q, 92); c.lineTo(q + 34, 28); c.lineTo(q + 68, 92); c.fill(); c.fillStyle = "#fff"; c.beginPath(); c.moveTo(q + 23, 48); c.lineTo(q + 34, 28); c.lineTo(q + 45, 48); c.fill(); }
        c.fillStyle = "#6b4a2c"; c.fillRect(0, 92, 160, 28); c.fillStyle = "#58a03c"; c.fillRect(0, 90, 160, 6);
        for (let i = 0; i < 4; i++) { const q = ((i * 60 - t * 32) % 240 + 240) % 240 - 40; c.fillStyle = "#8c6239"; c.fillRect(q, 70 - (i % 2) * 14, 26, 7); }
        const y = 78 - Math.abs(Math.sin(t * 2.6)) * 28; c.fillStyle = "#d2322b"; c.fillRect(52, y, 10, 9); c.fillStyle = "#f1c9a0"; c.fillRect(53, y - 7, 8, 7); c.fillStyle = "#222"; c.fillRect(53, y + 9, 3, 4); c.fillRect(59, y + 9, 3, 4);
      },
      (c, t) => { // space runner
        c.fillStyle = "#150f33"; c.fillRect(0, 0, 160, 120);
        for (let i = 0; i < 40; i++) { c.fillStyle = i % 5 ? "#fff" : "#ff7ad0"; c.fillRect(((i * 53 - t * (14 + (i % 4) * 16)) % 170 + 170) % 170, (i * 29) % 120, 2, 2); }
        for (let i = 0; i < 4; i++) { c.fillStyle = "#8a7bd0"; c.beginPath(); c.arc(((i * 61 - t * 44) % 210 + 210) % 210 - 20, 20 + ((i * 41) % 90), 7 + (i % 3) * 2, 0, 7); c.fill(); }
        const y = 60 + Math.sin(t * 1.8) * 26; c.fillStyle = "#3fe0d0"; c.beginPath(); c.moveTo(48, y); c.lineTo(28, y - 8); c.lineTo(33, y); c.lineTo(28, y + 8); c.fill(); c.fillStyle = "#ff9a2e"; c.fillRect(22 - (t * 20) % 5, y - 2, 9, 4);
      },
    ];
    const tint = ["#1f8a86", "#c8402f", "#6a4bc4"];
    const screens = games.slice(0, 3).map((g, i) => {
      const cx = x + (i - 1) * 4.7, s = this.shapes.at(cx, 0.1, z);
      s.box(tint[i], 0, 1.1, 0, 2.7, 2.2, 2).box(tint[i], 0, 3.4, -0.4, 2.7, 2.6, 1.2).box(tint[i], 0, 5.1, -0.1, 2.7, 0.95, 1.8);
      for (const e of [-1, 1]) s.box("#fff", e * 1.38, 2.8, -0.1, 0.1, 5.5, 1.9);
      s.box("#1b1d26", 0, 2.3, 0.7, 2.6, 0.2, 1.1, { rx: 0.2 }).tube("#23262d", -0.6, 2.65, 0.75, 0.05, 0.05, 0.6, 6).blob(C.red, -0.6, 3, 0.75, 0.17);
      s.tube(C.yellow, 0.35, 2.45, 0.8, 0.14, 0.14, 0.14, 10).tube(C.green, 0.8, 2.45, 0.8, 0.14, 0.14, 0.14, 10);
      this.wall(cx, z, 2.9, 2.4);
      const marquee = canvasTexture(512, 160, (c) => { c.fillStyle = C.yellow; c.fillRect(0, 0, 512, 160); c.fillStyle = C.ink; c.font = "800 66px Karla, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(g.title, 256, 86, 470); });
      this.hang(marquee.texture, cx, 5.2, z + 0.82, 2.5, 0.78);
      const sc = canvasTexture(160, 120, () => {});
      sc.texture.magFilter = THREE.NearestFilter;
      this.hang(sc.texture, cx, 3.7, z + 0.22, 2.35, 1.76);
      paint[i](sc.ctx, i);
      return { ...sc, i };
    });
    let last = 0;
    this.ticks.push((t) => {
      if (this.body.position.x < 8 || t - last < 0.07) return;
      last = t;
      for (const q of screens) { paint[q.i](q.ctx, t); q.texture.needsUpdate = true; }
    });
    const cs = [C.red, C.yellow, C.blue];
    [[-6, 0.5], [-4.9, 0.5], [-5.45, 1.52]].forEach(([dx, y], i) => this.crate(x + dx, y, z + 8.8, 1, cs[i], i * 0.1));
  }

  private market() {
    const cx = stops[5].x, z = 8.4;
    const tint = [C.red, C.green, C.marigold, C.blue];
    projects.slice(0, 4).forEach((p, i) => {
      const x = cx + (i - 1.5) * 4.1, s = this.shapes.at(x, 0, z);
      s.box(C.woodLight, 0, 0.75, 0.5, 3.3, 1.5, 1.3).box(C.wood, 0, 1.55, 0.5, 3.6, 0.16, 1.6);
      for (const e of [-1, 1]) for (const d of [-0.9, 1.2]) s.box(C.wood, e * 1.7, 1.9, d, 0.14, 3.8, 0.14);
      for (let j = 0; j < 6; j++) s.box(j % 2 ? C.white : tint[i], (j - 2.5) * 0.64, 3.95, 0.25, 0.64, 0.12, 3, { rx: 0.24 }).box(j % 2 ? C.white : tint[i], (j - 2.5) * 0.64, 3.43, 1.72, 0.64, 0.42, 0.08);
      this.wall(x, z + 0.4, 3.6, 2.2, 4);
      const board = canvasTexture(640, 150, (c) => { c.fillStyle = C.ink; c.fillRect(0, 0, 640, 150); c.fillStyle = "#fff"; c.font = "700 74px Karla, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(p.title, 320, 80, 590); });
      this.hang(board.texture, x, 0.85, z + 1.17, 2.9, 0.68);
      if (i === 0) { // toy rocket
        s.tube(C.white, -0.7, 2.25, 0.5, 0.26, 0.3, 0.9, 12).tube(C.red, -0.7, 2.95, 0.5, 0.01, 0.27, 0.5, 12);
        for (let q = 0; q < 3; q++) s.box(C.red, -0.7 + Math.sin(q * 2.1) * 0.32, 1.85, 0.5 + Math.cos(q * 2.1) * 0.32, 0.12, 0.4, 0.3, { ry: q * 2.1 });
        s.blob("#ffd9e6", 0.7, 2, 0.5, 0.38).blob("#ffd9e6", 0.7, 2.55, 0.5, 0.28).box("#ffd9e6", 0.58, 2.98, 0.5, 0.12, 0.55, 0.1).box("#ffd9e6", 0.82, 2.98, 0.5, 0.12, 0.55, 0.1);
      } else if (i === 1) { // flowers
        for (let q = 0; q < 7; q++) { const a = q * 0.9; s.tube("#3f8a38", -1.2 + q * 0.4, 2, 0.5, 0.03, 0.03, 0.8 + (q % 3) * 0.25, 5); s.blob([C.rhodo, C.yellow, "#8a5bd6", "#fff"][q % 4], -1.2 + q * 0.4, 2.5 + (q % 3) * 0.13, 0.5 + Math.sin(a) * 0.1, 0.22, 0); }
      } else if (i === 2) { // cafe cup and plant
        s.tube(C.white, -0.7, 1.95, 0.6, 0.32, 0.24, 0.55, 14).tube("#5b3a22", -0.7, 2.21, 0.6, 0.28, 0.28, 0.06, 14).add(new THREE.TorusGeometry(0.18, 0.06, 6, 12), C.white, -0.3, 1.95, 0.6);
        s.tube(C.clay, 0.7, 1.9, 0.5, 0.32, 0.22, 0.5, 10); for (let q = 0; q < 6; q++) s.blob("#4d9c42", 0.7 + Math.cos(q) * 0.25, 2.4 + (q % 3) * 0.16, 0.5 + Math.sin(q) * 0.25, 0.26, 0, { sy: 1.3 });
      } else { // magnifier over film frames
        for (let q = 0; q < 3; q++) s.box("#20242c", -0.9 + q * 0.75, 2.05, 0.4, 0.66, 0.8, 0.08).box(["#69b7ff", "#ffd23c", "#ff7a59"][q], -0.9 + q * 0.75, 2.05, 0.46, 0.5, 0.48, 0.04);
        s.add(new THREE.TorusGeometry(0.4, 0.07, 8, 18), C.yellow, 0.55, 2.4, 0.8).box(C.woodDark, 0.92, 1.92, 0.8, 0.12, 0.6, 0.12, { rz: 0.7 });
      }
    });
    this.tall.push({ x: cx, z, w: 10 });
    this.crate(cx - 9.2, 0.6, z + 3, 1.1, C.woodLight, 0.2); this.crate(cx - 9.1, 1.72, z + 3, 1, C.marigold, 0.5); this.pot(cx - 10.4, z + 4.2);
  }

  private home() {
    const x = -16.5, z = 6.5;
    const s = this.shapes.at(x, 0, z);
    s.box("#a9a294", 0, 0.12, 0.4, 9, 0.24, 6.6).box(C.clay, 0, 1.55, 0, 7.6, 2.7, 4.6).box(C.white, 0, 4, 0, 7.6, 2.3, 4.6);
    s.box(C.woodDark, 0, 2.92, 0, 8, 0.2, 5).box(C.wood, 0, 3.2, 2.75, 7.4, 0.12, 1);
    for (let i = 0; i < 13; i++) s.box(C.wood, -3.5 + i * 0.583, 3.6, 3.2, 0.1, 0.75, 0.1);
    s.box(C.wood, 0, 4, 3.2, 7.4, 0.12, 0.16);
    for (const e of [-1, 1]) {
      s.box("#46536a", 0, 5.75, e * 1.55, 9, 0.2, 3.7, { rx: e * 0.5 });
      s.box(C.woodDark, e * 2.4, 1.7, 2.32, 1.3, 1.3, 0.14).box(C.woodDark, e * 2.4, 1.7, 2.44, 0.1, 1, 0.06).box(C.woodDark, e * 2.4, 1.7, 2.44, 1, 0.1, 0.06);
      s.box(C.woodDark, e * 2.2, 4.1, 2.32, 1.2, 1.3, 0.14);
      this.lit.at(x, 0, z).box(C.lamp, e * 2.4, 1.7, 2.4, 0.95, 0.95, 0.06).box(C.lamp, e * 2.2, 4.1, 2.4, 0.85, 0.95, 0.06);
      s.add(new THREE.CylinderGeometry(0.01, 2.35, 1.75, 3, 1), C.white, e * 3.72, 5.4, 0, { ry: Math.PI / 2, sx: 1.18, sz: 0.04 });
    }
    s.box(C.woodDark, 0, 1.45, 2.32, 1.6, 2.4, 0.14).box("#2f6f8f", 0, 1.38, 2.4, 1.2, 2.15, 0.08).blob(C.yellow, 0.4, 1.3, 2.5, 0.09).box(C.woodDark, 0, 4.1, 2.32, 1.3, 1.5, 0.14);
    this.lit.box(C.lamp, 0, 4.1, 2.4, 0.95, 1.15, 0.06);
    for (let i = 0; i < 17; i++) s.blob(i % 2 ? C.marigold : C.yellow, -0.95 + i * 0.119, 2.75 - Math.sin((i / 16) * Math.PI) * 0.3, 2.52, 0.13, 0);
    this.wall(x, z, 8.2, 6.2, 6);
    this.tall.push({ x, z, w: 7 });
    // Post box
    const p = this.shapes.at(x + 6.4, 0, z + 4.4);
    p.box(C.wood, 0, 0.7, 0, 0.2, 1.4, 0.2).box(C.red, 0, 1.75, 0, 1, 0.8, 1.3).tube(C.red, 0, 2.15, 0, 0.5, 0.5, 1.3, 14, { rx: Math.PI / 2 }).box("#fff", 0, 1.95, 0.67, 0.65, 0.1, 0.03).box(C.yellow, 0.58, 2.2, 0.2, 0.08, 0.7, 0.3);
    this.wall(x + 6.4, z + 4.4, 1, 1.3, 2.6);
    for (const dx of [-3.4, -2.2, 2.2, 3.4]) this.pot(x + dx, z + 4.6);
  }

  private pitch() {
    const x = 33, z = 9.6;
    const s = this.shapes.at(x, 0, z);
    for (const e of [-1, 1]) { s.tube("#ffffff", e * 2.6, 1.3, 0, 0.1, 0.1, 2.6, 8).tube("#ffffff", e * 2.6, 1.3, -0.9, 0.05, 0.05, 3, 6, { rx: 0.5 }); this.wall(x + e * 2.6, z - 0.6, 0.24, 1.6, 2.6); }
    s.tube("#ffffff", 0, 2.6, 0, 0.1, 0.1, 5.3, 8, { rz: Math.PI / 2 });
    for (let i = 0; i <= 12; i++) s.box("#eef3f6", -2.6 + i * 0.433, 1.2, -1.5, 0.03, 2.4, 0.03);
    for (let i = 0; i <= 5; i++) s.box("#eef3f6", 0, i * 0.45, -1.5, 5.2, 0.03, 0.03);
    this.wall(x, z - 1.6, 5.4, 0.3, 3);
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 3), new THREE.MeshStandardMaterial({ color: "#fff", roughness: 0.5 })));
    const spots = new Shapes(), ico = new THREE.IcosahedronGeometry(0.56, 0).attributes.position, seen = new Set<string>();
    for (let i = 0; i < ico.count; i++) { const v = [ico.getX(i), ico.getY(i), ico.getZ(i)], key = v.map((n) => n.toFixed(2)).join(); if (!seen.has(key)) { seen.add(key); spots.blob("#1a1d24", v[0], v[1], v[2], 0.16, 1); } }
    g.add(spots.mesh(this.solid));
    this.ball = this.prop(g, new CANNON.Sphere(0.62), 0.5, x, 0.63, 18);
    this.ball.body.linearDamping = 0.35;
    this.ticks.push(() => {
      const p = this.ball.body.position;
      if (Math.abs(p.x - x) < 2.5 && p.z < z - 0.3 && p.z > z - 1.6 && p.y < 2.5) {
        this.events.goal(++this.goals);
        this.sound?.goal();
        this.puff(p.x, p.z + 1, 30);
        this.reset(this.ball);
      }
    });
  }

  private signs() {
    for (const s of stops) {
      const x = s.x + (s.id === "home" ? 5.4 : s.id === "market" ? -11 : s.id === "willow" ? 5.2 : 6.2), z = s.z + (s.id === "market" ? 2.6 : 1.2);
      const k = this.shapes.at(x, 0, z, -0.12);
      k.box(C.wood, 0, 1.1, -0.1, 0.2, 2.2, 0.2).box(C.woodDark, 0, 2.2, 0, 3.5, 1.2, 0.14);
      const { texture } = canvasTexture(640, 208, (c) => {
        c.fillStyle = C.plum; c.fillRect(0, 0, 640, 208); c.fillStyle = C.cream; c.textAlign = "center";
        c.font = "700 66px Karla, sans-serif"; c.fillText(s.name, 320, 96, 600);
        c.font = "500 46px Karla, sans-serif"; c.fillStyle = "#ffb066"; c.fillText(s.what, 320, 162, 600);
      });
      this.hang(texture, x - 0.01, 2.2, z + 0.085, 3.3, 1.07, -0.12);
      this.wall(x, z, 0.5, 0.5, 2.6);
    }
  }

  private lanterns() {
    const spots: [number, number][] = [[-3.9, 13.4], [3.9, 13.4]];
    for (const s of stops) {
      spots.push([s.x - 5.6, s.z + 3.6]);
      const mx = (s.x + START.x) / 2, mz = (s.z + START.z) / 2;
      for (const e of [3.4, -3.4, 5, -5]) if (!this.pathMask(mx + e, mz) && Math.abs(mx + e) > 2) { spots.push([mx + e, mz]); break; }
    }
    const { texture } = canvasTexture(128, 128, (c) => {
      const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, "#ffb45ccc"); g.addColorStop(0.4, "#ff8a3d55"); g.addColorStop(1, "#ff8a3d00");
      c.fillStyle = g; c.fillRect(0, 0, 128, 128);
    });
    const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(7.5, 7.5).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: texture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }), spots.length);
    const m = new THREE.Matrix4();
    spots.forEach(([x, z], i) => {
      const s = this.shapes.at(x, 0, z, i);
      s.box(C.rock, 0, 0.2, 0, 0.8, 0.4, 0.8).box(C.woodDark, 0, 1, 0, 0.2, 1.4, 0.2).box(C.woodDark, 0, 1.72, 0, 0.78, 0.12, 0.78);
      for (const a of [-1, 1]) for (const b of [-1, 1]) s.box(C.woodDark, a * 0.31, 2.1, b * 0.31, 0.09, 0.7, 0.09);
      s.tube(C.woodDark, 0, 2.68, 0, 0.06, 0.72, 0.45, 4, { ry: Math.PI / 4 });
      this.lit.at(x, 0, z, i).box(C.lamp, 0, 2.1, 0, 0.5, 0.62, 0.5);
      this.wall(x, z, 0.8, 0.8, 3);
      pool.setMatrixAt(i, m.makeTranslation(x, 0.09, z));
    });
    pool.frustumCulled = false;
    this.scene.add(pool);
    // Small bulbs along the flag strings
    this.lit.at(0, 0, 2);
    for (let row = 0; row < 2; row++) for (let i = 0; i < 13; i++) { const x = -5.5 + i * 0.917; this.lit.blob(i % 2 ? "#ffd98a" : "#ff9a5e", x, 8.72 - row * 2.75 - 0.65 * (1 - (x / 6.1) ** 2), 0.1, 0.09, 0); }

    // Fireflies, most of them by the pond
    const n = 70, r = rng(44), flies = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.07), new THREE.MeshBasicMaterial({ color: "#ffe27a", toneMapped: false, fog: false }), n);
    const home = Array.from({ length: n }, (_, i) => i < 34 ? [POND.x + (r() - 0.5) * 16, 0.8 + r() * 3, POND.z + 3 + (r() - 0.5) * 14] : [(r() - 0.5) * 80, 0.8 + r() * 2.4, 22 - r() * 60]);
    flies.frustumCulled = false;
    this.scene.add(flies);
    this.notOnMap.push(flies, pool);
    this.ticks.push((t) => {
      home.forEach(([x, y, z], i) => {
        const k = Math.max(0.05, Math.sin(t * 1.3 + i * 2.4)) * 1.2;
        m.makeScale(k, k, k).setPosition(x + Math.sin(t * 0.5 + i) * 1.4, y + Math.sin(t * 0.9 + i * 3) * 0.5, z + Math.cos(t * 0.4 + i * 2) * 1.4);
        flies.setMatrixAt(i, m);
      });
      flies.instanceMatrix.needsUpdate = true;
    });
  }

  private addRobot() {
    this.body = new CANNON.Body({ mass: 6, shape: new CANNON.Sphere(1), material: this.slick, position: new CANNON.Vec3(START.x, 1, START.z), fixedRotation: true, allowSleep: false });
    this.physics.addBody(this.body);
    this.scene.add(this.robot.root);
    const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.22, 0), new THREE.MeshStandardMaterial({ color: "#fff", flatShading: true, roughness: 1 }), 80);
    mesh.frustumCulled = false;
    const c = new THREE.Color();
    for (let i = 0; i < 80; i++) mesh.setColorAt(i, c.set([C.path, "#e6c08d", C.marigold, "#e6c08d"][i % 4]));
    this.dust = { mesh, next: 0, bits: Array.from({ length: 80 }, () => ({ p: new THREE.Vector3(0, -9, 0), v: new THREE.Vector3(), life: 0, size: 1 })) };
    this.scene.add(mesh);
  }

  private puff(x: number, z: number, n: number) {
    for (let i = 0; i < n; i++) {
      const b = this.dust.bits[this.dust.next++ % 80], big = n > 5;
      b.p.set(x + (Math.random() - 0.5) * 0.7, 0.2, z + (Math.random() - 0.5) * 0.7);
      b.v.set((Math.random() - 0.5) * (big ? 9 : 1.4), Math.random() * (big ? 9 : 1.6) + 0.6, (Math.random() - 0.5) * (big ? 9 : 1.4));
      b.life = 1; b.size = 0.6 + Math.random() * 0.9;
    }
  }
  private reset(p: Prop) {
    p.body.position.copy(p.home); p.body.velocity.setZero(); p.body.angularVelocity.setZero(); p.body.quaternion.set(0, 0, 0, 1);
  }

  // ---------- each frame ----------
  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    // If the device is struggling, draw fewer pixels.
    this.slow = this.slow * 0.97 + (now - this.last) * 0.03;
    if (this.slow > 30 && this.time > 4 && this.renderer.getPixelRatio() > 0.8) { this.renderer.setPixelRatio(Math.max(0.75, this.renderer.getPixelRatio() - 0.25)); this.resize(); this.slow = 16; }
    this.last = now;
    this.step(dt);
    this.draw();
  };
  draw() { this.renderer.render(this.scene, this.camera); }

  step(dt: number) {
    this.time += dt;
    this.wind.value = this.time;
    const k = this.keys, has = (...c: string[]) => c.some((x) => k.has(x));
    let ix = this.stick.x + (has("ArrowRight", "KeyD") ? 1 : 0) - (has("ArrowLeft", "KeyA") ? 1 : 0);
    let iz = this.stick.y + (has("ArrowDown", "KeyS") ? 1 : 0) - (has("ArrowUp", "KeyW") ? 1 : 0);
    if (!this.playing || this.blocked) ix = iz = 0;
    const len = Math.hypot(ix, iz);
    if (len > 1) { ix /= len; iz /= len; }
    // "Up" always means away from the camera, whichever way it is turned
    const cy = Math.cos(this.view.yaw), sy = Math.sin(this.view.yaw);
    [ix, iz] = [ix * cy + iz * sy, iz * cy - ix * sy];
    if (len > 0.1 && !this.hasMoved) { this.hasMoved = true; this.events.moved(); }
    const top = has("ShiftLeft", "ShiftRight") ? 17 : 11, v = this.body.velocity, p = this.body.position;
    const grip = Math.min(1, dt * (len > 0.1 ? 6 : 5));
    v.x += (ix * top - v.x) * grip;
    v.z += (iz * top - v.z) * grip;
    this.physics.step(1 / 60, dt, 3);
    if (p.y < 0 || p.y > 30) p.set(START.x, 2, START.z);

    // Robot
    const speed = Math.hypot(v.x, v.z);
    this.speed += (speed - this.speed) * Math.min(1, dt * 8);
    const want = len > 0.1 ? Math.atan2(ix, iz) : this.heading;
    let turn = want - this.heading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    this.heading += turn * Math.min(1, dt * 9);
    const { root, body, head, arms, wheels } = this.robot, go = this.speed / 11, t = this.time;
    root.position.set(p.x, p.y - 1, p.z);
    root.rotation.y = this.heading;
    body.rotation.x = go * 0.16;
    body.rotation.z = clamp(-turn * go * 0.35, -0.3, 0.3);
    body.position.y = Math.abs(Math.sin(t * 9)) * 0.06 * go + Math.sin(t * 2) * 0.02;
    head.rotation.y = this.playing ? clamp(turn, -0.6, 0.6) : Math.sin(t * 0.9) * 0.3;
    head.rotation.z = Math.sin(t * 1.4) * 0.04;
    const wave = this.playing ? 0 : 1;
    arms[0].rotation.set(go * 0.7, 0, -0.95 + Math.sin(t * 8) * 0.05 * go);
    arms[1].rotation.set(go * 0.7, 0, wave ? 2.35 + Math.sin(t * 5) * 0.28 : 0.95 - Math.sin(t * 8) * 0.05 * go);
    wheels.forEach((w) => w.rotateY(speed * dt * 3));
    if (speed > 5 && p.y < 1.1 && Math.random() < dt * 22) this.puff(p.x - v.x * 0.06, p.z - v.z * 0.06, 1);

    // Loose objects
    for (const o of this.props) {
      const b = o.body.position;
      if (Math.hypot(b.x, b.z) > EDGE + 3 || b.y < -2) this.reset(o);
      o.mesh.position.copy(b as unknown as THREE.Vector3);
      o.mesh.quaternion.copy(o.body.quaternion as unknown as THREE.Quaternion);
    }
    const m = new THREE.Object3D();
    this.dust.bits.forEach((b, i) => {
      if (b.life > 0) { b.life -= dt * 1.5; b.v.y -= dt * 7; b.p.addScaledVector(b.v, dt); if (b.p.y < 0.05) b.p.y = 0.05; }
      m.position.copy(b.p); m.scale.setScalar(Math.max(0, b.life) * b.size); m.updateMatrix();
      this.dust.mesh.setMatrixAt(i, m.matrix);
    });
    this.dust.mesh.instanceMatrix.needsUpdate = true;

    // Which place are we at?
    let near: StopId | null = null, best = 1;
    if (this.playing) for (const s of stops) { const d = Math.hypot(s.x - p.x, s.z - p.z) / s.r; if (d < best) { best = d; near = s.id; } }
    if (near !== this.near) { this.near = near; this.events.near(near); if (near === "chest") this.sound?.chest(); else if (near) this.sound?.arrive(); }
    this.sound?.drive(this.playing && !this.blocked ? speed : 0, p.y > 1.2, Math.hypot(p.x - POND.x, p.z - POND.z));
    for (const f of this.ticks) f(t, dt);

    // Camera: rises when something tall stands between it and the robot
    this.intro += ((this.playing ? 0 : 1) - this.intro) * Math.min(1, dt * 2.4);
    const ease = Math.min(1, dt * 11), o = this.view, g = this.aim;
    o.yaw += (g.yaw - o.yaw) * ease; o.tilt += (g.tilt - o.tilt) * ease; o.zoom += (g.zoom - o.zoom) * ease;
    const hidden = Math.cos(o.yaw) > 0.8 && this.tall.some((b) => Math.abs(p.x - b.x) < b.w && p.z < b.z && p.z > b.z - 13);
    this.camHeight += ((hidden ? 20 : 8.5) - this.camHeight) * Math.min(1, dt * 2.2);
    const q = this.intro, e = q * q * (3 - 2 * q), narrow = this.camera.aspect < 0.8 ? 1.25 : 1;
    const mix = THREE.MathUtils.lerp;
    this.camera.position.set(mix(p.x, Math.sin(t * 0.25) * 1.4, e), mix(this.camHeight * narrow, 4.6, e), mix(p.z + 17 * narrow, 30, e));
    this.camera.lookAt(mix(p.x, 0, e), mix(3.1 - (this.camHeight - 8.5) * 0.12, narrow > 1 ? 4.4 : 5.4, e), mix(p.z - 2, 2, e));
    if (e < 0.98 && Math.abs(o.yaw) + Math.abs(o.tilt) + Math.abs(o.zoom - 1) > 0.002) {
      const k = 1 - e, cam = this.camera.position, eye = new THREE.Vector3(p.x - sy * 2 * k, mix(3.1 - (this.camHeight - 8.5) * 0.12, narrow > 1 ? 4.4 : 5.4, e), p.z - cy * 2 * k);
      const ball = new THREE.Spherical().setFromVector3(new THREE.Vector3(cam.x - p.x, cam.y - eye.y, cam.z - p.z + 2));
      ball.theta += o.yaw * k;
      ball.phi = clamp(ball.phi - o.tilt * k, 0.08, 1.75);
      ball.radius *= mix(o.zoom, 1, e);
      cam.setFromSpherical(ball).add(eye);
      const free = Math.cos(o.yaw) > 0.96 ? 1 : Math.max(0.16, this.clearTo(eye, cam) - 0.03);
      this.pull += (free - this.pull) * Math.min(1, dt * (free < this.pull ? 16 : 3));
      cam.lerpVectors(eye, cam.clone(), this.pull);
      cam.y = Math.max(cam.y, this.groundAt(cam.x, cam.z) + 1);
      this.camera.lookAt(eye);
    }
    this.sun.target.position.set(p.x - sy * 8, 0, p.z - cy * 8);
    this.sun.position.set(p.x - sy * 8 + SUN.x, SUN.y, p.z - cy * 8 + SUN.z);
  }

  private resize() {
    const el = this.canvas.parentElement!, w = el.clientWidth || 1, h = el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 0.8 ? 52 : 45;
    this.camera.updateProjectionMatrix();
  }
}
