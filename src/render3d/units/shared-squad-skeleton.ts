import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { UnitAnimationState } from '../types';

/**
 * Default update interval (ms) for throttled idle skeletal animations (~25 Hz).
 * Active states (walk, attack_melee, attack_ranged, rest, die) always update at full frame rate.
 */
export const IDLE_MIXER_THROTTLE_MS = 40;

/**
 * Maximum number of shared animated skeleton phase buckets per squad.
 * Keeps visual variety (2-3 staggered breathing phases) while eliminating 75-85% of per-soldier mixers.
 */
export const MAX_SHARED_SKELETONS_PER_SQUAD = 3;

const DIRTY_GUARD_INSTALLED = Symbol('skeletonDirtyGuardInstalled');
const SKELETON_DIRTY_FLAG = Symbol('skeletonDirty');

/**
 * Wraps `THREE.Skeleton.update()` so bone matrix multiplication and GPU `boneTexture`
 * uploads (`texSubImage2D`) only execute when the skeleton has actually been marked dirty
 * by an `AnimationMixer` update. Subsequent draw calls (additional primitives, shadow pass,
 * or other soldiers sharing the same skeleton) reuse the already-updated GPU bone texture.
 */
export function installSkeletonDirtyGuard(skeleton: THREE.Skeleton): void {
  const anySkel = skeleton as any;
  if (anySkel[DIRTY_GUARD_INSTALLED]) return;
  anySkel[DIRTY_GUARD_INSTALLED] = true;
  anySkel[SKELETON_DIRTY_FLAG] = true;

  const originalUpdate = skeleton.update.bind(skeleton);
  skeleton.update = function guardedSkeletonUpdate(): void {
    if (!anySkel[SKELETON_DIRTY_FLAG]) return;
    originalUpdate();
    anySkel[SKELETON_DIRTY_FLAG] = false;
  };
}

export function markSkeletonDirty(skeleton: THREE.Skeleton): void {
  const anySkel = skeleton as any;
  anySkel[SKELETON_DIRTY_FLAG] = true;
}

export function installSkeletonDirtyGuardsInSubtree(root: THREE.Object3D): THREE.Skeleton[] {
  const skeletons: THREE.Skeleton[] = [];
  const seen = new Set<THREE.Skeleton>();
  root.traverse((node) => {
    const skel = (node as THREE.SkinnedMesh).skeleton;
    if ((node as THREE.SkinnedMesh).isSkinnedMesh && skel && !seen.has(skel)) {
      seen.add(skel);
      installSkeletonDirtyGuard(skel);
      skeletons.push(skel);
    }
  });
  return skeletons;
}

export function markSubtreeSkeletonsDirty(skeletons: readonly THREE.Skeleton[]): void {
  for (let i = 0; i < skeletons.length; i++) {
    markSkeletonDirty(skeletons[i]);
  }
}

interface AttachedStaticProxy {
  target: THREE.Mesh;
  source: THREE.Mesh;
}

/**
 * Manages a single detached identity-space animated rig (`driverRoot`, `AnimationMixer`,
 * and dirty-guarded `Skeleton`s) shared across multiple soldiers in a squad.
 */
export class SharedSkeletonRig {
  public readonly driverRoot: THREE.Object3D;
  public readonly mixer: THREE.AnimationMixer;
  public readonly clips: THREE.AnimationClip[];
  public readonly donorSkinnedMeshes: THREE.SkinnedMesh[] = [];
  public readonly donorStaticMeshes: THREE.Mesh[] = [];
  public readonly uniqueSkeletons: THREE.Skeleton[] = [];

  private readonly actions: Partial<Record<UnitAnimationState, THREE.AnimationAction>> = {};
  private activeAction: THREE.AnimationAction | null = null;
  private animState: UnitAnimationState = 'idle';
  private animTimer: number = 0;
  private animDuration: number = 0;
  private moveTimeScale: number = 1;
  private idleAccumMs: number = 0;
  private readonly attachedStaticProxies: AttachedStaticProxy[] = [];
  public mixerUpdateCount: number = 0;

