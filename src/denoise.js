// Guided (G-buffer) denoiser for the path-traced Render view — an edge-avoiding à-trous wavelet filter
// (Dammertz et al. 2010, as used by SVGF-style real-time denoisers):
//   1. raster G-buffer once per camera position: view normals + depth, and surface albedo (colour × texture)
//   2. firefly suppression on the raw path-traced radiance
//   3. demodulate (radiance ÷ albedo) so only *lighting* is filtered — textures stay sharp
//   4. 5 à-trous passes (step 1,2,4,8,16) weighted by normal, depth and luminance similarity
//   5. remodulate × albedo, tone-map, draw to screen
import * as THREE from '@hp/vendor/three.module.js';
import { FullScreenQuad } from '@hp/vendor/addons/postprocessing/Pass.js';

const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const LUM = 'float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }';

const fireflyMat = () => new THREE.ShaderMaterial({
  uniforms: { map: { value: null } }, vertexShader: VS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  fragmentShader: `uniform sampler2D map; varying vec2 vUv; ${LUM}
    void main() {
      vec2 px = 1.0 / vec2(textureSize(map, 0));
      // 5×5 neighbourhood: a pixel far brighter than its surroundings' mean is a firefly (also catches 2–3 px clusters)
      vec4 c = texture2D(map, vUv); float lc = lum(c.rgb), lsum = 0.0, mx = 0.0; vec3 sum = vec3(0.0);
      for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
        if (i == 0 && j == 0) continue;
        vec3 n = texture2D(map, vUv + vec2(float(i), float(j)) * px).rgb; float ln = lum(n);
        lsum += ln; sum += n; if (abs(i) <= 1 && abs(j) <= 1) mx = max(mx, ln);
      }
      float mean = lsum / 24.0;
      if (lc > mx * 1.5 + 0.015 || lc > mean * 3.0 + 0.03) c.rgb = sum / 24.0;
      gl_FragColor = c;
    }`,
});

const demodMat = () => new THREE.ShaderMaterial({
  uniforms: { tColor: { value: null }, tAlbedo: { value: null } }, vertexShader: VS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  fragmentShader: `uniform sampler2D tColor, tAlbedo; varying vec2 vUv;
    void main() { vec4 c = texture2D(tColor, vUv); vec3 a = max(texture2D(tAlbedo, vUv).rgb, vec3(0.08)); gl_FragColor = vec4(c.rgb / a, c.a); }`,
});

const atrousMat = () => new THREE.ShaderMaterial({
  uniforms: { tColor: { value: null }, tNormal: { value: null }, tDepth: { value: null }, stepSize: { value: 1 }, phiL: { value: 1 }, phiN: { value: 64 }, phiZ: { value: 0.02 }, cameraNear: { value: 0.1 }, cameraFar: { value: 1000 } },
  vertexShader: VS, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  fragmentShader: `#include <packing>
    uniform sampler2D tColor, tNormal, tDepth; uniform float stepSize, phiL, phiN, phiZ, cameraNear, cameraFar; varying vec2 vUv; ${LUM}
    float vz(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, cameraNear, cameraFar); }
    void main() {
      vec2 px = 1.0 / vec2(textureSize(tColor, 0));
      vec4 c = texture2D(tColor, vUv);
      if (texture2D(tDepth, vUv).x >= 0.99999) { gl_FragColor = c; return; }
      vec3 n0 = normalize(texture2D(tNormal, vUv).xyz * 2.0 - 1.0); float z0 = vz(vUv), l0 = lum(c.rgb);
      float k[3]; k[0] = 0.375; k[1] = 0.25; k[2] = 0.0625;
      vec3 sum = vec3(0.0); float wsum = 0.0;
      for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
        vec2 uv = vUv + vec2(float(i), float(j)) * stepSize * px;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 || texture2D(tDepth, uv).x >= 0.99999) continue;
        vec3 q = texture2D(tColor, uv).rgb;
        vec3 nq = normalize(texture2D(tNormal, uv).xyz * 2.0 - 1.0);
        float wn = pow(max(0.0, dot(n0, nq)), phiN);
        float wz = exp(-abs(z0 - vz(uv)) / (phiZ * z0 * stepSize + 1e-3));
        float lq = lum(q);
        float wl = exp(-abs(l0 - lq) / (phiL * 0.5 * (l0 + lq) + 0.01));
        float w = k[abs(i)] * k[abs(j)] * wn * wz * wl;
        sum += q * w; wsum += w;
      }
      gl_FragColor = vec4(wsum > 0.0 ? sum / wsum : c.rgb, c.a);
    }`,
});

const finalMat = () => new THREE.ShaderMaterial({
  uniforms: { tIllum: { value: null }, tAlbedo: { value: null }, tRaw: { value: null }, tDepth: { value: null }, tNormal: { value: null }, opacity: { value: 1 }, cameraNear: { value: 0.1 }, cameraFar: { value: 1000 } },
  vertexShader: VS, depthTest: false, depthWrite: false, transparent: true, toneMapped: true,
  fragmentShader: `#include <packing>
    uniform sampler2D tIllum, tAlbedo, tRaw, tDepth, tNormal; uniform float opacity, cameraNear, cameraFar; varying vec2 vUv;
    float vz(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, cameraNear, cameraFar); }
    void main() {
      bool bg = texture2D(tDepth, vUv).x >= 0.99999;
      vec3 col = bg ? texture2D(tRaw, vUv).rgb : texture2D(tIllum, vUv).rgb * max(texture2D(tAlbedo, vUv).rgb, vec3(0.08));
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.a = opacity;
    }`,
});

