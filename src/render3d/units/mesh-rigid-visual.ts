import * as THREE from 'three';
import { HexDirection } from '../../shared/hex-map';
import { UnitAnimationState, UnitVisualFormat } from '../types';
import { IUnitVisual } from './unit-visual-interface';
import {
  IDLE_MIXER_THROTTLE_MS,
  installSkeletonDirtyGuardsInSubtree,
  markSubtreeSkeletonsDirty,
  SharedSkeletonRig,
} from './shared-squad-skeleton';

export interface MeshRigidOptions {
  meshOrGroup: THREE.Object3D;
  scale?: number;
  initialFacing?: HexDirection;
  animOffsetMs?: number;
  sharedRig?: SharedSkeletonRig;
  detachRigFactory?: () => THREE.Object3D;
}

/**
 * Full 3D Model with procedural / rigid animations (non-skeletal keyframed/procedural
 * hops, tilts, lunges, and damage recoil).
 */
export class MeshRigidVisual implements IUnitVisual {
  public readonly format = UnitVisualFormat.FULL_3D_RIGID;
  public readonly object3D: THREE.Group = new THREE.Group();

  private model: THREE.Object3D;
  private animState: UnitAnimationState = 'idle';
  private animTimer: number = 0;
  private animDuration: number = 0;
  public animOffsetMs: number = 0;
  private baseScale: number = 0.7;
  private deathTimeScale: number = 1;

  // Articulated sub-part references (populated if present on 3D unit mesh)
  private headPart: THREE.Object3D | null = null;
  private torsoPart: THREE.Object3D | null = null;
  private armLPart: THREE.Object3D | null = null;
  private armRPart: THREE.Object3D | null = null;
  private legLPart: THREE.Object3D | null = null;
  private legRPart: THREE.Object3D | null = null;
  public weaponPart: THREE.Object3D | null = null;
  public shieldPart: THREE.Object3D | null = null;
  private horseFrontLPart: THREE.Object3D | null = null;
  private horseFrontRPart: THREE.Object3D | null = null;
  private horseRearLPart: THREE.Object3D | null = null;
  private horseRearRPart: THREE.Object3D | null = null;
  public isMounted: boolean = false;
  private restRotations: Map<THREE.Object3D, THREE.Euler> = new Map();
  private glbMixer: THREE.AnimationMixer | null = null;
  private glbSkeletons: THREE.Skeleton[] = [];
  private glbActions: Partial<Record<UnitAnimationState, THREE.AnimationAction>> = {};
  private activeGlbAction: THREE.AnimationAction | null = null;
  private moveTimeScale: number = 1;
  private sharedRig: SharedSkeletonRig | null = null;
  private detachRigFactory?: () => THREE.Object3D;
  private idleAccumMs: number = 0;
  public glbMixerUpdateCount: number = 0;

  constructor(options: MeshRigidOptions) {
    this.model = options.meshOrGroup;
    this.baseScale = options.scale ?? 0.7;
    this.animOffsetMs = options.animOffsetMs ?? 0;
    this.sharedRig = options.sharedRig ?? null;
    this.detachRigFactory = options.detachRigFactory;
    this.idleAccumMs = this.animOffsetMs % IDLE_MIXER_THROTTLE_MS;
    this.model.scale.multiplyScalar(this.baseScale);
    this.object3D.add(this.model);

    this.cacheArticulatedParts();
    if (!this.sharedRig) {
      this.initGlbAnimations();
    }

    if (options.initialFacing) {
      this.setFacing(options.initialFacing);
    }
  }

