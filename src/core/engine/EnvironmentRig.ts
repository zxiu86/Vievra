import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Sky } from 'three/addons/objects/Sky.js';
import type { EnvironmentConfig } from '../types';

const _sunDir = new THREE.Vector3();

/**
 * Core-owned global lighting, sky, environment reflection, and fog rig.
 *
 * Architectural guarantee:
 * - In an empty default project (`config.enabled === false`), it provides only
 *   minimal neutral studio illumination + RoomEnvironment IBL so placed objects
 *   are legible without imposing any predefined world sky or terrain.
 * - Extensions configure/mutate EnvironmentConfig via the Core API rather than
 *   creating competing global renderers or replacing global lights.
 */
export class EnvironmentRig {
  readonly sunLight: THREE.DirectionalLight;
  readonly fillLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly skyDome: Sky;

  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private isSoftwareGl: boolean;
  private envTexture: THREE.Texture | null = null;
  private currentConfig: EnvironmentConfig | null = null;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.isSoftwareGl = isSoftwareGl;

    // Generate RoomEnvironment IBL once for crisp PBR metals and glass
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envTexture = pmremGenerator.fromScene(roomEnv, 0.04).texture;
    this.scene.environment = this.envTexture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // Global directional sun (warm key light)
    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 1.8);
    this.sunLight.position.set(45, 70, 35);
    this.sunLight.castShadow = !isSoftwareGl;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 260;
    const d = 80;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.02;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle cool rim/fill light (never shadow-casting)
    this.fillLight = new THREE.DirectionalLight(0xa8c6f0, 0.45);
    this.fillLight.position.set(-40, 28, -35);
    this.scene.add(this.fillLight);

    // Hemisphere sky/ground fill
    this.hemiLight = new THREE.HemisphereLight(0x8fb4dc, 0x252932, 0.55);
    this.scene.add(this.hemiLight);

    // Procedural Sky dome (hidden unless skyDomeEnabled is true)
    this.skyDome = new Sky();
    this.skyDome.scale.setScalar(10000);
    this.skyDome.visible = false;
    const uniforms = this.skyDome.material.uniforms;
    uniforms['turbidity'].value = 1.6;
    uniforms['rayleigh'].value = 1.05;
    uniforms['mieCoefficient'].value = 0.002;
    uniforms['mieDirectionalG'].value = 0.76;
    uniforms['cloudCoverage'].value = 0.2;
    uniforms['cloudDensity'].value = 0.22;
    this.scene.add(this.skyDome);
  }

  apply(config: EnvironmentConfig): void {
    this.currentConfig = { ...config };

    // Sun position from elevation & azimuth
    const phi = THREE.MathUtils.degToRad(90 - config.sunElevation);
    const theta = THREE.MathUtils.degToRad(config.sunAzimuth);
    _sunDir.setFromSphericalCoords(1, phi, theta);

    this.sunLight.position.copy(_sunDir).multiplyScalar(110);
    this.sunLight.visible = config.sunEnabled;
    this.sunLight.intensity = config.sunIntensity;
    this.sunLight.color.set(config.sunColor);
    this.sunLight.castShadow = !this.isSoftwareGl && config.shadowsEnabled && config.sunElevation > 0;

    this.hemiLight.intensity = config.hemiIntensity;
    this.hemiLight.color.set(config.skyColor);
    this.hemiLight.groundColor.set(config.groundColor);

    this.renderer.toneMappingExposure = config.exposure;

    if (config.skyDomeEnabled) {
      this.skyDome.visible = true;
      this.skyDome.material.uniforms['sunPosition'].value.copy(_sunDir);
      this.scene.background = null;
    } else {
      this.skyDome.visible = false;
      this.scene.background = new THREE.Color(config.backgroundColor);
    }

    if (config.fogEnabled) {
      this.scene.fog = new THREE.FogExp2(config.fogColor, config.fogDensity);
    } else {
      this.scene.fog = null;
    }
  }

  /**
   * Re-centers directional shadow frustum around the camera target so shadows
   * stay crisp even when the creator builds miles from world origin.
   */
  updateShadowFocus(targetX: number, targetZ: number): void {
    this.sunLight.target.position.set(targetX, 0, targetZ);
    if (this.currentConfig) {
      const phi = THREE.MathUtils.degToRad(90 - this.currentConfig.sunElevation);
      const theta = THREE.MathUtils.degToRad(this.currentConfig.sunAzimuth);
      _sunDir.setFromSphericalCoords(1, phi, theta);
      this.sunLight.position.set(
        targetX + _sunDir.x * 110,
        _sunDir.y * 110,
        targetZ + _sunDir.z * 110,
      );
    }
  }

  dispose(): void {
    this.envTexture?.dispose();
    this.envTexture = null;
    this.skyDome.geometry.dispose();
    (this.skyDome.material as THREE.Material).dispose();
  }
}
