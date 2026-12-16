// Sky, sun, ambient light, fog and the day/night cycle.
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { clamp, lerp, smoothstep } from './util';

export class Environment {
  sky: Sky;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  fog: THREE.FogExp2;
  /** 0..24 */
  hour = 18.4;
  /** game hours per real second */
  speed = 1 / 60;
  night = 0;
  sunDir = new THREE.Vector3();
  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envTimer = 0;
  private lastEnvHour = -99;
  private stars: THREE.Points;
  private moon: THREE.Mesh;
  private target = new THREE.Object3D();
  /** materials that get the env map explicitly (stronger reflections than the scene default) */
  reflective: { mat: THREE.MeshStandardMaterial; k: number }[] = [];
  envTexture: THREE.Texture | null = null;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer) {
    this.sky = new Sky();
    this.sky.scale.setScalar(9000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 6;
    u.rayleigh.value = 1.6;
    u.mieCoefficient.value = 0.006;
    u.mieDirectionalG.value = 0.86;
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    const s = this.sun.shadow;
    // 2048 px over 220 m (~11 cm per texel): a quarter of the fill cost of 4096, same look once PCF-blurred
    this.setShadowQuality(2048, 110);
    const cam = s.camera as THREE.OrthographicCamera;
    cam.near = 10;
    cam.far = 900;
    // layer 1 holds shadow-only proxies (one merged mesh per car)
    cam.layers.enable(1);
    s.bias = -0.0004;
    s.normalBias = 0.6;
    scene.add(this.sun);
    scene.add(this.target);
    this.sun.target = this.target;

    this.hemi = new THREE.HemisphereLight(0xbcd2ff, 0x5a5048, 0.9);
    scene.add(this.hemi);

    this.fog = new THREE.FogExp2(0xc9d3dc, 0.0009);
    scene.fog = this.fog;

    this.pmrem = new THREE.PMREMGenerator(renderer);
    const sky2 = new Sky();
    sky2.scale.setScalar(9000);
    sky2.material = this.sky.material;
    this.envScene.add(sky2);

    // stars
    const n = 2500;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 0.95);
      pos[i * 3] = Math.sin(ph) * Math.cos(th) * 5000;
      pos[i * 3 + 1] = Math.cos(ph) * 5000;
      pos[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * 5000;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.stars.frustumCulled = false;
    scene.add(this.stars);
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(90, 24, 16), new THREE.MeshBasicMaterial({ color: 0xf3f0e4, fog: false, transparent: true, opacity: 0 }));
    scene.add(this.moon);
  }

  private shadowExtent = 140;
  /** Shadow map resolution and half-size of the area around the player that gets shadows. */
  setShadowQuality(size: number, extent: number) {
    const s = this.sun.shadow;
    const cam = s.camera as THREE.OrthographicCamera;
    this.shadowExtent = extent;
    cam.left = cam.bottom = -extent;
    cam.right = cam.top = extent;
    cam.updateProjectionMatrix();
    if (s.mapSize.x !== size) {
      s.mapSize.set(size, size);
      s.map?.dispose();
      s.map = null;
    }
  }

  /** k: 0 day .. 1 full night */
  update(dt: number, focus: THREE.Vector3) {
    this.hour = (this.hour + dt * this.speed + 24) % 24;
    const h = this.hour;
    // sun path: rises 6h in the east (+x), sets 21h in the west; south (+z) at noon
    const t = ((h - 6) / 15) * Math.PI; // 0 at sunrise, PI at sunset
    const elev = Math.sin(t) * 0.95 - 0.05;
    const az = t;
    this.sunDir.set(Math.cos(az), elev, Math.sin(az) * 0.55 + 0.25).normalize();
    if (h < 5 || h > 22) this.sunDir.set(0.3, -0.4, 0.4).normalize();
    const sunUp = smoothstep(-0.08, 0.12, this.sunDir.y);
    this.night = 1 - sunUp;
    const golden = smoothstep(0.45, 0.04, this.sunDir.y) * sunUp;

    const u = this.sky.material.uniforms;
    u.sunPosition.value.copy(this.sunDir);
    u.rayleigh.value = lerp(1.2, 3.2, golden);
    u.turbidity.value = lerp(5, 9, golden);

    // sun light
    const warm = new THREE.Color().setHSL(lerp(0.12, 0.06, golden), lerp(0.25, 0.85, golden), lerp(0.98, 0.72, golden));
    this.sun.color.copy(warm);
    this.sun.intensity = lerp(0, 3.4, sunUp) * lerp(1, 0.75, golden);
    // moonlight takes over at night
    const moonK = this.night;
    if (moonK > 0.5) {
      this.sun.color.setRGB(0.55, 0.65, 0.95);
      this.sun.intensity = 0.35 * moonK;
    }
    const lightDir = moonK > 0.5 ? new THREE.Vector3(-0.4, 0.75, -0.3).normalize() : this.sunDir;
    this.sun.position.copy(focus).addScaledVector(lightDir, 400);
    // snap to shadow texels to avoid swimming
    const texel = (this.shadowExtent * 2) / this.sun.shadow.mapSize.x;
    this.sun.position.x = Math.round(this.sun.position.x / texel) * texel;
    this.sun.position.z = Math.round(this.sun.position.z / texel) * texel;
    this.target.position.copy(this.sun.position).addScaledVector(lightDir, -400);
    this.target.updateMatrixWorld();

    this.hemi.intensity = lerp(0.12, 0.9, sunUp);
    this.hemi.color.setRGB(lerp(0.25, 0.74, sunUp), lerp(0.3, 0.82, sunUp), lerp(0.55, 1, sunUp));
    this.hemi.groundColor.setRGB(lerp(0.12, 0.35, sunUp) + golden * 0.1, lerp(0.1, 0.31, sunUp), lerp(0.1, 0.28, sunUp));

    // fog
    const dayFog = new THREE.Color(0xc4d0db).lerp(new THREE.Color(0xe9b68e), golden * 0.8);
    const nightFog = new THREE.Color(0x0d1220);
    this.fog.color.copy(dayFog).lerp(nightFog, this.night);
    this.fog.density = lerp(0.00085, 0.0014, this.night);

    const so = clamp((this.night - 0.5) * 2, 0, 1);
    (this.stars.material as THREE.PointsMaterial).opacity = so;
    this.stars.visible = so > 0;
    this.stars.position.copy(focus);
    const mm = this.moon.material as THREE.MeshBasicMaterial;
    mm.opacity = clamp((this.night - 0.3) * 2, 0, 1);
    this.moon.visible = mm.opacity > 0;
    this.moon.position.copy(focus).add(new THREE.Vector3(-0.4, 0.75, -0.3).normalize().multiplyScalar(4200));
    this.sky.position.copy(focus);

    this.renderer.toneMappingExposure = lerp(0.62, 0.42, golden) * lerp(1, 0.9, this.night) + this.night * 0.0;

    // regenerate env map when the light changed noticeably
    this.envTimer -= dt;
    if (this.envTimer <= 0 && Math.abs(this.hour - this.lastEnvHour) > 0.15) {
      this.envTimer = 2;
      this.lastEnvHour = this.hour;
      this.envRT?.dispose();
      this.envRT = this.pmrem.fromScene(this.envScene as unknown as THREE.Scene, 0, 1, 20000);
      this.scene.environment = this.envRT.texture;
      this.envTexture = this.envRT.texture;
      // the Preetham sky is very bright in linear units: keep the ambient reflection subtle
      this.scene.environmentIntensity = lerp(0.6, 0.06, sunUp);
      for (const r of this.reflective) {
        r.mat.envMap = this.envRT.texture;
        r.mat.envMapIntensity = r.k * lerp(4, 1, sunUp);
        r.mat.needsUpdate = true;
      }
    }
    // bloom: the sky is HDR by day, only lamps/windows should bloom at night
    this.bloomThreshold = lerp(8.0, 0.8, this.night);
    this.bloomStrength = lerp(0.12, 0.5, this.night);
    return this.night;
  }
  bloomThreshold = 3;
  bloomStrength = 0.25;
}
