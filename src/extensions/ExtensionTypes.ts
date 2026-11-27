import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export type ExtensionFileKind = 'js' | 'json' | 'text';

export interface ExtensionFile {
  path: string;
  content: string;
  kind: ExtensionFileKind;
  updatedAt: number;
}

export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  entry: string;
}

export interface ExtensionVersionSnapshot {
  version: string;
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  savedAt: number;
}

export interface StoredExtension {
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  versions: ExtensionVersionSnapshot[];
  enabled: boolean;
  updatedAt: number;
}

/**
 * Minimal runtime host context passed into extension JavaScript.
 * Exposes native Three.js directly without proprietary world-building APIs.
 */
export interface NoveraRuntimeContext {
  readonly THREE: typeof THREE;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  readonly files: Readonly<Record<string, string>>;
  onUpdate: (callback: (delta: number, elapsed: number) => void) => () => void;
  onDispose: (callback: () => void) => void;
}

export type ExtensionStatus = 'installed' | 'active' | 'disabled' | 'error';

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  versions: ExtensionVersionSnapshot[];
  status: ExtensionStatus;
  errorMessage?: string;
  updatedAt: number;
}

export const NEW_EXTENSION_TEMPLATE = `// Native Three.js extension for NOVERA
// Available on runtime: { THREE, scene, camera, renderer, controls, files, onUpdate, onDispose }

export function activate({ THREE, scene, onUpdate, onDispose }) {
  const group = new THREE.Group();
  group.name = 'CustomStructure';

  const light = new THREE.DirectionalLight(0xffffff, 2.0);
  light.position.set(8, 14, 10);
  group.add(light);
  group.add(new THREE.AmbientLight(0x94a3b8, 0.5));

  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.4, metalness: 0.2 }),
  );
  mesh.position.y = 1;
  group.add(mesh);

  scene.add(group);

  onUpdate((delta) => {
    mesh.rotation.y += delta * 0.6;
  });

  // Optional cleanup when extension is stopped or reloaded:
  // onDispose(() => {
  //   scene.remove(group);
  // });
}
`;