  private initGlbAnimations(): void {
    const mixer = this.model.userData?.glbMixer as THREE.AnimationMixer | undefined;
    const clips = this.model.userData?.glbAnimations as THREE.AnimationClip[] | undefined;
    if (!mixer || !clips || clips.length === 0) return;

    this.glbMixer = mixer;
    this.glbSkeletons =
      (this.model.userData?.glbSkeletons as THREE.Skeleton[] | undefined) ??
      installSkeletonDirtyGuardsInSubtree(this.model);
    const findClip = (exact: string, pattern: RegExp) =>
      clips.find((c) => c.name === exact) ?? clips.find((c) => pattern.test(c.name));

    const idleClip = findClip('idle_stance', /^idle/i);
    const walkClip = findClip('combat_move_advance', /move|walk|advance/i);
    const attackClip =
      findClip('attack_swing', /attack_swing/i) ??
      findClip('combat_attack_poke', /attack_poke|attack_melee|melee/i) ??
      findClip('combat_attack_poke', /attack|poke/i);
    const rangedAttackClip =
      findClip('combat_attack_ranged', /attack_ranged|ranged|shoot|fire/i) ?? attackClip;
    const defendClip = findClip('combat_defensive_stance', /defensive|defend|rest/i);
    const deathClip = findClip('death', /death|die/i);

    if (idleClip) {
      const action = mixer.clipAction(idleClip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      this.glbActions.idle = action;
      this.activeGlbAction = action;
    }
    if (walkClip) {
      const action = mixer.clipAction(walkClip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      this.glbActions.walk = action;
    }
    if (attackClip) {
      const action = mixer.clipAction(attackClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.glbActions.attack_melee = action;
    }
    if (rangedAttackClip) {
      const action = mixer.clipAction(rangedAttackClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.glbActions.attack_ranged = action;
    }
    if (defendClip) {
      const action = mixer.clipAction(defendClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.glbActions.rest = action;
    }
    if (deathClip) {
      const action = mixer.clipAction(deathClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.glbActions.die = action;
    }
  }

  public hasMoveAnimation(): boolean {
    return this.sharedRig ? this.sharedRig.hasMoveAnimation() : Boolean(this.glbActions.walk);
  }

  public getMoveAnimationDurationSec(): number {
    return this.sharedRig
      ? this.sharedRig.getMoveAnimationDurationSec()
      : (this.glbActions.walk?.getClip().duration ?? 0);
  }

  public setMoveAnimationTimeScale(timeScale: number): void {
    this.moveTimeScale = Math.max(0.01, timeScale);
    if (this.glbActions.walk) {
      this.glbActions.walk.setEffectiveTimeScale(this.moveTimeScale);
    }
  }

  public hasDeathAnimation(): boolean {
    return this.sharedRig ? this.sharedRig.hasDeathAnimation() : Boolean(this.glbActions.die);
  }

  public getDeathAnimationDurationSec(): number {
    return this.sharedRig
      ? this.sharedRig.getDeathAnimationDurationSec()
      : (this.glbActions.die?.getClip().duration ?? 0);
  }

  public setDeathAnimationTimeScale(timeScale: number): void {
    this.deathTimeScale = Math.max(0.01, timeScale);
    if (this.glbActions.die) {
      this.glbActions.die.setEffectiveTimeScale(this.deathTimeScale);
    }
  }

  public isDeathAnimationFinished(): boolean {
    if (!this.hasDeathAnimation()) return true;
    if (this.animState !== 'die') return false;
    const durMs = (this.getDeathAnimationDurationSec() * 1000) / Math.max(0.01, this.deathTimeScale);
    return durMs <= 0 || this.animTimer >= durMs;
  }

  public isUsingSharedRig(): boolean {
    return this.sharedRig !== null;
  }

  private detachFromSharedRig(): void {
    if (!this.sharedRig || !this.detachRigFactory) return;
    const oldModel = this.model;
    const oldVisible = oldModel.visible;
    this.sharedRig.unregisterStaticProxiesUnder(oldModel);
    this.object3D.remove(oldModel);
    this.sharedRig = null;

    const privateModel = this.detachRigFactory();
    privateModel.scale.multiplyScalar(this.baseScale);
    privateModel.visible = oldVisible;
    this.model = privateModel;
    this.object3D.add(this.model);
    this.glbActions = {};
    this.activeGlbAction = null;
    this.initGlbAnimations();
    if (this.glbActions.die) {
      this.glbActions.die.setEffectiveTimeScale(this.deathTimeScale);
    }
  }

  public setAnimOffsetMs(offsetMs: number): void {
    this.animOffsetMs = offsetMs;
  }

  public get mesh(): THREE.Mesh {
    if ((this.model as THREE.Mesh).isMesh) {
      return this.model as THREE.Mesh;
    }
    let found: THREE.Mesh | null = null;
    this.model.traverse((child) => {
      if (!found && (child as THREE.Mesh).isMesh) {
        found = child as THREE.Mesh;
      }
    });
    return found ?? (this.model as unknown as THREE.Mesh);
  }

  public get material(): THREE.Material {
    const m = this.mesh;
    if (m && m.material) {
      return Array.isArray(m.material) ? m.material[0] : m.material;
    }
    return new THREE.MeshBasicMaterial();
  }

  private cacheArticulatedParts(): void {
    this.model.traverse((child) => {
      switch (child.name) {
        case 'Torso':
          this.torsoPart = child;
          break;
        case 'Head':
          this.headPart = child;
          break;
        case 'Arm_L':
          this.armLPart = child;
          break;
        case 'Arm_R':
          this.armRPart = child;
          break;
        case 'Leg_L':
          this.legLPart = child;
          break;
        case 'Leg_R':
          this.legRPart = child;
          break;
        case 'Weapon':
          this.weaponPart = child;
          break;
        case 'Shield':
          this.shieldPart = child;
          break;
        case 'Horse_Leg_Front_L':
          this.horseFrontLPart = child;
          break;
        case 'Horse_Leg_Front_R':
          this.horseFrontRPart = child;
          break;
        case 'Horse_Leg_Rear_L':
          this.horseRearLPart = child;
          break;
        case 'Horse_Leg_Rear_R':
          this.horseRearRPart = child;
          break;
      }
      if (
        child.name === 'Head' ||
        child.name === 'Arm_L' ||
        child.name === 'Arm_R' ||
        child.name === 'Leg_L' ||
        child.name === 'Leg_R' ||
        child.name === 'Weapon' ||
        child.name === 'Shield' ||
        child.name === 'Torso' ||
        child.name.startsWith('Horse_Leg_')
      ) {
        this.restRotations.set(child, child.rotation.clone());
      }
    });

    this.isMounted =
      this.horseFrontLPart !== null ||
      this.model.name === 'Root' ||
      this.model.name.toLowerCase().includes('horse') ||
      (this.model.userData?.unitKey === 'armored_knight');
  }

  private resetLimbRotations(): void {
    this.restRotations.forEach((euler, part) => {
      part.rotation.copy(euler);
    });
  }

  public setFacing(direction: HexDirection, _cameraFacing: boolean = false): void {
    // In Three.js right-handed coordinates (+X = East, +Y = Up, +Z = South),
    // rotating local forward (+X) by rotation.y = theta produces world direction (cos(theta), 0, -sin(theta)).
    // Thus theta = (2*PI - worldAngle) % (2*PI):
    const angleMap: Record<HexDirection, number> = {
      [HexDirection.EAST]: 0,
      [HexDirection.NORTHEAST]: Math.PI / 3,
      [HexDirection.NORTHWEST]: (2 * Math.PI) / 3,
      [HexDirection.WEST]: Math.PI,
      [HexDirection.SOUTHWEST]: (4 * Math.PI) / 3,
      [HexDirection.SOUTHEAST]: (5 * Math.PI) / 3,
      [HexDirection.NONE]: 0,
    };
    const targetAngle = angleMap[direction] ?? 0;
    this.object3D.rotation.y = targetAngle;
  }

  public playAnimation(state: UnitAnimationState, durationMs: number = 500): void {
    this.animState = state;
    this.animTimer = 0;
    this.animDuration = durationMs;

    if (this.sharedRig) {
      if (state === 'die') {
        // Lazily detach into a private skeleton/mixer only for this dying soldier
        this.detachFromSharedRig();
      } else {
        // Shared squad rig drives idle/walk/attack/rest once per phase bucket
        return;
      }
    }

    if (this.glbMixer) {
      const next = this.glbActions[state] ?? this.glbActions.idle;
      if (next && (state === 'attack_ranged' || state === 'attack_melee')) {
        const clipMs = Math.ceil((next.getClip()?.duration ?? 0) * 1000);
        if (clipMs > this.animDuration) {
          this.animDuration = clipMs;
        }
      }
      const scale = state === 'walk' ? this.moveTimeScale : state === 'die' ? this.deathTimeScale : 1;
      if (next && next !== this.activeGlbAction) {
        next.reset().setEffectiveTimeScale(scale).setEffectiveWeight(1).play();
        if (this.activeGlbAction) {
          this.activeGlbAction.crossFadeTo(next, 0.15, false);
        }
        this.activeGlbAction = next;
      } else if (next && (state === 'attack_melee' || state === 'attack_ranged' || state === 'rest')) {
        next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
      } else if (next && state === 'walk') {
        next.setEffectiveTimeScale(scale);
      }
      this.idleAccumMs = 0;
      this.glbMixer.update(0);
      markSubtreeSkeletonsDirty(this.glbSkeletons);
      return;
    }

    if (state === 'idle') {
      this.model.position.set(0, 0, 0);
      this.model.rotation.set(0, 0, 0);
      this.model.scale.set(this.baseScale, this.baseScale, this.baseScale);
      this.resetLimbRotations();
    }
  }

  private currentOpacity: number = 1.0;

  public setCasualtyFade(opacity: number): void {
    const clamped = Math.max(0, Math.min(1, opacity));
    this.model.visible = clamped > 0;
    if (Math.abs(clamped - this.currentOpacity) < 1e-4) {
      return;
    }
    this.currentOpacity = clamped;

    const isOpaque = clamped >= 1.0;
    this.model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.material) {
          const curMat = mesh.material as THREE.Material;
          if (!isOpaque && curMat.userData?.isSharedAsset) {
            const clonedMat = curMat.clone();
            clonedMat.userData = { ...curMat.userData, isSharedAsset: false };
            mesh.material = clonedMat;
          }
          const mat = mesh.material as THREE.Material;
          const nextTransparent = !isOpaque;
          if (mat.transparent !== nextTransparent) {
            mat.transparent = nextTransparent;
            mat.needsUpdate = true;
          }
          mat.opacity = clamped;
        }
      }
    });
  }

  public update(deltaMs: number): void {
    this.animTimer += deltaMs;

    // Bound soldiers share their squad's animated skeleton rigs (updated once per bucket)
    if (this.sharedRig) {
      return;
    }

    if (this.glbMixer) {
      // Sleep hidden units
      if (!this.object3D.visible || !this.model.visible) {
        return;
      }
      // Sleep finished death animations (static corpses need zero mixer updates)
      if (this.animState === 'die') {
        const durMs = (this.getDeathAnimationDurationSec() * 1000) / Math.max(0.01, this.deathTimeScale);
        if (durMs > 0 && this.animTimer - deltaMs >= durMs) {
          return;
        }
      }
      // Throttle slow idle stance updates (~25 Hz); active states run at full frame rate
      if (this.animState === 'idle') {
        this.idleAccumMs += deltaMs;
        if (this.idleAccumMs < IDLE_MIXER_THROTTLE_MS) {
          return;
        }
        const stepSec = this.idleAccumMs / 1000;
        this.idleAccumMs = 0;
        this.glbMixer.update(stepSec);
        this.glbMixerUpdateCount++;
        markSubtreeSkeletonsDirty(this.glbSkeletons);
        return;
      }

      this.glbMixer.update(deltaMs / 1000);
      this.glbMixerUpdateCount++;
      markSubtreeSkeletonsDirty(this.glbSkeletons);
      if (
        this.animState !== 'walk' &&
        this.animState !== 'die' &&
        this.animDuration > 0 &&
        this.animTimer >= this.animDuration
      ) {
        this.playAnimation('idle');
      }
      return;
    }
    const sec = (this.animTimer + this.animOffsetMs) / 1000;

    switch (this.animState) {
      case 'idle': {
        // Reduced vertical movement to half (0.01 instead of 0.02) and speed slowed by 50% (1.5 rad/s instead of 3.0 rad/s)
        const breath = Math.sin(sec * 1.5) * 0.01;
        this.model.scale.set(
          this.baseScale * (1.0 - breath * 0.5),
          this.baseScale * (1.0 + breath),
          this.baseScale * (1.0 - breath * 0.5)
        );
        this.model.position.y = breath * 0.5;
        if (this.armRPart) {
          const restZ = this.restRotations.get(this.armRPart)?.z ?? 0;
          this.armRPart.rotation.z = restZ + Math.sin(sec * 1.25) * 0.02;
        }
        if (this.armLPart) {
          const restZ = this.restRotations.get(this.armLPart)?.z ?? 0;
          this.armLPart.rotation.z = restZ - Math.sin(sec * 1.25) * 0.015;
        }
        break;
      }

      case 'walk': {
        if (this.isMounted) {
          // Cavalry gallop / trot animation
          const stride = Math.sin(sec * 10.0);
          const bounce = Math.abs(stride) * 0.08;
          const pitch = Math.sin(sec * 10.0) * 0.05;
          const roll = Math.cos(sec * 5.0) * 0.03;

          this.model.position.y = bounce;
          this.model.rotation.z = pitch;
          this.model.rotation.x = roll;

          // Diagonal pairs trot/gallop gait for horse legs
          if (this.horseFrontLPart) {
            const rz = this.restRotations.get(this.horseFrontLPart)?.z ?? 0;
            this.horseFrontLPart.rotation.z = rz + stride * 0.52;
          }
          if (this.horseRearRPart) {
            const rz = this.restRotations.get(this.horseRearRPart)?.z ?? 0;
            this.horseRearRPart.rotation.z = rz + stride * 0.48;
          }
          if (this.horseFrontRPart) {
            const rz = this.restRotations.get(this.horseFrontRPart)?.z ?? 0;
            this.horseFrontRPart.rotation.z = rz - stride * 0.52;
          }
          if (this.horseRearLPart) {
            const rz = this.restRotations.get(this.horseRearLPart)?.z ?? 0;
            this.horseRearLPart.rotation.z = rz - stride * 0.48;
          }

          // Knight rider absorbs motion in saddle: rider torso counter-pitches, arms sway, legs stay in stirrups
          if (this.torsoPart) {
            const rz = this.restRotations.get(this.torsoPart)?.z ?? 0;
            this.torsoPart.rotation.z = rz - pitch * 0.6;
          }
          if (this.armRPart) {
            const rz = this.restRotations.get(this.armRPart)?.z ?? 0;
            this.armRPart.rotation.z = rz + stride * 0.35;
          }
          if (this.armLPart) {
            const rz = this.restRotations.get(this.armLPart)?.z ?? 0;
            this.armLPart.rotation.z = rz - stride * 0.20;
          }
        } else {
          const stride = Math.sin(sec * 10.0);
          const bounce = Math.abs(stride) * 0.08;
          const tilt = stride * 0.06;
          this.model.position.y = bounce;
          this.model.rotation.z = tilt;
          this.model.rotation.x = stride * 0.04;

          if (this.legLPart) this.legLPart.rotation.z = stride * 0.52;
          if (this.legRPart) this.legRPart.rotation.z = -stride * 0.52;
          if (this.armLPart) this.armLPart.rotation.z = -stride * 0.42;
          if (this.armRPart) this.armRPart.rotation.z = stride * 0.42;
        }
        break;
      }

      case 'attack_melee': {
        const progress = Math.min(1, this.animTimer / Math.max(1, this.animDuration));
        if (progress < 0.35) {
          const p = progress / 0.35;
          this.model.position.x = Math.sin(p * Math.PI * 0.5) * 0.45;
          this.model.rotation.z = -p * 0.25;
          if (this.armRPart) this.armRPart.rotation.z = p * 1.15;
          if (this.armLPart) this.armLPart.rotation.z = -p * 0.35;
          if (this.isMounted) {
            if (this.horseFrontLPart) this.horseFrontLPart.rotation.z = -p * 0.35;
            if (this.horseFrontRPart) this.horseFrontRPart.rotation.z = -p * 0.35;
          }
        } else {
          const p = (progress - 0.35) / 0.65;
          this.model.position.x = Math.cos(p * Math.PI * 0.5) * 0.45;
          this.model.rotation.z = -(1.0 - p) * 0.25;
          if (this.armRPart) this.armRPart.rotation.z = (1.0 - p) * -0.85;
          if (this.armLPart) this.armLPart.rotation.z = (1.0 - p) * -0.35;
          if (this.isMounted) {
            if (this.horseFrontLPart) this.horseFrontLPart.rotation.z = -(1.0 - p) * 0.35;
            if (this.horseFrontRPart) this.horseFrontRPart.rotation.z = -(1.0 - p) * 0.35;
          }
        }
        if (progress >= 1) this.playAnimation('idle');
        break;
      }

      case 'attack_ranged': {
        const progress = Math.min(1, this.animTimer / Math.max(1, this.animDuration));
        if (progress < 0.3) {
          const p = progress / 0.3;
          this.model.position.x = -p * 0.16;
          this.model.rotation.z = p * 0.14;
          if (this.armLPart) this.armLPart.rotation.z = p * 0.85;
          if (this.armRPart) this.armRPart.rotation.z = p * 0.65;
        } else if (progress < 0.6) {
          this.model.position.x = 0.08;
          this.model.position.y = 0.05;
          if (this.armLPart) this.armLPart.rotation.z = 0.85;
          if (this.armRPart) this.armRPart.rotation.z = -0.35;
        } else {
          this.model.position.set(0, 0, 0);
          this.model.rotation.set(0, 0, 0);
          this.resetLimbRotations();
        }
        if (progress >= 1) this.playAnimation('idle');
        break;
      }

      case 'hit': {
        const progress = Math.min(1, this.animTimer / Math.max(1, this.animDuration));
        const shake = Math.sin(this.animTimer * 0.06) * 0.08 * (1.0 - progress);
        this.model.position.z = shake;
        this.model.rotation.y = shake * 2.0;
        this.model.position.x = -(1.0 - progress) * 0.15;
        if (this.headPart) this.headPart.rotation.z = -0.25 * (1.0 - progress);
        if (progress >= 1) this.playAnimation('idle');
        break;
      }

      case 'die': {
        const progress = Math.min(1, this.animTimer / Math.max(1, this.animDuration));
        this.model.rotation.z = -progress * (Math.PI * 0.45);
        this.model.position.y = -progress * 0.3;
        this.setCasualtyFade(1.0 - progress);
        break;
      }

      case 'rest': {
        const breath = Math.sin(sec * 2.0) * 0.04;
        this.model.position.y = breath;
        break;
      }

      case 'panicked': {
        const tremble = (Math.random() - 0.5) * 0.03;
        this.model.position.x = tremble;
        this.model.rotation.z = tremble * 3.0;
        if (this.armLPart) this.armLPart.rotation.z = 0.7 + tremble * 5.0;
        if (this.armRPart) this.armRPart.rotation.z = 0.7 - tremble * 5.0;
        break;
      }
    }
  }

  public dispose(): void {
    if (this.sharedRig) {
      this.sharedRig.unregisterStaticProxiesUnder(this.model);
      this.sharedRig = null;
    }
    if (this.glbMixer) {
      this.glbMixer.stopAllAction();
      this.glbMixer.uncacheRoot(this.model);
      this.glbMixer = null;
    }
    this.model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.geometry && !mesh.geometry.userData?.isSharedAsset) {
          mesh.geometry.dispose();
        }
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => {
            if (!m.userData?.isSharedAsset) m.dispose();
          });
        } else if (mesh.material && !mesh.material.userData?.isSharedAsset) {
          mesh.material.dispose();
        }
      }
    });
  }
}
