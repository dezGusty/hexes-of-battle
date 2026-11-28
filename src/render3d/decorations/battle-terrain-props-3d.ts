import * as THREE from 'three';

export type SunkenLogVariant = 'mossy_log' | 'forked_sunken_log';

export const SUNKEN_LOG_VARIANTS: readonly SunkenLogVariant[] = [
  'mossy_log',
  'forked_sunken_log',
] as const;

export const MAX_SUNKEN_LOG_VERTICES = 100;

let sharedBarkMatDark: THREE.MeshStandardMaterial | null = null;
let sharedBarkMatWeathered: THREE.MeshStandardMaterial | null = null;
let sharedMossMat: THREE.MeshStandardMaterial | null = null;
let sharedHillRockMat: THREE.MeshStandardMaterial | null = null;

function getSharedBarkDarkMaterial(): THREE.MeshStandardMaterial {
  if (!sharedBarkMatDark) {
    sharedBarkMatDark = new THREE.MeshStandardMaterial({
      color: 0x544536,
      roughness: 0.94,
      metalness: 0.03,
      flatShading: true,
    });
    sharedBarkMatDark.userData = { isSharedAsset: true };
  }
  return sharedBarkMatDark;
}

function getSharedBarkWeatheredMaterial(): THREE.MeshStandardMaterial {
  if (!sharedBarkMatWeathered) {
    sharedBarkMatWeathered = new THREE.MeshStandardMaterial({
      color: 0x695a49,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true,
    });
    sharedBarkMatWeathered.userData = { isSharedAsset: true };
  }
  return sharedBarkMatWeathered;
}

function getSharedMossMaterial(): THREE.MeshStandardMaterial {
  if (!sharedMossMat) {
    sharedMossMat = new THREE.MeshStandardMaterial({
      color: 0x627c4e,
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    });
    sharedMossMat.userData = { isSharedAsset: true };
  }
  return sharedMossMat;
}

export function getBattleHillRockMaterial(): THREE.MeshStandardMaterial {
  if (!sharedHillRockMat) {
    sharedHillRockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.93,
      metalness: 0.04,
      flatShading: true,
    });
    sharedHillRockMat.userData = { isSharedAsset: true };
  }
  return sharedHillRockMat;
}

/**
 * Counts total position vertices across all Mesh descendants of an Object3D.
 */
export function countObjectVertices(root: THREE.Object3D): number {
  let total = 0;
  root.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) {
      const pos = (node as THREE.Mesh).geometry?.getAttribute('position');
      if (pos) {
        total += pos.count;
      }
    }
  });
  return total;
}

/**
 * Applies a subtle organic bend and bark irregularity to a low-poly cylinder log.
 */
function deformLogGeometry(
  geo: THREE.BufferGeometry,
  bendX: number,
  bendZ: number,
  seedOffset: number
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = y; // centered around 0
    const arch = 1.0 - Math.min(1.0, (t * 2.4) * (t * 2.4));
    const jitter = Math.sin(i * 12.9898 + seedOffset) * 0.008;
    pos.setXYZ(i, x + bendX * arch + jitter, y, z + bendZ * arch + jitter * 0.7);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates one of 2 distinct low-poly 3D sunken log decorations for battle swamp tiles.
 * Each model is strictly <= 100 vertices (80 vertices each) and anchored at y = 0
 * so the lower portion embeds naturally into the marsh surface.
 */
export function createSunkenLogMesh(variant: SunkenLogVariant): THREE.Group {
  const group = new THREE.Group();
  group.name = `SunkenLog_${variant}`;

  if (variant === 'mossy_log') {
    // Model 0: Half-submerged curved mossy trunk with an exposed root/branch stub (40 + 28 + 12 = 80 vertices)
    const trunkGeo = deformLogGeometry(
      new THREE.CylinderGeometry(0.062, 0.092, 0.64, 5, 2, false),
      0.032,
      0.018,
      1.3
    );
    const trunk = new THREE.Mesh(trunkGeo, getSharedBarkDarkMaterial());
    trunk.rotation.z = Math.PI * 0.5 - 0.14; // gently tilted so one end sinks into the swamp
    trunk.position.set(0, 0.028, 0);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    group.add(trunk);

    // Broken stub projecting near the raised end
    const stubGeo = new THREE.CylinderGeometry(0.022, 0.044, 0.21, 4, 1, false);
    const stub = new THREE.Mesh(stubGeo, getSharedBarkWeatheredMaterial());
    stub.position.set(0.14, 0.095, 0.045);
    stub.rotation.set(0.45, 0.2, -0.52);
    stub.castShadow = true;
    stub.receiveShadow = true;
    group.add(stub);

    // Cushion of swamp moss draped over the upper ridge (open-bottom dome resting on trunk)
    const mossGeo = new THREE.ConeGeometry(0.072, 0.044, 5, 1, true);
    const moss = new THREE.Mesh(mossGeo, getSharedMossMaterial());
    moss.position.set(-0.04, 0.09, -0.008);
    moss.scale.set(1.55, 0.85, 0.95);
    moss.rotation.z = -0.14;
    moss.receiveShadow = true;
    group.add(moss);
  } else {
    // Model 1: Weathered forked sunken log half-buried in mud with a lichen/moss cap (40 + 28 + 12 = 80 vertices)
    const mainGeo = deformLogGeometry(
      new THREE.CylinderGeometry(0.056, 0.086, 0.58, 5, 2, false),
      -0.026,
      0.024,
      7.1
    );
    const mainLog = new THREE.Mesh(mainGeo, getSharedBarkWeatheredMaterial());
    mainLog.rotation.z = Math.PI * 0.5 + 0.16;
    mainLog.position.set(-0.02, 0.024, 0);
    mainLog.castShadow = true;
    mainLog.receiveShadow = true;
    group.add(mainLog);

    // Forked secondary branch angling out of the bog
    const forkGeo = new THREE.CylinderGeometry(0.024, 0.046, 0.32, 4, 1, false);
    const fork = new THREE.Mesh(forkGeo, getSharedBarkDarkMaterial());
    fork.position.set(-0.1, 0.082, -0.075);
    fork.rotation.set(-0.68, 0.35, 0.42);
    fork.castShadow = true;
    fork.receiveShadow = true;
    group.add(fork);

    // Small moss patch tucked into the crotch of the fork
    const mossGeo = new THREE.ConeGeometry(0.058, 0.038, 5, 1, true);
    const moss = new THREE.Mesh(mossGeo, getSharedMossMaterial());
    moss.position.set(-0.08, 0.078, -0.02);
    moss.scale.set(1.25, 0.9, 1.15);
    moss.rotation.z = 0.14;
    moss.receiveShadow = true;
    group.add(moss);
  }

  group.userData = {
    isSunkenLog: true,
    logVariant: variant,
  };

  return group;
}
