import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// Sunset colours: amber fields, deep teal pines, plum shadows.
export const C = {
  grass: "#a9792f", grassLight: "#cf9a3a", grassDark: "#7c5a35", mustard: "#ffc72e", path: "#e27f55",
  soil: "#8a4a4a", wood: "#8a4a35", woodDark: "#472440", woodLight: "#cf8250", rock: "#665a92", rockLight: "#9182b8",
  snow: "#ffffff", peak: "#5d4b9c", clay: "#c23f33", white: "#fbeee6", marigold: "#ff8a1f", rhodo: "#f0307a",
  water: "#2a6fb0", ink: "#22163c", blue: "#3a5be0", red: "#e8332f", green: "#1f9f6a", yellow: "#ffc930",
  plum: "#22163c", cream: "#fff1df", lamp: "#ffc46b",
};

// Small seeded random, so the valley looks the same on every visit.
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Turn = { rx?: number; ry?: number; rz?: number; sx?: number; sy?: number; sz?: number };

// Collects lots of simple coloured shapes and turns them into one mesh, so they cost one draw call.
export class Shapes {
  private parts: THREE.BufferGeometry[] = [];
  private base = new THREE.Matrix4();

  at(x: number, y: number, z: number, ry = 0) {
    this.base.makeRotationY(ry).setPosition(x, y, z);
    return this;
  }
  add(geo: THREE.BufferGeometry, colour: string, x: number, y: number, z: number, t: Turn = {}) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0)),
        new THREE.Vector3(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1)
      )
    );
    g.applyMatrix4(this.base);
    for (const name of Object.keys(g.attributes)) if (name !== "position") g.deleteAttribute(name);
    g.computeVertexNormals();
    const c = new THREE.Color(colour);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.parts.push(g);
    return this;
  }
  box(c: string, x: number, y: number, z: number, w: number, h: number, d: number, t?: Turn) {
    return this.add(new THREE.BoxGeometry(w, h, d), c, x, y, z, t);
  }
  tube(c: string, x: number, y: number, z: number, top: number, bottom: number, h: number, sides = 8, t?: Turn) {
    return this.add(new THREE.CylinderGeometry(top, bottom, h, sides), c, x, y, z, t);
  }
  blob(c: string, x: number, y: number, z: number, r: number, detail = 1, t?: Turn) {
    return this.add(new THREE.IcosahedronGeometry(r, detail), c, x, y, z, t);
  }
  geometry() {
    return mergeGeometries(this.parts)!;
  }
  mesh(material: THREE.Material, cast = true) {
    const m = new THREE.Mesh(this.geometry(), material);
    m.castShadow = cast;
    m.receiveShadow = true;
    return m;
  }
}

export function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, ctx };
}

export function picture(texture: THREE.Texture, w: number, h: number) {
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
}

// The robot from the Maya render, rebuilt from the same simple shapes. It faces +z.
export function buildRobot() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const m = (c: string, rough = 0.45) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, emissive: c, emissiveIntensity: 0.2 });
  const green = m("#1fbf35"), navy = m("#1c3aa8"), red = m("#e0241f"), black = m("#15171c"), yellow = m("#f2c61d"), pink = m("#c21f88");
  const put = (g: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = body) => {
    const o = new THREE.Mesh(g, mat);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  // Wheels and skirt
  const wheels = [[0, 0.9], [-0.48, -0.25], [0.48, -0.25]].map(([x, z]) => {
    const w = put(new THREE.CylinderGeometry(0.24, 0.24, 0.2, 14), black, x, 0.24, z * 0.6);
    w.rotation.z = Math.PI / 2;
    return w;
  });
  put(new THREE.CylinderGeometry(0.5, 0.82, 0.5, 20), pink, 0, 0.62, 0);
  const ring = put(new THREE.SphereGeometry(1.2, 28, 14), green, 0, 1.08, 0);
  ring.scale.y = 0.28;
  // Torso, with the little box on its side
  put(new THREE.CylinderGeometry(0.8, 0.8, 1.6, 28), navy, 0, 2.1, 0);
  put(new THREE.BoxGeometry(0.35, 0.6, 0.5), navy, 0.85, 1.85, 0);
  // Head
  const head = new THREE.Group();
  head.position.y = 2.95;
  body.add(head);
  const shape = new THREE.Shape();
  shape.moveTo(-0.95, 0).lineTo(0.95, 0).quadraticCurveTo(1.1, 0.02, 1.06, 0.18).lineTo(0.86, 1.05)
    .quadraticCurveTo(0.8, 1.2, 0.62, 1.22).quadraticCurveTo(0, 1.34, -0.62, 1.22).quadraticCurveTo(-0.8, 1.2, -0.86, 1.05)
    .lineTo(-1.06, 0.18).quadraticCurveTo(-1.1, 0.02, -0.95, 0);
  const headGeo = new THREE.ExtrudeGeometry(shape, { depth: 1.1, bevelEnabled: true, bevelSize: 0.1, bevelThickness: 0.14, bevelSegments: 3 });
  headGeo.translate(0, 0, -0.55);
  put(headGeo, green, 0, 0, 0, head);
  const dark = m("#0c5a1b");
  for (let i = 0; i < 4; i++) put(new THREE.BoxGeometry(0.88, 0.075, 0.08), dark, 0, 0.32 + i * 0.17, 0.69, head);
  put(new THREE.BoxGeometry(0.05, 0.66, 0.09), dark, 0.46, 0.57, 0.69, head);
  for (const s of [-1, 1]) {
    const ear = put(new THREE.CapsuleGeometry(0.13, 0.42, 6, 12), yellow, s * 1.2, 0.66, 0, head);
    ear.scale.z = 1.5;
  }
  // Arms
  const arms = [-1, 1].map((s) => {
    const arm = new THREE.Group();
    arm.position.set(s * 0.98, 2.5, 0);
    body.add(arm);
    put(new THREE.SphereGeometry(0.24, 16, 12), black, 0, 0, 0, arm);
    const upper = put(new THREE.CylinderGeometry(0.14, 0.14, 1.15, 14), red, 0, -0.68, 0, arm);
    upper.castShadow = true;
    put(new THREE.SphereGeometry(0.16, 14, 10), black, 0, -1.3, 0, arm);
    put(new THREE.BoxGeometry(0.55, 0.14, 0.55), red, 0, -1.45, 0, arm);
    for (let i = 0; i < 4; i++) put(new THREE.BoxGeometry(0.55, 0.62, 0.08), red, 0, -1.76, -0.23 + i * 0.153, arm);
    arm.rotation.z = s * 0.95;
    return arm;
  });
  return { root, body, head, arms, wheels };
}
