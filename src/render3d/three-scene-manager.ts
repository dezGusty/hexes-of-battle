import * as THREE from 'three';
import { Camera3DConfig } from './types';
import { Coords } from '../shared';
import {
  BattleLocationType,
  createOverviewDayStarrySkyboxTexture,
  createSkyboxMesh,
  getSkyboxThemeColors,
  normalizeBattleLocationType,
  updateSkyboxMeshTheme,
} from './decorations/battle-environment-3d';
import { WeatherSystem3D, WeatherType } from './decorations/weather-system-3d';
import {
  createEadorPostProcessing,
  EadorPostProcessingPipeline,
} from './post-processing';
import { ThreeRendererHost } from './three-renderer-host';
import {
  clampInternalResolutionScaling,
  DEFAULT_INTERNAL_RESOLUTION_SCALING,
  getScaledInternalResolution,
} from '../battle/settings';

export interface ThreeSceneManagerOptions {
  enableWeather?: boolean;
  internalResolutionScaling?: number;
  initialDistance?: number;
  initialPitch?: number;
  initialTarget?: { x: number; y: number; z: number };
}

export class ThreeSceneManager {
  public readonly scene: THREE.Scene = new THREE.Scene();
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public skyboxMesh!: THREE.Mesh;
  public readonly weatherSystem?: WeatherSystem3D;
  private skyboxTheme: BattleLocationType = BattleLocationType.FARM;

  private readonly host: ThreeRendererHost;
  private readonly ownsHost: boolean;
  public readonly canvas: HTMLCanvasElement;
  private containerElement: HTMLElement;

  // Camera Orbit / Navigation parameters
  private initialCameraTarget: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
  private cameraTarget: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
  private cameraDistance: number = 18.0;
  private cameraYaw: number = 0; // horizontal rotation in radians
  private cameraPitch: number = Math.PI * 0.32; // ~57 degrees pitch

  private cameraConfig: Camera3DConfig = {
    fov: 40,
    near: 0.1,
    far: 300,
    initialDistance: 18.0,
    minDistance: 4.5,
    maxDistance: 32.0,
    initialPitch: Math.PI * 0.32,
    minPitch: Math.PI * 0.08,
    maxPitch: Math.PI * 0.45,
  };

  // Lighting
  private dirLight!: THREE.DirectionalLight;
  private ambientLight!: THREE.AmbientLight;
  private hemiLight!: THREE.HemisphereLight;

  // Post-processing
  private postProcessing: EadorPostProcessingPipeline | null = null;
  private hasRealWebGL: boolean = false;
  private tiltShiftEnabled: boolean = true;

  // Display & internal resolution scaling
  private displayWidth: number = 1920;
  private displayHeight: number = 1080;
  private internalResolutionScaling: number = DEFAULT_INTERNAL_RESOLUTION_SCALING;

  // Raycasting
  private raycaster: THREE.Raycaster = new THREE.Raycaster();
  private mouseVec: THREE.Vector2 = new THREE.Vector2();

  constructor(
    container: HTMLElement,
    sharedHost?: ThreeRendererHost,
    options: ThreeSceneManagerOptions = {}
  ) {
    this.containerElement = container;
    if (sharedHost) {
      this.host = sharedHost;
      this.ownsHost = false;
    } else {
      this.host = new ThreeRendererHost(container);
      this.ownsHost = true;
    }

    this.canvas = this.host.canvas;
    this.renderer = this.host.renderer;
    this.hasRealWebGL = this.host.hasRealWebGL;

    const width = this.containerElement.clientWidth || 1920;
    const height = this.containerElement.clientHeight || 1080;
    this.displayWidth = width;
    this.displayHeight = height;
    this.internalResolutionScaling = clampInternalResolutionScaling(
      options.internalResolutionScaling ?? DEFAULT_INTERNAL_RESOLUTION_SCALING
    );
    const scaled = getScaledInternalResolution(
      width,
      height,
      this.internalResolutionScaling
    );

    this.camera = new THREE.PerspectiveCamera(
      this.cameraConfig.fov,
      width / Math.max(1, height),
      this.cameraConfig.near,
      this.cameraConfig.far
    );

    this.renderer.setSize(scaled.width, scaled.height, false);

    if (options.initialDistance !== undefined) {
      const clampedDistance = Math.max(
        this.cameraConfig.minDistance,
        Math.min(this.cameraConfig.maxDistance, options.initialDistance)
      );
      this.cameraConfig.initialDistance = clampedDistance;
      this.cameraDistance = clampedDistance;
    }
    if (options.initialPitch !== undefined) {
      const clampedPitch = Math.max(
        this.cameraConfig.minPitch,
        Math.min(this.cameraConfig.maxPitch, options.initialPitch)
      );
      this.cameraConfig.initialPitch = clampedPitch;
      this.cameraPitch = clampedPitch;
    }

    if (options.initialTarget) {
      this.initialCameraTarget.set(
        options.initialTarget.x,
        options.initialTarget.y,
        options.initialTarget.z
      );
      this.cameraTarget.copy(this.initialCameraTarget);
    }

    this.setupLighting();
    this.setupSkyBackground();
    if (options.enableWeather !== false) {
      this.weatherSystem = new WeatherSystem3D();
      this.setupWeatherSystem();
    }
    if (this.hasRealWebGL) {
      try {
        this.postProcessing = createEadorPostProcessing(
          this.renderer,
          this.scene,
          this.camera,
          scaled.width,
          scaled.height
        );
      } catch {
        this.postProcessing = null;
      }
    }
    this.updateCameraPosition();
  }

