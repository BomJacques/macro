import * as THREE from 'three/webgpu';
import { QUALITY } from './quality';

export async function createRenderer(canvasHost: HTMLElement) {
  const renderer = new THREE.WebGPURenderer({ antialias: false, reversedDepthBuffer: true, powerPreference: 'high-performance' } as any);
  renderer.setPixelRatio(QUALITY.pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.NeutralToneMapping;   // Khronos PBR Neutral: keeps flower yellows and leaf greens true (AgX pushed them to olive)
  renderer.toneMappingExposure = 0.85;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  canvasHost.appendChild(renderer.domElement);
  await renderer.init();
  const backend = (renderer.backend as any).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  return { renderer, backend };
}
