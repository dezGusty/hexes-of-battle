import * as THREE from 'three';
import { getTeamColorHex } from '../units/unit-mesh-builder';
import { getWindThresholds } from './wind-system';

export interface RetreatFlagUserData {
  isRetreatFlagCloth: boolean;
  originalPositions: Float32Array;
  length: number;
  height: number;
  phaseOffset: number;
  windDirection?: THREE.Vector3;
  bannerName?: string;
  windAngleRad?: number;
  windStrength?: number;
}

/**
 * Coordinate mapping of all 64 banner frames in public/bannersspritesheet.json
 * Meta image is public/banners.png (528 x 528 pixels).
 * Each banner frame is 64 x 64 pixels arranged in four 4x4 quadrants (8x8 total):
 *  - banner1..16:  top-left 4x4 quadrant (original 16 banners)
 *  - banner17..32: top-right 4x4 quadrant (banner17 = neutral gray banner)
 *  - banner33..48: bottom-left 4x4 quadrant
 *  - banner49..64: bottom-right 4x4 quadrant
 */
function buildBannerFrames(): Record<string, { x: number; y: number; w: number; h: number }> {
  const frames: Record<string, { x: number; y: number; w: number; h: number }> = {};
  const quadrants: Array<[number, number]> = [
    [0, 0],
    [4, 0],
    [0, 4],
    [4, 4],
  ];
  let idx = 1;
  for (const [qx, qy] of quadrants) {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        frames[`banner${idx}.png`] = {
          x: 1 + (qx + c) * 66,
          y: 1 + (qy + r) * 66,
          w: 64,
          h: 64,
        };
        idx++;
      }
    }
  }
  return frames;
}

export const BANNER_FRAMES: Record<string, { x: number; y: number; w: number; h: number }> =
  buildBannerFrames();

export const BANNERS_ATLAS_SIZE = { w: 528, h: 528 };

export const DEFAULT_PLAYER_BANNERS = {
  player1: 'banner1.png',
  player2: 'banner2.png',
};

let currentPlayerBanners: { player1: string; player2: string; [key: string]: string } = {
  ...DEFAULT_PLAYER_BANNERS,
};

let sharedBannersTexture: THREE.Texture | null = null;

/**
 * Configures army banners from combat_config.json or runtime objects.
 * Supports:
 * - player1Banner: "banner1.png"
 * - player2Banner: "banner2.png"
 * - playerBanners: { player1: "...", player2: "...", "0": "...", "1": "..." }
 */
export function configurePlayerBanners(config?: any): void {
  if (!config || typeof config !== 'object') return;

  const p1 =
    config.player1Banner ??
    config.player_1_banner ??
    config.p1Banner ??
    config.playerBanners?.player1 ??
    config.playerBanners?.['0'] ??
    config.playerBanners?.p1;

  const p2 =
    config.player2Banner ??
    config.player_2_banner ??
    config.p2Banner ??
    config.playerBanners?.player2 ??
    config.playerBanners?.['1'] ??
    config.playerBanners?.p2;

  if (p1 !== undefined && typeof p1 === 'string' && p1.length > 0) {
    currentPlayerBanners.player1 = p1;
  }
  if (p2 !== undefined && typeof p2 === 'string' && p2.length > 0) {
    currentPlayerBanners.player2 = p2;
  }

  if (config.playerBanners && typeof config.playerBanners === 'object') {
    for (const [key, val] of Object.entries(config.playerBanners)) {
      if (typeof val === 'string' && val.length > 0) {
        currentPlayerBanners[key] = val;
      }
    }
  }
}

export function resetPlayerBannersToDefault(): void {
  currentPlayerBanners = { ...DEFAULT_PLAYER_BANNERS };
}

