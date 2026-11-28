import * as THREE from 'three';

export interface OverviewMerchantVisualController {
  setMoving: (moving: boolean) => void;
  updateAnimation: (dt: number) => void;
  isMoving: () => boolean;
}

let cachedSackClothTexture: THREE.DataTexture | null = null;

/**
 * Generates a lightly colored woven burlap/sack cloth DataTexture (128x128)
 * with subtle warp/weft linen threads and stitched seam bands for the wagon canopy.
 */
export function getMerchantSackClothTexture(): THREE.DataTexture {
  if (cachedSackClothTexture) return cachedSackClothTexture;

  const size = 128;
  const data = new Uint8Array(size * size * 4);

  const hash = (x: number, y: number) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Light oatmeal/cream burlap base
      let r = 232;
      let g = 221;
      let b = 197;

      // Criss-cross woven sack fibers (warp + weft)
      const warp = Math.sin((x * Math.PI) / 2.0);
      const weft = Math.sin((y * Math.PI) / 2.0);
      const checker = ((x >> 1) + (y >> 1)) % 2 === 0 ? 1 : -1;
      const weave = (warp * 0.55 + weft * 0.45) * 6.5 + checker * 3.5;

      // Natural slubbing / fiber variation
      const fiberNoise = (hash(x, y) - 0.5) * 11.0;
      const threadBand = (hash(Math.floor(x / 4), 13) - 0.5) * 6.0 + (hash(29, Math.floor(y / 4)) - 0.5) * 6.0;

      // Subtle darker stitched seams across the canopy length
      const seamDist = Math.min(Math.abs(y - 32), Math.abs(y - 64), Math.abs(y - 96));
      const seamDarken = seamDist < 1.5 ? -14 : 0;

      // Subtle earthy dust tint near bottom hem edges
      const edgeDist = Math.min(x, size - 1 - x) / (size * 0.5);
      const hemDust = edgeDist < 0.14 ? (1 - edgeDist / 0.14) * 14 : 0;

      r = Math.max(0, Math.min(255, Math.round(r + weave + fiberNoise + threadBand + seamDarken - hemDust * 0.7)));
      g = Math.max(0, Math.min(255, Math.round(g + weave + fiberNoise + threadBand + seamDarken - hemDust * 0.9)));
      b = Math.max(0, Math.min(255, Math.round(b + weave * 0.9 + fiberNoise + threadBand + seamDarken - hemDust * 1.1)));

      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.userData = { isSharedAsset: true, isMerchantSackTexture: true };
  tex.needsUpdate = true;

  cachedSackClothTexture = tex;
  return tex;
}

/**
 * Builds a low-poly medieval merchant covered wagon pulled by a horse,
 * oriented facing +Z (matching OverviewBoard3D movement yaw `atan2(dx, dz)`).
 *
 * Includes a procedural movement animation:
 * - Rotating spoked wooden wheels (front and rear pairs)
 * - Diagonal 2-beat horse trotting leg cycle, head/neck bob, and tail swish
 * - Subtle wagon suspension bounce and cobblestone roll
 */