export class GuidedDenoiser {
  constructor() {
    const rt = (opts = {}) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, ...opts });
    this.gNormal = rt({ depthBuffer: true, depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType) });
    this.gAlbedo = rt({ depthBuffer: true, samples: 4 }); // MSAA so edges match the path tracer's anti-aliased edges
    this.ff = rt(); this.a = rt(); this.b = rt();
    this.q = { ff: new FullScreenQuad(fireflyMat()), demod: new FullScreenQuad(demodMat()), atrous: new FullScreenQuad(atrousMat()), final: new FullScreenQuad(finalMat()) };
    this.normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
    this.albedoCache = new Map();
    this.iterations = 5;
    this.dirty = true;
  }

  _albedoFor(m) {
    if (!m) return null;
    let a = this.albedoCache.get(m);
    if (!a) {
      const glass = m.transmission > 0 || (m.transparent && m.opacity < 0.6);
      a = new THREE.MeshBasicMaterial({ color: glass ? 0xffffff : (m.color || new THREE.Color(1, 1, 1)), map: glass ? null : (m.map || null), side: m.side, alphaTest: m.alphaTest || 0, toneMapped: false });
      this.albedoCache.set(m, a);
    }
    return a;
  }

  setSize(w, h) {
    for (const t of [this.gNormal, this.gAlbedo, this.ff, this.a, this.b]) if (t.width !== w || t.height !== h) { t.setSize(w, h); this.dirty = true; }
  }

  /** raster normals/depth and albedo for the current camera (call when the view changes) */
  updateGBuffer(renderer, scene, camera) {
    const bg = scene.background, ov = scene.overrideMaterial, cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), prev = renderer.getRenderTarget(), ac = renderer.autoClear;
    const sm = renderer.shadowMap.enabled;
    scene.background = null; renderer.shadowMap.enabled = false; renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    scene.overrideMaterial = this.normalMat;
    renderer.setRenderTarget(this.gNormal); renderer.render(scene, camera);
    scene.overrideMaterial = null;
    const swapped = [];
    scene.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const orig = o.material;
      o.material = Array.isArray(orig) ? orig.map((m) => this._albedoFor(m)) : this._albedoFor(orig);
      swapped.push([o, orig]);
    });
    renderer.setRenderTarget(this.gAlbedo); renderer.render(scene, camera);
    for (const [o, m] of swapped) o.material = m;
    scene.background = bg; scene.overrideMaterial = ov; renderer.shadowMap.enabled = sm; renderer.autoClear = ac;
    renderer.setClearColor(cc, ca); renderer.setRenderTarget(prev);
    const u = this.q.atrous.material.uniforms; u.cameraNear.value = camera.near; u.cameraFar.value = camera.far;
    this.dirty = false;
  }

  /** filter the path tracer's accumulated radiance texture and draw it to the canvas */
  render(renderer, srcTex, { samples = 1, opacity = 1, blending = THREE.NormalBlending } = {}) {
    const prev = renderer.getRenderTarget(), ac = renderer.autoClear;
    renderer.autoClear = false;
    const draw = (quad, target) => { renderer.setRenderTarget(target); quad.render(renderer); };
    this.q.ff.material.uniforms.map.value = srcTex; draw(this.q.ff, this.ff);
    const dm = this.q.demod.material.uniforms; dm.tColor.value = this.ff.texture; dm.tAlbedo.value = this.gAlbedo.texture; draw(this.q.demod, this.a);
    const u = this.q.atrous.material.uniforms;
    u.tNormal.value = this.gNormal.texture; u.tDepth.value = this.gNormal.depthTexture;
    // luminance tolerance shrinks as noise falls (∝ 1/√spp); more samples → less smoothing
    u.phiL.value = Math.min(1.6, Math.max(0.18, 9 / Math.sqrt(Math.max(1, samples))));
    let src = this.a, dst = this.b;
    for (let i = 0; i < this.iterations; i++) {
      u.tColor.value = src.texture; u.stepSize.value = 1 << i; draw(this.q.atrous, dst);
      [src, dst] = [dst, src];
    }
    const f = this.q.final.material; f.uniforms.tIllum.value = src.texture; f.uniforms.tAlbedo.value = this.gAlbedo.texture; f.uniforms.tRaw.value = this.ff.texture; f.uniforms.tDepth.value = this.gNormal.depthTexture; f.uniforms.tNormal.value = this.gNormal.texture; f.uniforms.cameraNear.value = u.cameraNear.value; f.uniforms.cameraFar.value = u.cameraFar.value;
    f.uniforms.opacity.value = opacity; f.blending = blending;
    renderer.setRenderTarget(prev); this.q.final.render(renderer);
    renderer.autoClear = ac;
  }
}