export function getPlayerBanner(armyIndex: number, config?: any): string {
  if (config) {
    if (armyIndex === 0) {
      const b =
        config.player1Banner ??
        config.player_1_banner ??
        config.p1Banner ??
        config.playerBanners?.player1 ??
        config.playerBanners?.['0'] ??
        config.playerBanners?.p1;
      if (b) return b;
    } else if (armyIndex === 1) {
      const b =
        config.player2Banner ??
        config.player_2_banner ??
        config.p2Banner ??
        config.playerBanners?.player2 ??
        config.playerBanners?.['1'] ??
        config.playerBanners?.p2;
      if (b) return b;
    } else if (config.playerBanners?.[armyIndex]) {
      return config.playerBanners[armyIndex];
    }
  }

  if (armyIndex === 0) return currentPlayerBanners.player1 ?? 'banner1.png';
  if (armyIndex === 1) return currentPlayerBanners.player2 ?? 'banner2.png';
  return currentPlayerBanners[armyIndex] ?? `banner${(armyIndex % 16) + 1}.png`;
}

function tryLoadInitialPlayerBannersFromDisk(): void {
  try {
    const proc = (globalThis as any).process;
    if (proc?.versions?.node) {
      const req = (globalThis as any).require;
      if (typeof req === 'function') {
        const fs = req('fs');
        const path = req('path');
        const p = path.resolve(proc.cwd(), 'public/combat_config.json');
        if (fs.existsSync(p)) {
          const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
          if (raw.player1Banner || raw.player2Banner || raw.playerBanners) {
            configurePlayerBanners(raw);
          }
        }
      }
    }
  } catch {
    // Ignore in browser or when bundler treeshakes
  }
}
tryLoadInitialPlayerBannersFromDisk();

const sharedBannersTextureListeners = new Set<(texture: THREE.Texture | null) => void>();

export function onSharedBannersTextureChange(
  listener: (texture: THREE.Texture | null) => void
): () => void {
  sharedBannersTextureListeners.add(listener);
  return () => sharedBannersTextureListeners.delete(listener);
}

export function setSharedBannersTexture(texture: THREE.Texture | null): void {
  sharedBannersTexture = texture;
  sharedBannersTextureListeners.forEach((listener) => listener(texture));
}

export function getSharedBannersTexture(): THREE.Texture | null {
  return sharedBannersTexture;
}

export const BANNERS_ATLAS_URL = 'banners.png?v=528';

/**
 * Initializes the shared Three.js banners atlas texture directly from PixiJS's
 * already-loaded `bannersSheet`, converting ImageBitmap to an offscreen canvas
 * so WebGL honors `flipY = true` consistently with `getBannerAtlasUvTransform()`.
 */
export function initSharedBannersTextureFromPixi(bannersSheet?: any): THREE.Texture | null {
  const rawResource =
    bannersSheet?.textureSource?.source ??
    bannersSheet?.textureSource?.resource;
  if (
    !rawResource ||
    !(
      rawResource instanceof HTMLImageElement ||
      rawResource instanceof HTMLCanvasElement ||
      (typeof ImageBitmap !== 'undefined' && rawResource instanceof ImageBitmap)
    )
  ) {
    return null;
  }

  let textureSource: HTMLImageElement | HTMLCanvasElement | ImageBitmap = rawResource;
  if (
    typeof ImageBitmap !== 'undefined' &&
    rawResource instanceof ImageBitmap &&
    typeof document !== 'undefined'
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = rawResource.width;
    canvas.height = rawResource.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(rawResource, 0, 0);
      textureSource = canvas;
    }
  }

  const bannersTex = new THREE.Texture(textureSource as any);
  bannersTex.colorSpace = THREE.SRGBColorSpace;
  bannersTex.minFilter = THREE.LinearFilter;
  bannersTex.magFilter = THREE.LinearFilter;
  bannersTex.generateMipmaps = false;
  bannersTex.needsUpdate = true;
  setSharedBannersTexture(bannersTex);
  return bannersTex;
}

export function loadSharedBannersTexture(): THREE.Texture | null {
  if (sharedBannersTexture) return sharedBannersTexture;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const loader = new THREE.TextureLoader();
  const tex = loader.load(BANNERS_ATLAS_URL, (loaded) => {
    loaded.colorSpace = THREE.SRGBColorSpace;
    loaded.minFilter = THREE.LinearFilter;
    loaded.magFilter = THREE.LinearFilter;
    loaded.generateMipmaps = false;
    loaded.needsUpdate = true;
  });
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  setSharedBannersTexture(tex);
  return tex;
}

