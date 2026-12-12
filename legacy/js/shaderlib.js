import * as THREE from 'three';

// Global uniforms shared by every patched material.
export const U = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector2(0.8, 0.35) },
  uWindStrength: { value: 0.6 },
  uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
  uCanopy: { value: Array.from({ length: 16 }, () => new THREE.Vector4(0, -1e5, 0, 1)) },
  uCanopyB: { value: Array.from({ length: 16 }, () => new THREE.Vector4(1, 0, 0, 0)) },
  uCanopyCount: { value: 0 },
  uCloudShift: { value: new THREE.Vector2() },
  uCloudCover: { value: 0.55 },
  uPlayer: { value: new THREE.Vector3() },
};

export const GLSL_NOISE = /* glsl */`
float h13(vec3 p){ p = fract(p*0.1031); p += dot(p, p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float h12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(h12(i),h12(i+vec2(1,0)),u.x), mix(h12(i+vec2(0,1)),h12(i+vec2(1,1)),u.x), u.y); }
float vnoise3(vec3 p){ vec3 i=floor(p), f=fract(p); vec3 u=f*f*(3.0-2.0*f);
  return mix(mix(mix(h13(i),h13(i+vec3(1,0,0)),u.x), mix(h13(i+vec3(0,1,0)),h13(i+vec3(1,1,0)),u.x),u.y),
             mix(mix(h13(i+vec3(0,0,1)),h13(i+vec3(1,0,1)),u.x), mix(h13(i+vec3(0,1,1)),h13(i+vec3(1,1,1)),u.x),u.y), u.z); }
float fbm(vec2 p){ float s=0.0,a=0.5; for(int i=0;i<5;i++){ s+=a*vnoise(p); p=p*2.03+vec2(17.1,9.3); a*=0.5;} return s; }
float fbm3(vec3 p){ float s=0.0,a=0.5; for(int i=0;i<4;i++){ s+=a*vnoise3(p); p=p*2.03+vec3(17.1,9.3,4.7); a*=0.5;} return s; }
`;

// Shadows from distant geometry the shadow map can't cover: tree canopies (dappled), trunks, clouds.
export const GLSL_FARSHADOW = /* glsl */`
uniform vec4 uCanopy[16]; uniform vec4 uCanopyB[16]; uniform int uCanopyCount;
uniform vec3 uSunDirW; uniform vec2 uCloudShift; uniform float uCloudCover; uniform float uTime;
float farShadow(vec3 wp){
  vec3 L = uSunDirW;
  float s = 1.0;
  for(int i=0;i<16;i++){
    if(i>=uCanopyCount) break;
    vec3 c = uCanopy[i].xyz; float rh = uCanopy[i].w; float rv = uCanopyB[i].x;
    vec3 sc = vec3(1.0/rh, 1.0/rv, 1.0/rh);
    vec3 o = (wp-c)*sc; vec3 d = L*sc;
    float a = dot(d,d), b = dot(o,d), cc = dot(o,o)-1.0;
    float disc = b*b - a*cc;
    if(disc>0.0){
      float sq = sqrt(disc);
      float t0 = (-b-sq)/a, t1 = (-b+sq)/a;
      if(t1>0.0){
        float th = (t1-max(t0,0.0))*sqrt(a);
        vec3 hp = wp + L*max(t0,0.0);
        float lf = vnoise3(hp*0.018)*0.45 + vnoise3(hp*0.06+uTime*0.05)*0.35 + vnoise3(hp*0.19)*0.2;
        float occ = smoothstep(0.25, 0.75, th*uCanopyB[i].y*0.6 + (lf-0.5)*1.6);
        s *= 1.0 - occ*0.94;
      }
    }
    float r = uCanopyB[i].z;
    if(r>0.0){
      vec2 o2 = wp.xz-c.xz; vec2 d2 = L.xz;
      float a2 = dot(d2,d2); float b2 = dot(o2,d2); float c2 = dot(o2,o2)-r*r;
      float disc2 = b2*b2-a2*c2;
      if(disc2>0.0 && a2>1e-6){
        float t = (-b2-sqrt(disc2))/a2;
        if(t>0.0){ float y = wp.y + L.y*t; if(y < c.y) s *= 0.06; }
      }
    }
  }
  vec2 cp = (wp.xz + L.xz/max(L.y,0.15)*2500.0)*0.00018 + uCloudShift;
  float cl = fbm(cp);
  s *= mix(1.0, 0.32, smoothstep(uCloudCover, uCloudCover+0.18, cl));
  return s;
}
`;

