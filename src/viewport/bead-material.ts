/**
 * bead-material.ts: the part's TSL material, ported from the old viewer's
 * BeadMaterial and fed by the scene's BeadMaterial section.
 *
 * Roughness follows the BeadMaterial doc comment in scene.ts:
 *   clamp(layers.rough[layer * 4 + feature] + speedRel * speedGain + mottle, ROUGH_MIN, 1)
 * with feature, layer, speed and filament slot read through BEAD_WORD.
 * The plate face replaces it, the motion squash and per-layer flatten bend
 * the normal, and setupVariants keeps the clamped specular anti-aliasing.
 * Layers too fine to resolve trade their profile for an anisotropic lobe
 * across the path, the direction Cycles stretches (cross(normal, tangent)).
 * The part is lit only by its environment (the studio bake): no live lights.
 */
import {
  DataTexture, FloatType, InterpolationSamplingType, MeshPhysicalNodeMaterial, NearestFilter, RGBAFormat, Texture,
  type Node, type NodeBuilder,
} from "three/webgpu";
import {
  Fn, alphaT, anisotropy, anisotropyB, anisotropyT, attribute, float, fwidth, int, ivec2, lights, mix, mx_noise_float,
  mx_noise_vec3, mx_worley_noise_float, normalLocal, normalView, normalViewGeometry, normalWorld, normalize, pmremTexture, positionLocal, roughness,
  smoothstep, step, tangentView, textureLoad, transformNormalToView, uniform, uniformTexture, varying, vec2, vec3,
} from "three/tsl";
import { BEAD_WORD, PLATE_EPS, SPEED_STEP_MMS, type BeadMesh, type WordField } from "../print";
import { ROUGH_MIN, type BeadMaterial } from "../scene";
import { BAKE_GAIN } from "./bake";

/**
 * The packed word reaches the fragment flat, from one vertex: interpolated, a value near 2^20 lands an
 * ulp short of the integer and floor() takes a whole step off the feature code and layer.
 */
const word = varying(attribute("word", "float")).setInterpolation(InterpolationSamplingType.FLAT);
/** floor(word / scale) mod size, the layout print.ts defines once. Exact in float32: every packed word is below 2^24. */
const wordField = (field: WordField) => word.div(field.scale).floor().mod(field.size);

const COLOUR = 0, PLATE = 1, LAYERS = 2, ROWS_PER_SLOT = 2;

// Three widens roughness by the screen-space change of the normal (getRoughness). Bead normals turn
// 45 deg every ~0.07 mm, so that pushes bead sides to roughness ~1: glossy PETG reads matte. A clamped
// widening is kept, moving and still: sub-pixel highlights otherwise flicker into moire that TRAA
// smears into trails, and the stills' supersampling (one offset shared by every pixel) leaves them
// as a fixed hatch and wood-grain arcs.
class BeadNodeMaterial extends MeshPhysicalNodeMaterial {
  readonly #bead: Node<"float">;
  readonly #spread: Node<"float">;

  /** `spread`: 0 isotropic, 1 the lobe fully open across the bead path. */
  constructor(bead: Node<"float">, spread: Node<"float">) {
    super({ metalness: 0 });
    this.#bead = bead;
    this.#spread = spread;
    this.roughnessNode = bead;
    this.anisotropyNode = vec2(1, 0); // switches three's anisotropic lobe on; its direction is set below
  }