export function getBannerAtlasUvTransform(bannerName: string): {
  repeatX: number;
  repeatY: number;
  offsetX: number;
  offsetY: number;
} {
  const frame = BANNER_FRAMES[bannerName] || BANNER_FRAMES['banner1.png'];
  return {
    repeatX: frame.w / BANNERS_ATLAS_SIZE.w,
    repeatY: frame.h / BANNERS_ATLAS_SIZE.h,
    offsetX: frame.x / BANNERS_ATLAS_SIZE.w,
    offsetY: (BANNERS_ATLAS_SIZE.h - frame.y - frame.h) / BANNERS_ATLAS_SIZE.h,
  };
}

/**
 * Creates a sub-texture cropped to the specified banner frame within the 264x264 atlas.
 */
export function createBannerSubTexture(atlasTexture: THREE.Texture, bannerName: string): THREE.Texture {
  const frame = BANNER_FRAMES[bannerName] || BANNER_FRAMES['banner1.png'];
  const tex = atlasTexture.clone();
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  // Three.js UV: (0,0) is bottom-left, (1,1) is top-right
  const rx = frame.w / BANNERS_ATLAS_SIZE.w;
  const ry = frame.h / BANNERS_ATLAS_SIZE.h;
  const ox = frame.x / BANNERS_ATLAS_SIZE.w;
  const oy = (BANNERS_ATLAS_SIZE.h - frame.y - frame.h) / BANNERS_ATLAS_SIZE.h;
  tex.repeat.set(rx, ry);
  tex.offset.set(ox, oy);
  tex.updateMatrix();
  tex.needsUpdate = true;
  tex.name = bannerName;
  tex.userData = { ...tex.userData, isSharedBannerAtlas: true };
  return tex;
}

export function createBannerTextureForName(bannerName?: string): THREE.Texture | null {
  if (!bannerName) return null;
  const atlas = loadSharedBannersTexture();
  if (!atlas) return null;
  return createBannerSubTexture(atlas, bannerName);
}

/**
 * Generates an authentic medieval heraldic war standard canvas texture.
 * Defaults to a square canvas (256x256) matching the square flag cloth.
 */
