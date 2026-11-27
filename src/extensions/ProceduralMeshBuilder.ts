import * as THREE from 'three';
import type {
  EntityGeometrySnapshot,
  MaterialOverride,
  PivotMode,
  ProceduralMeshPartSpec,
} from '../core/types';

export type GeometryAcquirer = (
  key: string,
  factory: () => THREE.BufferGeometry,
) => THREE.BufferGeometry;

export type MaterialAcquirer = (
  key: string,
  factory: () => THREE.Material,
) => THREE.Material;

const _objectLoader = new THREE.ObjectLoader();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();

/**
 * Generates procedural tileable grayscale CanvasTextures for micro-relief bump/roughness
 * without external image fetches (zero-404 guarantee).
 */
export function createProceduralGrainTexture(
  seed: number,
  contrast = 26,
  repeat = 2,
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    let s = (seed >>> 0) || 1;
    for (let i = 0; i < img.data.length; i += 4) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const v = 128 + (((s >>> 24) - 128) * contrast) / 128;
      const clamped = Math.max(0, Math.min(255, Math.round(v)));
      img.data[i] = clamped;
      img.data[i + 1] = clamped;
      img.data[i + 2] = clamped;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Captures a portable snapshot from any Three.js Object3D created by extension code
 * so placed project entities survive extension disabling, removal, and page reloads.
 */
export function captureSnapshotFromObject3D(
  object: THREE.Object3D,
  pivot: PivotMode = 'bottom-center',
): EntityGeometrySnapshot {
  object.updateMatrixWorld(true);
  _box.setFromObject(object);
  if (_box.isEmpty()) {
    _size.set(2, 2, 2);
  } else {
    _box.getSize(_size);
  }

  const footprint = {
    x: Math.max(0.25, Math.round(_size.x * 100) / 100),
    y: Math.max(0.25, Math.round(_size.y * 100) / 100),
    z: Math.max(0.25, Math.round(_size.z * 100) / 100),
  };

  let threeJson: Record<string, unknown> | undefined;
  try {
    threeJson = object.toJSON() as unknown as Record<string, unknown>;
  } catch {
    threeJson = undefined;
  }

  return {
    footprint,
    pivot,
    parts: [
      {
        kind: 'box',
        args: [footprint.x, footprint.y, footprint.z],
        position: { x: 0, y: footprint.y * 0.5, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        color: '#64748b',
        roughness: 0.7,
        metalness: 0.1,
      },
    ],
    threeJson,
  };
}

function createPartGeometry(spec: ProceduralMeshPartSpec): THREE.BufferGeometry {
  const a = spec.args;
  switch (spec.kind) {
    case 'cylinder':
      return new THREE.CylinderGeometry(
        a[0] ?? 0.5,
        a[1] ?? 0.5,
        a[2] ?? 1,
        Math.max(8, Math.round(a[3] ?? 16)),
      );
    case 'cone':
      return new THREE.ConeGeometry(
        a[0] ?? 0.5,
        a[1] ?? 1,
        Math.max(6, Math.round(a[2] ?? 14)),
      );
    case 'sphere':
      return new THREE.SphereGeometry(
        a[0] ?? 0.5,
        Math.max(10, Math.round(a[1] ?? 16)),
        Math.max(8, Math.round(a[2] ?? 12)),
      );
    case 'plane':
      return new THREE.PlaneGeometry(a[0] ?? 1, a[1] ?? 1);
    case 'torus':
      return new THREE.TorusGeometry(
        a[0] ?? 0.5,
        a[1] ?? 0.12,
        Math.max(8, Math.round(a[2] ?? 12)),
        Math.max(12, Math.round(a[3] ?? 24)),
      );
    case 'box':
    default:
      return new THREE.BoxGeometry(a[0] ?? 1, a[1] ?? 1, a[2] ?? 1);
  }
}

export function buildGroupFromPartSpecs(
  parts: ProceduralMeshPartSpec[],
  acquireGeometry: GeometryAcquirer,
  acquireMaterial: MaterialAcquirer,
  override?: MaterialOverride,
  keyPrefix = 'part',
): THREE.Group {
  const group = new THREE.Group();

  parts.forEach((part, index) => {
    const geoKey = `${keyPrefix}:geo:${part.kind}:${part.args.join(',')}`;
    const geometry = acquireGeometry(geoKey, () => createPartGeometry(part));

    const effectiveColor =
      index === 0 && override?.primaryColor
        ? override.primaryColor
        : index > 0 && override?.accentColor && !part.emissive && !part.transparent
          ? override.accentColor
          : part.color;

    const effectiveRoughness =
      override?.roughness !== undefined ? override.roughness : part.roughness;
    const effectiveMetalness =
      override?.metalness !== undefined ? override.metalness : part.metalness;
    const effectiveOpacity =
      override?.opacity !== undefined ? override.opacity : (part.opacity ?? 1);
    const isTransparent = Boolean(part.transparent) || effectiveOpacity < 0.99;

    const matKey = [
      keyPrefix,
      'mat',
      effectiveColor,
      effectiveRoughness.toFixed(2),
      effectiveMetalness.toFixed(2),
      part.emissive ?? 'none',
      (part.emissiveIntensity ?? 0).toFixed(2),
      isTransparent ? effectiveOpacity.toFixed(2) : 'opaque',
    ].join(':');

    const material = acquireMaterial(matKey, () => {
      return new THREE.MeshStandardMaterial({
        color: effectiveColor,
        roughness: effectiveRoughness,
        metalness: effectiveMetalness,
        emissive: part.emissive ? new THREE.Color(part.emissive) : new THREE.Color(0x000000),
        emissiveIntensity: part.emissiveIntensity ?? 0,
        transparent: isTransparent,
        opacity: effectiveOpacity,
      });
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.managedGeoKey = geoKey;
    mesh.userData.managedMatKey = matKey;
    mesh.position.set(part.position.x, part.position.y, part.position.z);
    mesh.rotation.set(part.rotation.x, part.rotation.y, part.rotation.z);
    mesh.scale.set(part.scale.x, part.scale.y, part.scale.z);
    mesh.castShadow = part.castShadow ?? true;
    mesh.receiveShadow = part.receiveShadow ?? true;
    group.add(mesh);
  });

  return group;
}

export function buildFallbackMeshFromSnapshot(
  snapshot: EntityGeometrySnapshot | undefined,
  acquireGeometry: GeometryAcquirer,
  acquireMaterial: MaterialAcquirer,
  override?: MaterialOverride,
): THREE.Object3D {
  if (snapshot?.threeJson) {
    try {
      const parsed = _objectLoader.parse(snapshot.threeJson);
      parsed.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      return parsed;
    } catch {
      // Fall through to parts fallback
    }
  }

  if (snapshot && snapshot.parts.length > 0) {
    return buildGroupFromPartSpecs(
      snapshot.parts,
      acquireGeometry,
      acquireMaterial,
      override,
      'fallback',
    );
  }

  const group = new THREE.Group();
  const geoKey = 'fallback:box:2,2,2';
  const matKey = 'fallback:missing-ext-mat';
  const geo = acquireGeometry(geoKey, () => new THREE.BoxGeometry(2, 2, 2));
  const mat = acquireMaterial(
    matKey,
    () =>
      new THREE.MeshStandardMaterial({
        color: override?.primaryColor ?? '#64748b',
        roughness: 0.75,
        metalness: 0.1,
      }),
  );
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.managedGeoKey = geoKey;
  mesh.userData.managedMatKey = matKey;
  mesh.position.y = 1;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}