  constructor(
    templateScene: THREE.Object3D,
    clips: THREE.AnimationClip[],
    initialPhaseFraction: number = 0,
    staggerOffsetMs: number = 0
  ) {
    this.clips = clips;
    this.driverRoot = SkeletonUtils.clone(templateScene);
    // Keep driver at identity so bone.matrixWorld is purely character-local
    this.driverRoot.position.set(0, 0, 0);
    this.driverRoot.rotation.set(0, 0, 0);
    this.driverRoot.scale.set(1, 1, 1);
    this.driverRoot.updateMatrixWorld(true);

    const seenSkeletons = new Set<THREE.Skeleton>();
    this.driverRoot.traverse((node) => {
      if ((node as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = node as THREE.SkinnedMesh;
        this.donorSkinnedMeshes.push(sm);
        if (sm.skeleton && !seenSkeletons.has(sm.skeleton)) {
          seenSkeletons.add(sm.skeleton);
          installSkeletonDirtyGuard(sm.skeleton);
          this.uniqueSkeletons.push(sm.skeleton);
        }
      } else if ((node as THREE.Mesh).isMesh) {
        this.donorStaticMeshes.push(node as THREE.Mesh);
      }
    });

    this.mixer = new THREE.AnimationMixer(this.driverRoot);
    this.initActions();

    // Start in idle at staggered phase fraction
    if (this.actions.idle) {
      this.actions.idle.play();
      this.activeAction = this.actions.idle;
      const dur = this.actions.idle.getClip().duration || 0;
      const startSec = dur > 0 ? (initialPhaseFraction % 1) * dur : 0;
      this.mixer.update(startSec);
    } else {
      this.mixer.update(0);
    }

    this.idleAccumMs = staggerOffsetMs % IDLE_MIXER_THROTTLE_MS;
    this.syncDriverTransforms();
  }

  private initActions(): void {
    const findClip = (exact: string, pattern: RegExp) =>
      this.clips.find((c) => c.name === exact) ?? this.clips.find((c) => pattern.test(c.name));

    const idleClip = findClip('idle_stance', /^idle/i) ?? this.clips[0];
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
      const action = this.mixer.clipAction(idleClip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      this.actions.idle = action;
    }
    if (walkClip) {
      const action = this.mixer.clipAction(walkClip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      this.actions.walk = action;
    }
    if (attackClip) {
      const action = this.mixer.clipAction(attackClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.attack_melee = action;
    }
    if (rangedAttackClip) {
      const action = this.mixer.clipAction(rangedAttackClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.attack_ranged = action;
    }
    if (defendClip) {
      const action = this.mixer.clipAction(defendClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.rest = action;
    }
    if (deathClip) {
      const action = this.mixer.clipAction(deathClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.die = action;
    }
  }

  public registerStaticProxy(target: THREE.Mesh, sourceIndex: number): void {
    const source = this.donorStaticMeshes[sourceIndex];
    if (!source) return;
    target.matrixAutoUpdate = false;
    target.matrix.copy(source.matrixWorld);
    target.matrixWorldNeedsUpdate = true;
    this.attachedStaticProxies.push({ target, source });
  }

  public unregisterStaticProxiesUnder(root: THREE.Object3D): void {
    const owned = new Set<THREE.Object3D>();
    root.traverse((obj) => owned.add(obj));
    for (let i = this.attachedStaticProxies.length - 1; i >= 0; i--) {
      if (owned.has(this.attachedStaticProxies[i].target)) {
        this.attachedStaticProxies.splice(i, 1);
      }
    }
  }

  public hasMoveAnimation(): boolean {
    return Boolean(this.actions.walk);
  }

  public getMoveAnimationDurationSec(): number {
    return this.actions.walk?.getClip().duration ?? 0;
  }

  public setMoveAnimationTimeScale(timeScale: number): void {
    this.moveTimeScale = Math.max(0.01, timeScale);
    if (this.actions.walk) {
      this.actions.walk.setEffectiveTimeScale(this.moveTimeScale);
    }
  }

  public hasDeathAnimation(): boolean {
    return Boolean(this.actions.die);
  }

  public getDeathAnimationDurationSec(): number {
    return this.actions.die?.getClip().duration ?? 0;
  }

  public getAnimState(): UnitAnimationState {
    return this.animState;
  }

  public playAnimation(state: UnitAnimationState, durationMs: number = 500): void {
    this.animState = state;
    this.animTimer = 0;
    this.animDuration = durationMs;

    const next = this.actions[state] ?? this.actions.idle;
    if (next && (state === 'attack_ranged' || state === 'attack_melee')) {
      const clipMs = Math.ceil((next.getClip()?.duration ?? 0) * 1000);
      if (clipMs > this.animDuration) {
        this.animDuration = clipMs;
      }
    }
    const scale = state === 'walk' ? this.moveTimeScale : 1;
    if (next && next !== this.activeAction) {
      next.reset().setEffectiveTimeScale(scale).setEffectiveWeight(1).play();
      if (this.activeAction) {
        this.activeAction.crossFadeTo(next, 0.15, false);
      }
      this.activeAction = next;
    } else if (next && (state === 'attack_melee' || state === 'attack_ranged' || state === 'rest')) {
      next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    } else if (next && state === 'walk') {
      next.setEffectiveTimeScale(scale);
    }
    // Apply immediately so the pose updates on state transition without waiting for throttle
    this.idleAccumMs = 0;
    this.mixer.update(0);
    this.syncDriverTransforms();
  }

  private syncDriverTransforms(): void {
    this.driverRoot.updateMatrixWorld(true);
    markSubtreeSkeletonsDirty(this.uniqueSkeletons);
    for (let i = 0; i < this.attachedStaticProxies.length; i++) {
      const proxy = this.attachedStaticProxies[i];
      proxy.target.matrix.copy(proxy.source.matrixWorld);
      proxy.target.matrixWorldNeedsUpdate = true;
    }
  }

  public update(deltaMs: number): void {
    this.animTimer += deltaMs;

    if (this.animState === 'idle') {
      this.idleAccumMs += deltaMs;
      if (this.idleAccumMs < IDLE_MIXER_THROTTLE_MS) {
        return;
      }
      const stepSec = this.idleAccumMs / 1000;
      this.idleAccumMs = 0;
      this.mixer.update(stepSec);
      this.mixerUpdateCount++;
      this.syncDriverTransforms();
      return;
    }

    // Active states (walk, attack, rest) always update at full frame rate
    this.mixer.update(deltaMs / 1000);
    this.mixerUpdateCount++;
    this.syncDriverTransforms();

    if (
      this.animState !== 'walk' &&
      this.animState !== 'die' &&
      this.animDuration > 0 &&
      this.animTimer >= this.animDuration
    ) {
      this.playAnimation('idle');
    }
  }

  public dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.driverRoot);
    this.attachedStaticProxies.length = 0;
    for (const skel of this.uniqueSkeletons) {
      skel.dispose();
    }
  }
}