export function createHeraldicStandardCanvas(
  armyIndex: number,
  width = 256,
  height = 256,
  bannerName?: string
): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || !document.createElement) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const hexColor = getTeamColorHex(armyIndex, false);
  const r = (hexColor >> 16) & 0xff;
  const g = (hexColor >> 8) & 0xff;
  const b = hexColor & 0xff;

  // Background with subtle woven fabric gradient
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, `rgb(${Math.min(255, r + 25)}, ${Math.min(255, g + 25)}, ${Math.min(255, b + 25)})`);
  bgGrad.addColorStop(0.5, `rgb(${r}, ${g}, ${b})`);
  bgGrad.addColorStop(1, `rgb(${Math.max(0, r - 35)}, ${Math.max(0, g - 35)}, ${Math.max(0, b - 35)})`);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Outer burnished gold border & fringe
  const borderWidth = Math.max(3, Math.round(width * 0.05));
  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = '#d4af37';
  ctx.strokeRect(borderWidth / 2, borderWidth / 2, width - borderWidth, height - borderWidth);

  // Inner decorative gold pinstripe
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 235, 140, 0.7)';
  ctx.strokeRect(borderWidth + 4, borderWidth + 4, width - 2 * (borderWidth + 4), height - 2 * (borderWidth + 4));

  // Corner ornamental studs
  ctx.fillStyle = '#f0d060';
  for (const [cx, cy] of [
    [borderWidth + 8, borderWidth + 8],
    [width - borderWidth - 8, borderWidth + 8],
    [borderWidth + 8, height - borderWidth - 8],
    [width - borderWidth - 8, height - borderWidth - 8],
  ]) {
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Central Heraldic Shield / Insignia
  const midX = width * 0.5;
  const midY = height * 0.5;
  const shieldW = width * 0.5;
  const shieldH = height * 0.56;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(midX - shieldW / 2, midY - shieldH / 2);
  ctx.lineTo(midX + shieldW / 2, midY - shieldH / 2);
  ctx.lineTo(midX + shieldW / 2, midY + shieldH * 0.15);
  ctx.bezierCurveTo(
    midX + shieldW / 2, midY + shieldH / 2,
    midX, midY + shieldH * 0.58,
    midX, midY + shieldH * 0.62
  );
  ctx.bezierCurveTo(
    midX, midY + shieldH * 0.58,
    midX - shieldW / 2, midY + shieldH / 2,
    midX - shieldW / 2, midY + shieldH * 0.15
  );
  ctx.closePath();

  // Dark contrasting field
  ctx.fillStyle = armyIndex === 0 ? '#1b2a4a' : '#4a1b1b';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#f5d76e';
  ctx.stroke();

  // Heraldic Insignia based on banner or army
  ctx.fillStyle = '#ffdf78';
  const bannerNum = bannerName ? parseInt(bannerName.replace(/\D/g, ''), 10) : armyIndex + 1;
  const isOddBanner = isNaN(bannerNum) ? armyIndex === 0 : bannerNum % 2 !== 0;

  if (isOddBanner) {
    // Royal Crown motif
    ctx.fillRect(midX - shieldW * 0.28, midY + 4, shieldW * 0.56, 8);
    ctx.beginPath();
    ctx.moveTo(midX - shieldW * 0.28, midY + 4);
    ctx.lineTo(midX - shieldW * 0.28, midY - 20);
    ctx.lineTo(midX - shieldW * 0.14, midY - 4);
    ctx.lineTo(midX, midY - 26);
    ctx.lineTo(midX + shieldW * 0.14, midY - 4);
    ctx.lineTo(midX + shieldW * 0.28, midY - 20);
    ctx.lineTo(midX + shieldW * 0.28, midY + 4);
    ctx.closePath();
    ctx.fill();

    // Jewels
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(midX, midY - 26, 3, 0, Math.PI * 2);
    ctx.arc(midX - shieldW * 0.28, midY - 20, 2.5, 0, Math.PI * 2);
    ctx.arc(midX + shieldW * 0.28, midY - 20, 2.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Knight Cross motif
    const crossSize = shieldW * 0.44;
    ctx.beginPath();
    ctx.moveTo(midX - 6, midY - 6);
    ctx.lineTo(midX - crossSize * 0.5, midY - crossSize * 0.7);
    ctx.lineTo(midX + crossSize * 0.5, midY - crossSize * 0.7);
    ctx.lineTo(midX + 6, midY - 6);

    ctx.lineTo(midX + crossSize * 0.7, midY - crossSize * 0.5);
    ctx.lineTo(midX + crossSize * 0.7, midY + crossSize * 0.5);
    ctx.lineTo(midX + 6, midY + 6);

    ctx.lineTo(midX + crossSize * 0.5, midY + crossSize * 0.7);
    ctx.lineTo(midX - crossSize * 0.5, midY + crossSize * 0.7);
    ctx.lineTo(midX - 6, midY + 6);

    ctx.lineTo(midX - crossSize * 0.7, midY + crossSize * 0.5);
    ctx.lineTo(midX - crossSize * 0.7, midY - crossSize * 0.5);
    ctx.closePath();
    ctx.fill();

    // Center star diamond
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(midX, midY, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  return canvas;
}

/**
 * Builds a 3D war standard flag for a player's retreat point.
 * Flagpole is slender with mounting ring and golden finial.
 * Flag cloth is a square subdivided plane (width matches height: 0.288m x 0.288m),
 * textured with the player's configured banner ('banner1.png' through 'banner16.png')
 * and animated by a mild wind shader / vertex displacement from South-West to North-East.
 */
export function createRetreatFlagMesh(
  armyIndex: number,
  hexX: number,
  hexY: number,
  bannerName?: string,
  bannerTexture?: THREE.Texture
): THREE.Group {
  const resolvedBannerName = bannerName ?? getPlayerBanner(armyIndex);

  const flagGroup = new THREE.Group();
  flagGroup.name = `RetreatFlag_Army${armyIndex}_${hexX}_${hexY}`;
  flagGroup.userData = {
    isRetreatFlag: true,
    armyIndex,
    hexX,
    hexY,
    bannerName: resolvedBannerName,
  };

  // 1. Pole: slender wooden/dark-iron cylinder (height 0.88m, radius ~0.009m)
  const poleHeight = 0.88;
  const poleRadiusTop = 0.0088;
  const poleRadiusBottom = 0.0104;
  const poleGeo = new THREE.CylinderGeometry(poleRadiusTop, poleRadiusBottom, poleHeight, 12);
  poleGeo.translate(0, poleHeight * 0.5, 0); // Base at y = 0
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x362516,
    roughness: 0.75,
    metalness: 0.15,
  });
  const poleMesh = new THREE.Mesh(poleGeo, poleMat);
  poleMesh.name = 'Pole';
  poleMesh.castShadow = true;
  poleMesh.receiveShadow = true;
  flagGroup.add(poleMesh);

  // 2. Iron base bracket / stepped ground mounting ferrule
  const baseHeight = 0.024;
  const baseGeo = new THREE.CylinderGeometry(0.036, 0.052, baseHeight, 12);
  baseGeo.translate(0, baseHeight * 0.5, 0);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x484b50,
    roughness: 0.55,
    metalness: 0.75,
  });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.name = 'BaseMount';
  flagGroup.add(baseMesh);

  const ferruleGeo = new THREE.CylinderGeometry(0.014, 0.024, 0.035, 10);
  ferruleGeo.translate(0, baseHeight + 0.0175, 0);
  const ferruleMesh = new THREE.Mesh(ferruleGeo, baseMat);
  ferruleMesh.name = 'BaseFerrule';
  flagGroup.add(ferruleMesh);

  // 3. Burnished golden spear finial with decorative orb collar at top
  const finialHeight = 0.072;
  const finialGeo = new THREE.ConeGeometry(0.0168, finialHeight, 8);
  finialGeo.translate(0, poleHeight + 0.014 + finialHeight * 0.5, 0);
  const finialMat = new THREE.MeshStandardMaterial({
    color: 0xd8b240,
    roughness: 0.35,
    metalness: 0.85,
  });
  const finialMesh = new THREE.Mesh(finialGeo, finialMat);
  finialMesh.name = 'Finial';
  flagGroup.add(finialMesh);

  const finialOrbGeo = new THREE.SphereGeometry(0.0155, 10, 8);
  finialOrbGeo.translate(0, poleHeight + 0.008, 0);
  const finialOrbMesh = new THREE.Mesh(finialOrbGeo, finialMat);
  finialOrbMesh.name = 'FinialOrb';
  flagGroup.add(finialOrbMesh);

  // Brass hoist rings anchoring the cloth to the pole + lower decorative collar
  const hoistRingGeo = new THREE.TorusGeometry(0.0125, 0.0032, 6, 12);
  hoistRingGeo.rotateX(Math.PI * 0.5);
  for (const ringY of [0.815, 0.68, 0.545]) {
    const ringMesh = new THREE.Mesh(hoistRingGeo, finialMat);
    ringMesh.name = 'HoistRing';
    ringMesh.position.y = ringY;
    flagGroup.add(ringMesh);
  }

  const lowerCollarGeo = new THREE.CylinderGeometry(0.0135, 0.0135, 0.016, 10);
  lowerCollarGeo.translate(0, 0.515, 0);
  const lowerCollarMesh = new THREE.Mesh(lowerCollarGeo, finialMat);
  lowerCollarMesh.name = 'PoleCollar';
  flagGroup.add(lowerCollarMesh);

  // 4. Square Cloth Banner (Flag) (width reduced to match height: 0.288 x 0.288)
  // Higher subdivisions (20x20) for realistic cloth billowing and ripples under varying wind intensity
  const flagHeight = 0.288;
  const flagLength = flagHeight; // Exactly square: width matches height
  const widthSegments = 20;
  const heightSegments = 20;
  const clothGeo = new THREE.PlaneGeometry(flagLength, flagHeight, widthSegments, heightSegments);
  // Shift along X so left edge (hoist) is at x = 0
  clothGeo.translate(flagLength * 0.5, 0, 0);

  // Double-sided fabric material with player's standard
  const teamColor = getTeamColorHex(armyIndex, false);
  const clothMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });

  let textureToUse: THREE.Texture | null = bannerTexture ?? null;
  if (!textureToUse && sharedBannersTexture) {
    textureToUse = createBannerSubTexture(sharedBannersTexture, resolvedBannerName);
  }
  if (!textureToUse) {
    const canvas = createHeraldicStandardCanvas(armyIndex, 256, 256, resolvedBannerName);
    if (canvas) {
      textureToUse = new THREE.CanvasTexture(canvas);
      textureToUse.colorSpace = THREE.SRGBColorSpace;
      textureToUse.name = resolvedBannerName;
    }
  }

  if (textureToUse) {
    clothMat.map = textureToUse;
  } else {
    clothMat.color.setHex(teamColor);
  }

  const clothMesh = new THREE.Mesh(clothGeo, clothMat);
  clothMesh.name = 'Cloth';
  clothMesh.position.set(0, 0.68, 0);
  // Default wind angle = +45 deg (+PI/4) blowing toward South-East (+X, +Z)
  // In Three.js (+X = East, +Z = South), rotating local +X by rotation.y = -angle points to (cos(angle), 0, sin(angle))
  clothMesh.rotation.y = -Math.PI * 0.25;
  clothMesh.castShadow = true;
  clothMesh.receiveShadow = true;

  // Store original positions for wind wave calculation
  const posAttr = clothGeo.attributes.position;
  const originalPositions = new Float32Array(posAttr.array);
  clothMesh.userData = {
    isRetreatFlagCloth: true,
    originalPositions,
    length: flagLength,
    height: flagHeight,
    phaseOffset: hexX * 0.91 + hexY * 0.73 + armyIndex * 1.5,
    windDirection: new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2), // SW -> SE (+X, +Z)
    bannerName: resolvedBannerName,
    windAngleRad: Math.PI * 0.25,
    windStrength: 1.0,
  };

  flagGroup.add(clothMesh);
  return flagGroup;
}