  override setupVariants(builder: NodeBuilder): void {
    super.setupVariants(builder);
    // three's getGeometryRoughness, written out because its export is untyped.
    const dn = normalViewGeometry.dFdx().abs().max(normalViewGeometry.dFdy().abs());
    const spread = dn.x.max(dn.y).max(dn.z);
    // Clamped, Filament-style: add the normal's screen-space spread to alpha^2, at most 0.12.
    const r = this.#bead.max(0.045), kernel = spread.pow2().mul(0.5).min(0.12);
    roughness.assign(r.pow2().add(kernel).sqrt().min(1));
    // three's anisotropy reads the tangent frame of a normal map; the bead's frame is its path instead.
    const across = normalView.cross(tangentView).normalize();
    anisotropy.assign(this.#spread);
    alphaT.assign(mix(roughness.pow2(), float(1), this.#spread.pow2()));
    anisotropyT.assign(across);
    anisotropyB.assign(normalView.cross(across));
  }
}

/** The material and every number it reads. One per viewport; `update` re-points it at a new section. */
export class BeadShading {
  readonly material: BeadNodeMaterial;
  /** 1 while moving: squashes sub-pixel layer profiles (see motionNormal). */
  readonly motionAA = uniform(1);
  readonly #env = pmremTexture(new Texture());
  #table: DataTexture = emptyTable(1, 1);
  readonly #tableNode = uniformTexture(this.#table);
  readonly #u = {
    layerCount: uniform(1), layerHeightM: uniform(2e-4), vRef: uniform(100), speedGain: uniform(0),
    mottleScale: uniform(300), surfaceWear: uniform(0), dust: uniform(0), overlay: uniform(0),
  };
  #shown: BeadMaterial | null = null;

  constructor() {
    const u = this.#u, table = this.#tableNode;
    const feature = wordField(BEAD_WORD.feature);
    const layer = int(wordField(BEAD_WORD.layer).min(u.layerCount.sub(1)));
    const speedRel = wordField(BEAD_WORD.speed).mul(SPEED_STEP_MMS).div(u.vRef).sub(1).clamp(-1, 1);
    const slot = int(wordField(BEAD_WORD.slot));
    const colour = textureLoad(table, ivec2(slot, int(COLOUR)));
    const plate = textureLoad(table, ivec2(slot, int(PLATE)));
    const row = slot.mul(int(ROWS_PER_SLOT)).add(int(LAYERS));
    const rough4 = textureLoad(table, ivec2(layer, row));
    const perLayer = textureLoad(table, ivec2(layer, row.add(int(1))));
    const flatten = perLayer.x, heat = perLayer.y, stretch = perLayer.z, mottleAmp = perLayer.w;
    const isPlate = step(positionLocal.z, PLATE_EPS);

    // Textured PEI imprint on the face printed onto the plate (as render.py): ~0.17 mm grain, satin.
    // Each octave fades out before it gets smaller than ~2 px; its slope spread turns into roughness.
    const grainPx = fwidth(positionLocal).length().mul(plate.w);
    const plateNormal = Fn(() => {
      const p = positionLocal.mul(plate.w);
      const g = mx_noise_vec3(p).mul(smoothstep(0.25, 0.5, grainPx).oneMinus())
        .add(mx_noise_vec3(p.mul(4)).mul(smoothstep(0.06, 0.12, grainPx).oneMinus().mul(0.4)));
      return normalize(vec3(0, 0, -1).add(vec3(g.x, g.y, 0).mul(plate.x.mul(0.35))));
    });

    // Motion level of detail: a 0.2 mm layer under ~3 px can't be resolved by one sample per frame,
    // and its +-69 deg profile normals beat against the pixel grid (moire) that TRAA then smears
    // (ghosting). While moving, the profile tilt is squashed toward the wall (walls: vertical spread;
    // skins / bridges: sideways spread).
    // At rest the same squash starts lower, under 1.5 px a layer: the still's samples share one offset per
    // frame, so a profile finer than that leaves a scaled copy of its stripes behind, which aliases into
    // wood-grain arcs however many samples land (measured: sigma 5 px still showed them).
    const layerPx = u.layerHeightM.div(fwidth(positionLocal).length().max(1e-9));
    const resting = mix(float(0.05), float(1), smoothstep(0.5, 1.5, layerPx));
    const moving = mix(float(0.05), float(1), smoothstep(1, 3, layerPx));
    const squash = mix(resting, moving.min(resting), this.motionAA);
    const motionNormal = Fn(() => {
      const n = normalLocal.normalize(), f = squash;
      const skin = step(0.5, feature);
      return mix(vec3(n.x, n.y, n.z.mul(f).mul(flatten)), vec3(n.x.mul(f), n.y.mul(f), n.z), skin).normalize();
    });
    // What the squash takes from the profile goes into the lobe, on top of the filament's own anisotropy.
    const spread = stretch.max(squash.oneMinus().div(0.95)).mul(isPlate.oneMinus());

    const tableRough = mix(mix(mix(rough4.x, rough4.y, step(0.5, feature)), rough4.z, step(1.5, feature)), rough4.w, step(2.5, feature));
    // mx_noise is centred on 0 with a peak-to-peak of about 2, so half of it is the doc's (noise01 - 0.5).
    const mottle = mx_noise_float(positionLocal.mul(u.mottleScale)).mul(0.5).mul(mottleAmp);
    const beadRough = tableRough.add(speedRel.mul(u.speedGain)).add(mottle).clamp(ROUGH_MIN, 1);
    const plateRough = mix(plate.y, plate.z, smoothstep(0.25, 0.5, grainPx));
    const smudge = mx_noise_float(positionLocal.mul(32)).mul(0.5).mul(1.05);
    const scuff = mx_noise_float(positionLocal.mul(180)).mul(0.5).mul(0.65);
    const wornRough = mix(beadRough, plateRough, isPlate).add(smudge.add(scuff).mul(u.surfaceWear)).clamp(ROUGH_MIN, 1);

    // Sparse matte micro-dust specks settled mostly on upward-facing surfaces (viewer +Y = Blender +Z).
    const dustDist = mx_worley_noise_float(positionLocal.mul(300));
    const dustShape = float(0.088).sub(dustDist).div(0.35 * 0.088).clamp(0, 1);
    const dustKeepLo = float(0.94).sub(u.dust.mul(0.16));
    const dustKeep = mx_noise_float(positionLocal.mul(110)).mul(0.5).add(0.5).sub(dustKeepLo).div(float(1).sub(dustKeepLo)).clamp(0, 1);
    const dustUp = normalWorld.y.sub(0.15).div(0.65).clamp(0, 1);
    const dustSettle = dustUp.pow2().mul(0.90).add(0.10);
    const dustActive = step(0.001, u.dust);
    const dustMask = dustShape.mul(dustKeep).mul(dustSettle).mul(float(0.45).add(u.dust.mul(0.45))).mul(dustActive).clamp(0, 1);

    // False colour: blue cool / slow, red warm / fast.
    const ramp = (x: Node<"float">) => mix(vec3(0.05, 0.25, 1), vec3(1, 0.2, 0.02), x.mul(0.5).add(0.5).clamp(0, 1));
    const overlay = mix(ramp(heat), ramp(speedRel), step(1.5, u.overlay)).mul(step(0.5, u.overlay)).mul(0.6);

    const m = this.material = new BeadNodeMaterial(mix(wornRough, float(0.92), dustMask), spread.mul(dustMask.oneMinus()));
    m.colorNode = mix(colour.rgb, vec3(0.48, 0.46, 0.42), dustMask.mul(0.85));
    m.iorNode = colour.a;
    m.normalNode = transformNormalToView(mix(motionNormal(), plateNormal(), isPlate));
    m.emissiveNode = overlay;
    // On the node: three reads material.envMapIntensity only for an envMap, never for an envNode.
    m.envNode = this.#env.mul(BAKE_GAIN);
    m.lightsNode = lights([]);
  }

  /** The studio bake the part reflects. */
  setEnvironment(texture: Texture): void {
    this.#env.value = texture;
  }

  update(section: BeadMaterial, mesh: BeadMesh): void {
    const u = this.#u;
    u.layerHeightM.value = mesh.layerHeightM;
    u.vRef.value = mesh.vRefMmS;
    if (section === this.#shown) return;
    this.#shown = section;
    u.speedGain.value = section.speedGain;
    u.mottleScale.value = section.mottleScale;
    u.surfaceWear.value = section.surfaceWear;
    u.dust.value = section.dust;
    u.overlay.value = section.overlay === "print" ? 0 : section.overlay === "heat" ? 1 : 2;
    this.#uploadTable(section.palette ?? [section]);
  }

  dispose(): void {
    this.#table.dispose();
    this.material.dispose();
  }

  #uploadTable(palette: readonly BeadMaterial[]): void {
    const { count } = palette[0].layers;
    const width = Math.max(count, palette.length), height = LAYERS + palette.length * ROWS_PER_SLOT;
    if (this.#table.image.width !== width || this.#table.image.height !== height) {
      this.#table.dispose();
      this.#table = emptyTable(width, height);
      this.#tableNode.value = this.#table;
    }
    const data = this.#table.image.data;
    if (!(data instanceof Float32Array)) throw new Error("the layer table is not float data");
    for (const [slot, material] of palette.entries()) {
      const { layers, plate } = material;
      data.set([...material.baseColor, material.ior], (COLOUR * width + slot) * 4);
      data.set([Number(plate.textured), plate.rough, plate.roughUnresolved, plate.grainPerM], (PLATE * width + slot) * 4);
      const row = LAYERS + slot * ROWS_PER_SLOT;
      data.set(layers.rough, row * width * 4);
      for (let k = 0; k < count; k++) {
        const at = ((row + 1) * width + k) * 4;
        data[at] = layers.flatten[k];
        data[at + 1] = layers.heat[k];
        data[at + 2] = material.anisotropy;
        data[at + 3] = material.mottleAmp;
      }
    }
    this.#table.needsUpdate = true;
    this.#u.layerCount.value = count;
  }
}

function emptyTable(width: number, height: number): DataTexture {
  const t = new DataTexture(new Float32Array(width * height * 4), width, height, RGBAFormat, FloatType);
  t.minFilter = t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