  private setupLighting(): void {
    // Ambient light - calibrated for rich, deep, pronounced shadow contrast
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.22);
    this.ambientLight.name = 'AmbientLight';
    this.scene.add(this.ambientLight);

    // Cool Hemisphere light (sky #8faadc vs ground #3b3228) to keep shadows from turning pure black
    this.hemiLight = new THREE.HemisphereLight(0x8faadc, 0x3b3228, 0.20);
    this.hemiLight.name = 'HemisphereLight';
    this.scene.add(this.hemiLight);

    // Warm Directional Sunlight (#ffe8c2) at a 45-degree isometric angle
    this.dirLight = new THREE.DirectionalLight(0xffe8c2, 2.35);
    this.dirLight.name = 'DirectionalLight';
    this.dirLight.position.set(-14, 20, -14);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.width = 2048;
    this.dirLight.shadow.mapSize.height = 2048;
    this.dirLight.shadow.camera.near = 0.5;
    this.dirLight.shadow.camera.far = 70;
    const shadowSize = 18;
    this.dirLight.shadow.camera.left = -shadowSize;
    this.dirLight.shadow.camera.right = shadowSize;
    this.dirLight.shadow.camera.top = shadowSize;
    this.dirLight.shadow.camera.bottom = -shadowSize;
    this.dirLight.shadow.bias = -0.0001;
    this.dirLight.shadow.normalBias = 0.02;
    this.dirLight.shadow.intensity = 0.7;
    this.configureShadowDepthFilter(this.dirLight);
    this.scene.add(this.dirLight);
  }

  /**
   * Ensures the shadow map depth texture uses NearestFilter for depth comparison sampling.
   * Linear filtering with depth comparison is implementation-defined in WebGL / OpenGL ES
   * and triggers console warnings on platforms like Firefox. PCFShadowMap provides multi-tap
   * dithering via 5 Vogel disk samples with interleaved gradient noise (IGN) regardless of texture filtering.
   */
  private configureShadowDepthFilter(light: THREE.DirectionalLight): void {
    let currentMap: THREE.WebGLRenderTarget | null = null;
    const enforceNearest = (depthTex: THREE.DepthTexture | null | undefined) => {
      if (!depthTex) return;
      Object.defineProperty(depthTex, 'minFilter', {
        get: () => THREE.NearestFilter,
        set: () => { },
        configurable: true,
      });
      Object.defineProperty(depthTex, 'magFilter', {
        get: () => THREE.NearestFilter,
        set: () => { },
        configurable: true,
      });
    };

    Object.defineProperty(light.shadow, 'map', {
      get() {
        return currentMap;
      },
      set(renderTarget: THREE.WebGLRenderTarget | null) {
        currentMap = renderTarget;
        if (renderTarget) {
          let currentDepthTex = renderTarget.depthTexture;
          enforceNearest(currentDepthTex);
          Object.defineProperty(renderTarget, 'depthTexture', {
            get() {
              return currentDepthTex;
            },
            set(val: THREE.DepthTexture | null) {
              currentDepthTex = val;
              enforceNearest(val);
            },
            configurable: true,
          });
        }
      },
      configurable: true,
      enumerable: true,
    });
  }

  private setupSkyBackground(): void {
    const theme = getSkyboxThemeColors(this.skyboxTheme);
    this.scene.fog = new THREE.FogExp2(theme.fogHex, theme.fogDensity);
    this.renderer.setClearColor(theme.horizonHex, 1.0);
    this.skyboxMesh = createSkyboxMesh(this.skyboxTheme, 120);
    this.scene.add(this.skyboxMesh);
  }

  private setupWeatherSystem(): void {
    if (!this.weatherSystem) return;
    this.scene.add(this.weatherSystem.group);
    this.weatherSystem.attachScene(
      this.scene,
      this.dirLight,
      this.ambientLight,
      this.hemiLight,
      this.renderer
    );
  }

  public setSkyboxTheme(locationType: BattleLocationType | string): void {
    const normalized = normalizeBattleLocationType(locationType, this.skyboxTheme);
    this.skyboxTheme = normalized;
    const theme = getSkyboxThemeColors(normalized);
    this.scene.fog = new THREE.FogExp2(theme.fogHex, theme.fogDensity);
    this.renderer.setClearColor(theme.horizonHex, 1.0);
    if (this.skyboxMesh) {
      this.skyboxMesh.visible = true;
      updateSkyboxMeshTheme(this.skyboxMesh, normalized);
    } else {
      this.skyboxMesh = createSkyboxMesh(normalized, 120);
      this.scene.add(this.skyboxMesh);
    }
    this.scene.background = null;
    this.weatherSystem?.setBaseEnvironment(theme.fogHex, theme.fogDensity, theme.horizonHex);
  }

  public setSolidBackgroundColor(colorHex: number, disableFog: boolean = true): void {
    this.scene.background = new THREE.Color(colorHex);
    this.renderer.setClearColor(colorHex, 1.0);
    if (this.skyboxMesh) {
      this.skyboxMesh.visible = false;
    }
    if (disableFog) {
      this.scene.fog = null;
    }
  }

  /**
   * Configures the skybox with a daytime upper hemisphere and a starry night lower hemisphere
   * for the global overview map.
   */
  public setOverviewDayStarrySkybox(): void {
    this.scene.background = null;
    this.scene.fog = new THREE.FogExp2(0x9cb8d4, 0.0035);
    this.renderer.setClearColor(0x090d1c, 1.0);
    if (!this.skyboxMesh) {
      this.skyboxMesh = createSkyboxMesh(this.skyboxTheme, 120);
      this.scene.add(this.skyboxMesh);
    }
    const mat = this.skyboxMesh.material as THREE.MeshBasicMaterial;
    mat.map = createOverviewDayStarrySkyboxTexture();
    mat.needsUpdate = true;
    this.skyboxMesh.visible = true;
    this.skyboxMesh.userData.isOverviewDayStarrySkybox = true;
  }

  public setWeather(weather: WeatherType): void {
    this.weatherSystem?.setWeather(weather);
  }

  public getWeather(): WeatherType {
    return this.weatherSystem?.getWeather() ?? WeatherType.NONE;
  }

  public getSkyboxTheme(): BattleLocationType {
    return this.skyboxTheme;
  }

  public getSkyboxMesh(): THREE.Mesh {
    return this.skyboxMesh;
  }

  public getCameraConfig(): Camera3DConfig {
    return this.cameraConfig;
  }

  public getCameraDistance(): number {
    return this.cameraDistance;
  }

  public setCameraDistance(distance: number): void {
    this.cameraDistance = Math.max(
      this.cameraConfig.minDistance,
      Math.min(this.cameraConfig.maxDistance, distance)
    );
    this.updateCameraPosition();
  }

  public getCameraYaw(): number {
    return this.cameraYaw;
  }

  public setCameraYaw(yaw: number): void {
    this.cameraYaw = yaw;
    this.updateCameraPosition();
  }

  public getCameraPitch(): number {
    return this.cameraPitch;
  }

  public setCameraPitch(pitch: number): void {
    this.cameraPitch = Math.max(
      this.cameraConfig.minPitch,
      Math.min(this.cameraConfig.maxPitch, pitch)
    );
    this.updateCameraPosition();
  }

  public getCameraTarget(): THREE.Vector3 {
    return this.cameraTarget;
  }

  public getDirLight(): THREE.DirectionalLight {
    return this.dirLight;
  }

  public getAmbientLight(): THREE.AmbientLight {
    return this.ambientLight;
  }

  public getHemiLight(): THREE.HemisphereLight {
    return this.hemiLight;
  }

  public getPostProcessing(): EadorPostProcessingPipeline | null {
    return this.postProcessing;
  }

  public setTiltShiftEnabled(enabled: boolean): void {
    this.tiltShiftEnabled = enabled;
    this.postProcessing?.setTiltShiftEnabled(enabled);
  }

  public isTiltShiftEnabled(): boolean {
    return this.tiltShiftEnabled;
  }

  public updateCameraPosition(): void {
    // Calculate spherical coordinates relative to target
    const x = this.cameraTarget.x + this.cameraDistance * Math.sin(this.cameraPitch) * Math.sin(this.cameraYaw);
    const y = this.cameraTarget.y + this.cameraDistance * Math.cos(this.cameraPitch);
    const z = this.cameraTarget.z + this.cameraDistance * Math.sin(this.cameraPitch) * Math.cos(this.cameraYaw);

    this.camera.position.set(x, y, z);
    this.camera.lookAt(this.cameraTarget);
    if (this.skyboxMesh) {
      this.skyboxMesh.position.set(this.cameraTarget.x, 0, this.cameraTarget.z);
    }
  }

  public rotateCamera(deltaYaw: number, deltaPitch: number = 0): void {
    this.cameraYaw += deltaYaw;
    this.cameraPitch = Math.max(
      this.cameraConfig.minPitch,
      Math.min(this.cameraConfig.maxPitch, this.cameraPitch + deltaPitch)
    );
    this.updateCameraPosition();
  }

  public zoomCamera(deltaDistance: number): void {
    this.cameraDistance = Math.max(
      this.cameraConfig.minDistance,
      Math.min(this.cameraConfig.maxDistance, this.cameraDistance + deltaDistance)
    );
    this.updateCameraPosition();
  }

  public setZoomLevel(normalized: number): void {
    const base = this.cameraConfig.initialDistance;
    this.cameraDistance = Math.max(
      this.cameraConfig.minDistance,
      Math.min(this.cameraConfig.maxDistance, base / Math.max(0.1, normalized))
    );
    this.updateCameraPosition();
  }

  public panCamera(deltaX: number, deltaZ: number): void {
    // Pan relative to camera facing angle
    const cos = Math.cos(this.cameraYaw);
    const sin = Math.sin(this.cameraYaw);

    const worldDx = deltaX * cos + deltaZ * sin;
    const worldDz = -deltaX * sin + deltaZ * cos;

    this.cameraTarget.x += worldDx;
    this.cameraTarget.z += worldDz;
    this.updateCameraPosition();
  }

  public setCameraTarget(target: THREE.Vector3, distance?: number): void {
    this.cameraTarget.copy(target);
    if (distance !== undefined) {
      this.cameraDistance = distance;
    }
    this.updateCameraPosition();
  }

  public resetCamera(): void {
    this.cameraTarget.copy(this.initialCameraTarget);
    this.cameraYaw = 0;
    this.cameraPitch = this.cameraConfig.initialPitch;
    this.cameraDistance = this.cameraConfig.initialDistance;
    this.updateCameraPosition();
  }

  /**
   * Raycasts from screen coordinates (pixels) to find intersected objects.
   */
  public raycastFromScreen(
    screenX: number,
    screenY: number,
    objects: THREE.Object3D[],
    recursive: boolean = true
  ): THREE.Intersection[] {
    const rect = this.canvas.getBoundingClientRect();
    this.mouseVec.x = ((screenX - rect.left) / rect.width) * 2 - 1;
    this.mouseVec.y = -((screenY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.mouseVec, this.camera);
    return this.raycaster.intersectObjects(objects, recursive);
  }

  /**
   * Projects a 3D world position to 2D screen coordinates.
   */
  public projectToScreen(worldPos: THREE.Vector3): Coords {
    const vector = worldPos.clone().project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((vector.x + 1) * 0.5) * rect.width + rect.left,
      y: ((-vector.y + 1) * 0.5) * rect.height + rect.top,
    };
  }

  public getInternalResolutionScaling(): number {
    return this.internalResolutionScaling;
  }

  public getInternalRenderSize(): { width: number; height: number } {
    return getScaledInternalResolution(
      this.displayWidth,
      this.displayHeight,
      this.internalResolutionScaling
    );
  }

  public setInternalResolutionScaling(scaling: number): void {
    const clamped = clampInternalResolutionScaling(scaling);
    if (this.internalResolutionScaling === clamped) {
      return;
    }
    this.internalResolutionScaling = clamped;
    if (this.containerElement.clientWidth > 0 && this.containerElement.clientHeight > 0) {
      this.displayWidth = this.containerElement.clientWidth;
      this.displayHeight = this.containerElement.clientHeight;
    }
    this.applyResolutionScaling();
  }

  private applyResolutionScaling(): void {
    const scaled = getScaledInternalResolution(
      this.displayWidth,
      this.displayHeight,
      this.internalResolutionScaling
    );
    this.camera.aspect = this.displayWidth / Math.max(1, this.displayHeight);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(scaled.width, scaled.height, false);
    this.postProcessing?.resize(scaled.width, scaled.height);
  }

  public resize(width: number, height: number): void {
    this.displayWidth = Math.max(1, width);
    this.displayHeight = Math.max(1, height);
    this.applyResolutionScaling();
  }

  public render(): void {
    if (this.postProcessing) {
      this.postProcessing.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    this.postProcessing?.dispose();
    this.postProcessing = null;
    this.weatherSystem?.dispose();
    if (this.skyboxMesh) {
      this.scene.remove(this.skyboxMesh);
      this.skyboxMesh.geometry?.dispose();
      (this.skyboxMesh.material as THREE.Material)?.dispose();
    }
    this.scene.clear();
    if (this.ownsHost) {
      this.host.dispose();
    }
  }
}