export function createOverviewMerchantModel(seed: number = 1): THREE.Group {
  const root = new THREE.Group();
  root.name = 'OverviewMerchantWagon';

  const woodDarkMat = new THREE.MeshStandardMaterial({
    color: 0x5a3c22,
    roughness: 0.88,
    metalness: 0.05,
    flatShading: true,
  });
  const woodMidMat = new THREE.MeshStandardMaterial({
    color: 0x7b5632,
    roughness: 0.85,
    metalness: 0.04,
    flatShading: true,
  });
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x3b3f46,
    roughness: 0.55,
    metalness: 0.72,
    flatShading: true,
  });
  const canvasMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getMerchantSackClothTexture(),
    roughness: 0.94,
    metalness: 0.01,
    side: THREE.DoubleSide,
    flatShading: false,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x9e3b2e,
    roughness: 0.84,
    metalness: 0.04,
    flatShading: true,
  });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xf4c85b,
    emissive: 0xd9962b,
    emissiveIntensity: 0.55,
    roughness: 0.35,
    metalness: 0.2,
  });
  const horseCoatMat = new THREE.MeshStandardMaterial({
    color: seed % 2 === 0 ? 0x6f472a : 0x855834,
    roughness: 0.82,
    metalness: 0.04,
    flatShading: true,
  });
  const horseManeMat = new THREE.MeshStandardMaterial({
    color: 0x2b1c12,
    roughness: 0.9,
    metalness: 0.02,
    flatShading: true,
  });
  const harnessMat = new THREE.MeshStandardMaterial({
    color: 0x3d2817,
    roughness: 0.8,
    metalness: 0.08,
    flatShading: true,
  });
  const cargoMat = new THREE.MeshStandardMaterial({
    color: 0xa67c46,
    roughness: 0.9,
    metalness: 0.02,
    flatShading: true,
  });

  // ---------------------------------------------------------------------------
  // 1. Large Medieval Covered Wagon (40% larger than base scale, wheels grounded at y = 0)
  // ---------------------------------------------------------------------------
  const WAGON_SCALE = 1.4;
  const wagonGroup = new THREE.Group();
  wagonGroup.name = 'WagonBody';
  wagonGroup.scale.setScalar(WAGON_SCALE);
  wagonGroup.position.set(0, 0, -0.06);
  root.add(wagonGroup);

  const wagonCenterZ = -0.14;

  // Axles & undercarriage chassis
  const rearAxle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 0.30, 6),
    woodDarkMat
  );
  rearAxle.rotation.z = Math.PI * 0.5;
  rearAxle.position.set(0, 0.088, wagonCenterZ - 0.11);
  rearAxle.castShadow = true;
  wagonGroup.add(rearAxle);

  const frontAxle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.011, 0.011, 0.28, 6),
    woodDarkMat
  );
  frontAxle.rotation.z = Math.PI * 0.5;
  frontAxle.position.set(0, 0.072, wagonCenterZ + 0.11);
  frontAxle.castShadow = true;
  wagonGroup.add(frontAxle);

  // Suspension body sub-group (bobs gently over road bumps)
  const wagonCab = new THREE.Group();
  wagonCab.name = 'WagonCab';
  wagonGroup.add(wagonCab);

  // Planked wooden wagon bed
  const bed = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.035, 0.36), woodDarkMat);
  bed.position.set(0, 0.115, wagonCenterZ);
  bed.castShadow = true;
  bed.receiveShadow = true;
  wagonCab.add(bed);

  // Side wooden plank walls (left & right + rear tailgate + front bulkhead)
  for (const side of [-1, 1]) {
    const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.095, 0.34), woodMidMat);
    sideWall.position.set(side * 0.115, 0.175, wagonCenterZ - 0.01);
    sideWall.castShadow = true;
    sideWall.receiveShadow = true;
    wagonCab.add(sideWall);
  }
  const rearBoard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.02), woodMidMat);
  rearBoard.position.set(0, 0.17, wagonCenterZ - 0.175);
  rearBoard.castShadow = true;
  wagonCab.add(rearBoard);

  // Driver's bench at front of wagon
  const driverSeat = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.025, 0.06), woodDarkMat);
  driverSeat.position.set(0, 0.215, wagonCenterZ + 0.155);
  driverSeat.castShadow = true;
  wagonCab.add(driverSeat);

  // Small brass hanging lantern on front-right corner
  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.014, 0.036, 6), lanternMat);
  lantern.position.set(0.125, 0.245, wagonCenterZ + 0.17);
  wagonCab.add(lantern);

  // Smooth arched lightly-colored sack-cloth canopy cover
  const canopyRadius = 0.135;
  const canopyLen = 0.33;
  const canopyGeo = new THREE.CylinderGeometry(
    canopyRadius,
    canopyRadius,
    canopyLen,
    24,
    4,
    true,
    0,
    Math.PI
  );
  // Orient cylinder axis along Z with arch curving over +Y
  canopyGeo.rotateZ(Math.PI * 0.5);
  canopyGeo.rotateY(Math.PI * 0.5);
  canopyGeo.computeVertexNormals();
  const canopy = new THREE.Mesh(canopyGeo, canvasMat);
  canopy.name = 'WagonCanopy';
  canopy.position.set(0, 0.21, wagonCenterZ - 0.02);
  canopy.scale.set(1.0, 1.15, 1.0);
  canopy.castShadow = true;
  canopy.receiveShadow = true;
  wagonCab.add(canopy);

  // Decorative guild stripe along the canopy crown
  const stripeGeo = new THREE.BoxGeometry(0.055, 0.014, canopyLen + 0.008);
  const stripe = new THREE.Mesh(stripeGeo, trimMat);
  stripe.position.set(0, 0.21 + canopyRadius * 1.15, wagonCenterZ - 0.02);
  wagonCab.add(stripe);

  // Smooth wooden canopy support hoops (3 ribs along length)
  for (const ribOffset of [-0.145, 0, 0.145]) {
    const ribGeo = new THREE.TorusGeometry(canopyRadius * 1.01, 0.009, 8, 20, Math.PI);
    const rib = new THREE.Mesh(ribGeo, woodDarkMat);
    rib.position.set(0, 0.21, wagonCenterZ - 0.02 + ribOffset);
    rib.scale.set(1.0, 1.15, 1.0);
    wagonCab.add(rib);
  }

  // Visible merchant trade goods (barrel & crate) tucked inside the rear opening
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.075, 0.085), cargoMat);
  crate.position.set(-0.04, 0.175, wagonCenterZ - 0.11);
  crate.rotation.y = 0.2;
  wagonCab.add(crate);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.036, 0.085, 8), woodDarkMat);
  barrel.position.set(0.05, 0.175, wagonCenterZ - 0.105);
  wagonCab.add(barrel);

  // Wooden shafts connecting the 1.4x wagon front to the horse harness (unscaled in root space)
  for (const side of [-1, 1]) {
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.016, 0.34), woodDarkMat);
    shaft.position.set(side * 0.072, 0.175, 0.16);
    shaft.rotation.x = 0.04;
    shaft.castShadow = true;
    root.add(shaft);
  }

  // ---------------------------------------------------------------------------
  // 2. Four Spoked Wooden Wheels (animated spin during movement)
  // ---------------------------------------------------------------------------
  const wheels: Array<{ mesh: THREE.Group; radius: number }> = [];
  const createWheel = (radius: number, x: number, y: number, z: number): THREE.Group => {
    const wheel = new THREE.Group();
    wheel.name = 'WagonWheel';
    wheel.position.set(x, y, z);

    // Outer wooden rim (in YZ plane, rotating around X axis)
    const rimGeo = new THREE.TorusGeometry(radius, 0.012, 6, 12);
    rimGeo.rotateY(Math.PI * 0.5);
    const rim = new THREE.Mesh(rimGeo, woodDarkMat);
    rim.castShadow = true;
    wheel.add(rim);

    // Iron tire band
    const tireGeo = new THREE.TorusGeometry(radius + 0.008, 0.005, 5, 12);
    tireGeo.rotateY(Math.PI * 0.5);
    wheel.add(new THREE.Mesh(tireGeo, ironMat));

    // Hub
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.028, 6), ironMat);
    hub.rotation.z = Math.PI * 0.5;
    wheel.add(hub);

    // 4 crossed spokes
    for (let s = 0; s < 4; s++) {
      const spoke = new THREE.Mesh(
        new THREE.BoxGeometry(0.01, radius * 1.9, 0.01),
        woodMidMat
      );
      spoke.rotation.x = (s * Math.PI) / 4;
      wheel.add(spoke);
    }

    wagonGroup.add(wheel);
    wheels.push({ mesh: wheel, radius });
    return wheel;
  };

  // Rear larger wheels & front slightly smaller wheels
  createWheel(0.088, -0.145, 0.088, wagonCenterZ - 0.11);
  createWheel(0.088, 0.145, 0.088, wagonCenterZ - 0.11);
  createWheel(0.072, -0.135, 0.072, wagonCenterZ + 0.11);
  createWheel(0.072, 0.135, 0.072, wagonCenterZ + 0.11);

  // ---------------------------------------------------------------------------
  // 3. Draft Horse Pulling the Wagon (unscaled 1.0x, positioned ahead of the 1.4x wagon)
  // ---------------------------------------------------------------------------
  const horseGroup = new THREE.Group();
  horseGroup.name = 'DraftHorse';
  horseGroup.position.set(0, 0, 0.32);
  root.add(horseGroup);

  const horseTorsoGroup = new THREE.Group();
  horseTorsoGroup.position.set(0, 0.185, 0);
  horseGroup.add(horseTorsoGroup);

  // Barrel chest & torso
  const horseBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.062, 0.068, 0.22, 8),
    horseCoatMat
  );
  horseBody.rotation.x = Math.PI * 0.5;
  horseBody.castShadow = true;
  horseBody.receiveShadow = true;
  horseTorsoGroup.add(horseBody);

  // Rounded chest & rump caps
  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.062, 7, 6), horseCoatMat);
  chest.position.set(0, 0.005, 0.105);
  horseTorsoGroup.add(chest);

  const rump = new THREE.Mesh(new THREE.SphereGeometry(0.066, 7, 6), horseCoatMat);
  rump.position.set(0, 0.005, -0.105);
  horseTorsoGroup.add(rump);

  // Leather draft collar / harness around chest
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.064, 0.013, 6, 10), harnessMat);
  collar.position.set(0, 0.005, 0.078);
  collar.rotation.x = 0.22;
  horseTorsoGroup.add(collar);

  // Neck + Head pivot (bobs while trotting)
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.032, 0.095);
  horseTorsoGroup.add(neckPivot);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.048, 0.125, 7), horseCoatMat);
  neck.position.set(0, 0.052, 0.025);
  neck.rotation.x = 0.48;
  neck.castShadow = true;
  neckPivot.add(neck);

  const mane = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.11, 0.026), horseManeMat);
  mane.position.set(0, 0.062, 0.002);
  mane.rotation.x = 0.48;
  neckPivot.add(mane);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.048, 0.105), horseCoatMat);
  head.position.set(0, 0.095, 0.082);
  head.rotation.x = 0.35;
  head.castShadow = true;
  neckPivot.add(head);

  // Ears
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.01, 0.028, 4), horseCoatMat);
    ear.position.set(side * 0.016, 0.128, 0.052);
    ear.rotation.x = -0.15;
    neckPivot.add(ear);
  }

  // Tail pivot (swishes while moving & idle)
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 0.018, -0.155);
  horseTorsoGroup.add(tailPivot);

  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.13, 5), horseManeMat);
  tail.position.set(0, -0.058, -0.022);
  tail.rotation.x = -0.32;
  tailPivot.add(tail);

  // 4 Articulated Legs (diagonal trot gait during movement)
  const createLeg = (name: string, x: number, z: number): THREE.Group => {
    const legPivot = new THREE.Group();
    legPivot.name = name;
    legPivot.position.set(x, 0.155, z);

    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(0.017, 0.013, 0.135, 6),
      horseCoatMat
    );
    upper.position.y = -0.068;
    upper.castShadow = true;
    legPivot.add(upper);

    const hoof = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.016, 0.024, 6),
      horseManeMat
    );
    hoof.position.y = -0.143;
    legPivot.add(hoof);

    horseGroup.add(legPivot);
    return legPivot;
  };

  const frontLeftLeg = createLeg('HorseLegFL', -0.038, 0.075);
  const frontRightLeg = createLeg('HorseLegFR', 0.038, 0.075);
  const backLeftLeg = createLeg('HorseLegBL', -0.038, -0.082);
  const backRightLeg = createLeg('HorseLegBR', 0.038, -0.082);

  // ---------------------------------------------------------------------------
  // 4. Procedural Movement & Idle Animation Controller
  // ---------------------------------------------------------------------------
  let moving = false;
  let animTime = seed * 1.37;

  const controller: OverviewMerchantVisualController = {
    setMoving: (nextMoving: boolean) => {
      moving = nextMoving;
    },
    isMoving: () => moving,
    updateAnimation: (dt: number) => {
      const clampedDt = Math.min(0.1, Math.max(0, dt));
      animTime += clampedDt;

      if (moving) {
        // Spin all 4 spoked wheels forward around X axis (accounting for 1.4x wagon scale)
        const linearSpeed = 0.85;
        for (const w of wheels) {
          w.mesh.rotation.x += (linearSpeed / (w.radius * WAGON_SCALE)) * clampedDt;
        }

        // Diagonal 2-beat horse trot gait
        const stridePhase = animTime * 11.5;
        const swingA = Math.sin(stridePhase) * 0.48;
        const swingB = Math.sin(stridePhase + Math.PI) * 0.48;
        frontLeftLeg.rotation.x = swingA;
        backRightLeg.rotation.x = swingA * 0.92;
        frontRightLeg.rotation.x = swingB;
        backLeftLeg.rotation.x = swingB * 0.92;

        // Horse body & neck trotting bob + tail swish
        horseTorsoGroup.position.y = 0.185 + Math.abs(Math.sin(stridePhase)) * 0.014;
        neckPivot.rotation.x = Math.sin(stridePhase * 2.0) * 0.11;
        tailPivot.rotation.z = Math.sin(stridePhase * 0.85) * 0.24;

        // Subtle wagon suspension bounce & road roll
        wagonCab.position.y = Math.sin(stridePhase * 2.0 + 0.6) * 0.008;
        wagonCab.rotation.z = Math.sin(stridePhase) * 0.032;
      } else {
        // Smoothly settle legs & wagon back to idle stance
        const settle = Math.min(1, clampedDt * 8.0);
        frontLeftLeg.rotation.x *= 1 - settle;
        frontRightLeg.rotation.x *= 1 - settle;
        backLeftLeg.rotation.x *= 1 - settle;
        backRightLeg.rotation.x *= 1 - settle;
        wagonCab.position.y *= 1 - settle;
        wagonCab.rotation.z *= 1 - settle;

        // Gentle idle breathing, head nod, and tail swish
        horseTorsoGroup.position.y = 0.185 + Math.sin(animTime * 1.8) * 0.003;
        neckPivot.rotation.x = Math.sin(animTime * 1.1) * 0.045;
        tailPivot.rotation.z = Math.sin(animTime * 2.2) * 0.12;
      }
    },
  };

  root.userData = {
    isOverviewMerchant: true,
    setMoving: controller.setMoving,
    updateAnimation: controller.updateAnimation,
    isMoving: controller.isMoving,
    merchantController: controller,
  };

  // Scale slightly so the large medieval merchant wagon reads clearly on the global map
  root.scale.setScalar(1.18);

  return root;
}