/**
 * Sets the wind parameters on a cloth mesh:
 * - windAngleRad: direction angle around the pole Y axis (0 = blowing toward +X East, PI/2 = South, etc.)
 * - windStrength: wind speed/intensity factor (e.g. 0.5 to 2.0)
 */
export function setRetreatFlagWindState(clothMesh: THREE.Mesh, windAngleRad: number, windStrength: number = 1.0): void {
  // In Three.js right-handed coordinates (+X = East, +Y = Up, +Z = South),
  // rotating local forward (+X) by rotation.y = -windAngleRad aligns the flag to (cos(windAngleRad), 0, sin(windAngleRad)),
  // pointing parallel to downwind blowing leaves, grass sway, and tree lean.
  clothMesh.rotation.y = -windAngleRad;
  if (!clothMesh.userData) clothMesh.userData = {};
  clothMesh.userData.windAngleRad = windAngleRad;
  clothMesh.userData.windStrength = windStrength;
  clothMesh.userData.windDirection = new THREE.Vector3(Math.cos(windAngleRad), 0, Math.sin(windAngleRad));
}

/**
 * Animates the cloth vertices according to the current wind speed/intensity and direction.
 * The edge attached to the pole (x = 0) remains firmly pinned, while waves and flutter
 * travel down the length of the fabric toward the free fly edge.
 *
 * Wind intensity influences:
 * - Wave travel frequency / flapping speed
 * - Primary billowing amplitude and secondary high-frequency flutter ripples
 * - Flag lift vs. gravity droop (stronger wind lifts the free edge higher; gentle breeze droops with gravity)
 */