/**
 * Patch a MeshStandard/Physical material:
 *  opts.translucency: strength of backlit transmission (leaves, grass)
 *  opts.transTint: vec3 tint for transmitted light
 *  opts.vertex: { head, normal, position } GLSL for custom vertex displacement
 *  opts.frag: { head, color } GLSL for custom albedo
 *  opts.ao: GLSL expression for ambient occlusion (float)
 */
export function patchMaterial(mat, opts = {}) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U, opts.uniforms || {});
    let vs = shader.vertexShader, fs = shader.fragmentShader;
    vs = vs.replace('#include <common>', `#include <common>
      uniform float uTime; uniform vec2 uWind; uniform float uWindStrength; uniform vec3 uPlayer;
      varying vec3 vWorldPos;
      ${GLSL_NOISE}
      ${opts.vertex?.head || ''}`);
    if (opts.vertex?.normal) vs = vs.replace('#include <beginnormal_vertex>', opts.vertex.normal);
    if (opts.vertex?.position) vs = vs.replace('#include <begin_vertex>', opts.vertex.position);
    vs = vs.replace('#include <project_vertex>', `#include <project_vertex>
      { vec4 wpp = vec4(transformed,1.0);
        #ifdef USE_INSTANCING
        wpp = instanceMatrix * wpp;
        #endif
        vWorldPos = (modelMatrix*wpp).xyz; }`);
    fs = fs.replace('#include <common>', `#include <common>
      varying vec3 vWorldPos;
      ${GLSL_NOISE}
      ${GLSL_FARSHADOW}
      ${opts.frag?.head || ''}`);
    if (opts.frag?.color) fs = fs.replace('#include <color_fragment>', `#include <color_fragment>\n${opts.frag.color}`);
    if (opts.frag?.normal) fs = fs.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${opts.frag.normal}`);
    if (opts.frag?.rough) fs = fs.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${opts.frag.rough}`);
    const tr = opts.translucency || 0;
    const tint = opts.transTint || 'vec3(1.0,1.15,0.45)';
    fs = fs.replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
      float fShadowFar = farShadow(vWorldPos);
      #if ${tr > 0 ? 1 : 0}
      {
        float backLit = pow(saturate(-dot(geometryViewDir, directLight.direction)), 3.0);
        float wrapB = saturate(-dot(geometryNormal, directLight.direction)*0.6+0.4);
        reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * ${tint} * (backLit*2.2 + wrapB*0.35) * ${tr.toFixed(3)};
      }
      #endif`);
    fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      reflectedLight.directDiffuse *= fShadowFar; reflectedLight.directSpecular *= fShadowFar;
      ${opts.ao ? `{ float aoV = ${opts.ao}; reflectedLight.indirectDiffuse *= aoV; reflectedLight.indirectSpecular *= aoV; reflectedLight.directDiffuse *= mix(0.55,1.0,aoV); }` : ''}`);
    shader.vertexShader = vs; shader.fragmentShader = fs;
    if (opts.onShader) opts.onShader(shader);
  };
  mat.customProgramCacheKey = () => (opts.key || 'p') + (mat.uuid);
  return mat;
}

// Depth material sharing a custom vertex displacement (for shadow casting).
export function patchDepth(opts) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U, opts.uniforms || {});
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      uniform float uTime; uniform vec2 uWind; uniform float uWindStrength; uniform vec3 uPlayer;
      ${GLSL_NOISE}
      ${opts.vertex?.head || ''}`).replace('#include <begin_vertex>', opts.vertex.position);
  };
  m.customProgramCacheKey = () => 'd' + (opts.key || '') + m.uuid;
  return m;
}