export function updateRetreatFlagWind(
  clothMesh: THREE.Mesh,
  timeSec: number,
  windStrength?: number,
  windAngleRad?: number
): void {
  const geo = clothMesh.geometry as THREE.BufferGeometry;
  if (!geo || !clothMesh.userData?.originalPositions) return;

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  if (!posAttr) return;

  if (windAngleRad !== undefined && clothMesh.rotation.y !== -windAngleRad) {
    clothMesh.rotation.y = -windAngleRad;
    clothMesh.userData.windAngleRad = windAngleRad;
    clothMesh.userData.windDirection = new THREE.Vector3(Math.cos(windAngleRad), 0, Math.sin(windAngleRad));
  }

  const strength = windStrength ?? clothMesh.userData.windStrength ?? 1.0;
  clothMesh.userData.windStrength = strength;

  const orig = clothMesh.userData.originalPositions as Float32Array;
  const length = clothMesh.userData.length || 0.288;
  const height = clothMesh.userData.height || 0.288;
  const phase = clothMesh.userData.phaseOffset || 0;

  // Compute weighted cloth extension from calm/low wind ("1" / "|\") to strong wind ("|-").
  // At or above strongStrengthThreshold, extension reaches 1.0 (fully extended horizontally).
  const { strongStrengthThreshold } = getWindThresholds();
  const calmFloor = 0.15;
  const thresholdSpan = Math.max(0.25, strongStrengthThreshold - calmFloor);
  const rawExt = Math.max(0, Math.min(1, (strength - calmFloor) / thresholdSpan));
  const extension = rawExt * rawExt * (3 - 2 * rawExt); // smoothstep 0..1
  const droopFactor = 1.0 - extension;

  // Max droop angle ~80 deg in calm air ("1"), ~65 deg in light breeze ("|\"), 0 deg at strong threshold ("|-")
  const maxDroopRad = (80 * Math.PI) / 180;
  const droopRad = droopFactor * maxDroopRad;

  // Flapping frequency scales with wind strength: gentle breeze is slow, strong gale flaps briskly
  const freqScale = 0.8 + strength * 0.45;
  const t = timeSec * freqScale;

  // Wave amplitudes scale with wind strength and extension
  const billowAmp = (0.008 + 0.028 * extension) * Math.sqrt(Math.max(0.15, strength));
  const rippleAmp = (0.002 + 0.009 * extension) * strength;
  const microAmp = 0.003 * extension * strength;

  for (let i = 0; i < posAttr.count; i++) {
    const i3 = i * 3;
    const ox = orig[i3];
    const oy = orig[i3 + 1];

    // Local x goes from 0 (at the pole) to length (at the tip)
    const u = Math.max(0, Math.min(1, ox / length));
    // Vertical normalized coordinate: 0 at bottom edge, 1 at top edge
    const v = Math.max(0, Math.min(1, oy / height + 0.5));
    // Anchored firmly at pole (u=0), maximum motion at free fly edge (u=1)
    const weight = Math.pow(u, 1.2);

    // Weighted gravity hang: cloth bends downward along a natural curve while preserving length
    const localDroop = droopRad * (0.82 + 0.18 * u);
    const cosD = Math.cos(localDroop);
    const sinD = Math.sin(localDroop);

    // Primary waving billow + secondary ripple harmonic + micro flutter
    const wave1 = Math.sin(10.5 * ox - 3.2 * t + phase) * billowAmp;
    const wave2 = Math.sin(20.0 * ox - 5.0 * t + phase * 1.5) * rippleAmp;
    const wave3 = Math.sin(34.0 * ox - 7.5 * t + phase * 2.2) * microAmp;

    // Soft vertical drapery pleats across the hanging fabric body (0 at hoist and fly edge)
    const drapeFold = Math.sin(u * Math.PI * 3.0) * 0.008 * droopFactor * (1.0 - 0.35 * v);
    const waveZ = (wave1 + wave2 + wave3 + drapeFold) * weight;

    // Gentle vertical wave flutter (smaller when hanging, brisker when flying)
    const waveY = -Math.cos(8.0 * ox - 2.8 * t + phase) * (0.003 + 0.007 * extension) * Math.sqrt(Math.max(0.15, strength)) * weight;

    // Slight horizontal contraction from Z-wave curvature when flying
    const finalX = ox * cosD;
    const finalY = oy - ox * sinD + waveY;

    posAttr.setX(i, finalX);
    posAttr.setY(i, finalY);
    posAttr.setZ(i, waveZ);
  }

  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
}

/**
 * Disposes and clears the shared banners atlas texture if set.
 */
export function disposeSharedBannersTexture(): void {
  if (sharedBannersTexture) {
    sharedBannersTexture.dispose();
    sharedBannersTexture = null;
  }
}
