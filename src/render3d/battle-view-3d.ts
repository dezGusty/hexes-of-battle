import * as THREE from 'three';
import { Battle, DamagePreviewResult, InputState, MapRenderUpdate, RangedAttackData } from '../battle';
import { HexDirection, HexFlankStatus, HexMap, checkFlankingStatus } from '../shared/hex-map';
import { Coords } from '../shared';
import { PinchGestureHandler } from '../shared/pinch-gesture-handler';
import { Creature, CreatureType } from '../battle/creature';
import { BattleActionType } from '../battle/battle-action';
import { CPUPlayer } from '../battle/cpu-player';
import { BattleSettings } from '../battle/settings';
import { ThreeSceneManager } from './three-scene-manager';
import { ThreeRendererHost } from './three-renderer-host';
import { setUnitRimLightingEnabled, isUnitRimLightingEnabled } from './units/unit-rim-lighting';
import { HexBoard3D } from './hex-board-3d';
import { SquadVisual3D } from './units/squad-visual-3d';
import type { IUnitVisual } from './units/unit-visual-interface';
import { UnitVisualFactory } from './units/unit-visual-factory';
import { ProjectileSystem3D } from './projectiles/projectile-system-3d';
import { BattleHexMapPath } from '../battle/battle-hex-map-path';
import { ThreeSceneDebugger } from './debug/three-scene-debugger';
import { ExhaustionState } from '../battle/combat-rules';
import { ISoundSystem, SoundCategory, SoundType } from '../battle/sound-system';
import { BattleLocationType } from './decorations/battle-environment-3d';
import { WeatherType } from '../ui/weather-dropdown';

export interface BattleView3DEvents {
  onNextTurn: () => void;
  onNextUnit: () => void;
  onReset: () => void;
  onRest: () => void;
  onActiveAbility1?: () => void;
  onToggleStats?: () => void;
}

export class BattleView3D {
  public readonly sceneManager: ThreeSceneManager;
  public readonly hexBoard: HexBoard3D;
  public readonly projectileSystem: ProjectileSystem3D = new ProjectileSystem3D();
  public readonly visualFactory: UnitVisualFactory;
  public readonly sceneDebugger?: ThreeSceneDebugger;

  public readonly squadVisuals: Map<string, SquadVisual3D> = new Map();
  public readonly battle: Battle;
  public readonly container: HTMLElement;
  private hexMap: HexMap;
  private settings: BattleSettings;

  // Interaction & Input State
  private hoveredHex: Coords | null = null;
  private hoveredDirection: HexDirection = HexDirection.NONE;
  private targetHoverHex: Coords | null = null;
  private targetHoverDuration: number = 0;
  private isPointerDown: boolean = false;
  private isCtrlPressed: boolean = false;
  private lastPointerPos: Coords = { x: 0, y: 0 };
  private pointerButton: number = 0;
  private rightClickCanceledAbility: boolean = false;

  // Events callback
  private events?: BattleView3DEvents;
  private hud?: any;
  private getStageInfo?: () => { offset: Coords; scale: Coords };

  // Bound event listeners for cleanup
  private boundPointerDown?: (e: PointerEvent) => void;
  private boundPointerUp?: (e: PointerEvent) => void;
  private boundPointerMove?: (e: PointerEvent) => void;
  private boundWheel?: (e: WheelEvent) => void;
  private boundClick?: (e: MouseEvent) => void;
  private boundContextMenu?: (e: MouseEvent) => void;
  private boundKeyDown?: (e: KeyboardEvent) => void;
  private boundKeyUp?: (e: KeyboardEvent) => void;
  private boundBlur?: () => void;
  private pinchHandler?: PinchGestureHandler;

  // Mobile single-finger drag-to-action gesture tracking
  private touchDragSourceHex: Coords | null = null;
  private isTouchDraggingAction: boolean = false;
  private touchDragStartPos: Coords | null = null;
  private suppressNextClick: boolean = false;

  // Active keyboard navigation keys
  private pressedKeys: Set<string> = new Set();
  private lastRangedAttackTimes: Map<string, number> = new Map();
  public cameraPanSpeed: number = 16.0; // world units per second
  public cameraRotateSpeed: number = 2.2; // radians per second
  public soundSystem?: ISoundSystem;
  private corpsesGroup: THREE.Group = new THREE.Group();
  private corpseVisuals: Array<{ visual: IUnitVisual; elapsedMs: number; durationMs: number }> = [];
  private showDeadUnits: boolean = false;

  public setSoundSystem(soundSystem: ISoundSystem): void {
    this.soundSystem = soundSystem;
  }

  constructor(
    container: HTMLElement,
    hexMap: HexMap,
    battle: Battle,
    settings: BattleSettings,
    _cpuPlayer?: CPUPlayer,
    unitsCatalogImage?: HTMLImageElement,
    spriteFrames?: Record<string, any>,
    sharedRendererHost?: ThreeRendererHost
  ) {
    this.hexMap = hexMap;
    this.battle = battle;
    this.settings = settings;
    this.container = container;

    this.sceneManager = new ThreeSceneManager(container, sharedRendererHost, {
      internalResolutionScaling: this.settings.internalResolutionScaling,
      // Tilt camera up by 2 clicks (-0.1 each), zoom in by 2 clicks (-4.0 total), and shift slightly south (+Z, same as 's')
      initialPitch: Math.PI * 0.32 - 0.2,
      initialDistance: 14.0,
      initialTarget: { x: 0, y: 0, z: 1.5 },
    });
    this.sceneManager.setSkyboxTheme(this.battle.getMajorTerrainType());
    this.sceneManager.setWeather(this.settings.weather ?? WeatherType.NONE);
    this.sceneManager.setTiltShiftEnabled(this.settings.tiltShift ?? true);
    setUnitRimLightingEnabled(this.settings.unitRimLighting ?? true);
    this.hexBoard = new HexBoard3D(this.hexMap, {
      showGrid: settings.hex.showGrid,
      borderThickness: settings.hex.gridBorderThickness,
      borderColor: settings.hex.gridBorderColor,
      showCoords: settings.debug.showCoords,
      coordsFontSize: settings.debug.coordsFontSize,
      coordsFontFamily: settings.debug.coordsFontFamily,
      coordsColor: settings.debug.coordsColor,
      coordsStrokeColor: settings.debug.coordsStrokeColor,
      coordsStrokeWidth: settings.debug.coordsStrokeWidth,
      getTerrain: (x, y) => this.battle.getTerrainAt({ x, y }),
      getRetreatPoints: (armyIndex) => this.battle.getRetreatPoints(armyIndex),
      getArmyBanner: (armyIndex) => this.battle.getBannerForArmy(armyIndex),
      majorTerrainType: this.battle.getMajorTerrainType(),
      getMajorTerrainType: () => this.battle.getMajorTerrainType(),
      getWindState: () => this.battle.getWindState(),
      simpleTrees: settings.simpleTrees ?? false,
    });
    this.sceneManager.scene.add(this.hexBoard.group);
    this.sceneManager.scene.add(this.projectileSystem.group);
    this.corpsesGroup.name = 'BattleCorpses';
    this.showDeadUnits = settings.showDeadUnits ?? false;
    this.corpsesGroup.visible = this.showDeadUnits;
    this.sceneManager.scene.add(this.corpsesGroup);

    this.visualFactory = new UnitVisualFactory({
      unitsImage: unitsCatalogImage,
      spriteFrames,
      getArmyBanner: (armyIndex) => this.battle.getBannerForArmy(armyIndex),
    });

    this.setupPointerEvents(container);
    this.setupKeyboardControls();
    this.syncAllSquads();

    // Initialize 3D Scene Debugger
    this.sceneDebugger = new ThreeSceneDebugger(this.sceneManager, this, {
      autoOpen: settings.debug.showSceneInspector,
      hotkey: 'F2',
      onToggle: (visible) => {
        this.settings.debug.showSceneInspector = visible;
        this.settings.save();
      },
    });

    this.applyHardwareCursorVisibility(this.settings.hideHardwareCursor);
  }

  public setHud(hud: any, getStageInfo: () => { offset: Coords; scale: Coords }): void {
    this.hud = hud;
    this.getStageInfo = getStageInfo;
    if (this.hud) {
      if (this.hud.battleMenuPanel) {
        this.hud.battleMenuPanel.setWeather(this.settings.weather);
      }
      this.hud.onShowEnemyStats = (creature: Creature) => {
        this.updateEnemyRangePerimeter(creature);
      };
      this.hud.onHideEnemyStats = () => {
        this.clearEnemyRangePerimeter();
      };
    }
  }

  public setWeather(weather: WeatherType): void {
    this.settings.weather = weather;
    this.settings.save();
    this.sceneManager.setWeather(weather);
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setWeather(weather);
    }
  }

  public getWeather(): WeatherType {
    return this.sceneManager.getWeather();
  }

  public setRimLightingEnabled(enabled: boolean): void {
    this.settings.unitRimLighting = enabled;
    this.settings.save();
    setUnitRimLightingEnabled(enabled);
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setRimLightingEnabled(enabled);
    }
  }

  public isRimLightingEnabled(): boolean {
    return isUnitRimLightingEnabled();
  }

  public setTiltShiftEnabled(enabled: boolean): void {
    this.settings.tiltShift = enabled;
    this.settings.save();
    this.sceneManager.setTiltShiftEnabled(enabled);
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setTiltShiftEnabled(enabled);
    }
  }

  public setInternalResolutionScaling(scaling: number): void {
    this.settings.setInternalResolutionScaling(scaling);
    this.settings.save();
    this.sceneManager.setInternalResolutionScaling(this.settings.internalResolutionScaling);
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setInternalResolutionScaling(this.settings.internalResolutionScaling);
    }
  }

  public isTiltShiftEnabled(): boolean {
    return this.sceneManager.isTiltShiftEnabled();
  }

  public setSimpleTreesEnabled(enabled: boolean): void {
    this.settings.simpleTrees = enabled;
    this.settings.save();
    this.hexBoard.setSimpleTreesEnabled(enabled);
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setSimpleTreesEnabled(enabled);
    }
  }

  public isSimpleTreesEnabled(): boolean {
    return this.hexBoard.isSimpleTreesEnabled();
  }

  public setShowDeadUnitsEnabled(enabled: boolean): void {
    this.showDeadUnits = enabled;
    this.settings.showDeadUnits = enabled;
    this.settings.save();
    this.corpsesGroup.visible = enabled;
    this.squadVisuals.forEach((squad) => {
      squad.setShowDeadUnits(enabled);
    });
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setShowDeadUnitsEnabled(enabled);
    }
  }

  public isShowDeadUnitsEnabled(): boolean {
    return this.showDeadUnits;
  }

  public setCorpseDurationSec(sec: number): void {
    this.settings.setCorpseDurationSec(sec);
    this.settings.save();
    const newDurationMs = this.settings.corpseDurationSec * 1000;
    for (const c of this.corpseVisuals) {
      c.durationMs = newDurationMs;
    }
    if (this.hud?.battleMenuPanel) {
      this.hud.battleMenuPanel.setCorpseDurationSec(this.settings.corpseDurationSec);
    }
  }

  private clearCorpses(): void {
    this.corpseVisuals.forEach((c) => {
      this.corpsesGroup.remove(c.visual.object3D);
      c.visual.dispose();
    });
    this.corpseVisuals = [];
  }

  public setGridVisible(visible: boolean): void {
    this.hexBoard.setGridVisible(visible);
    this.settings.hex.showGrid = visible;
    this.settings.save();
  }

  public setHealthbarsVisible(visible: boolean): void {
    this.settings.hex.showHealthbars = visible;
    this.settings.save();
    this.squadVisuals.forEach((squad) => {
      squad.setOverheadStatusVisible(visible);
    });
  }

  public setGridBorderThickness(thickness: number): void {
    this.hexBoard.setGridBorderThickness(thickness);
  }

  public setCoordsVisible(visible: boolean): void {
    this.hexBoard.setCoordsVisible(visible);
    this.settings.debug.showCoords = visible;
    this.settings.save();
  }

  public setShowDamageIndicators(show: boolean): void {
    this.settings.hex.showDamageIndicators = show;
    this.settings.save();
    this.squadVisuals.forEach((squad) => {
      squad.showDamageIndicators = show;
    });
  }

  public getAnimationSpeedMultiplier(): number {
    return this.settings.getAnimationSpeedMultiplier();
  }

  public setAnimationSpeed(speed: number): void {
    this.settings.setAnimationSpeed(speed);
    this.settings.save();
  }

  public setSceneInspectorVisible(visible: boolean): void {
    this.sceneDebugger?.setVisible(visible);
  }

  public toggleSceneInspector(): boolean {
    this.sceneDebugger?.toggle();
    return this.sceneDebugger?.isVisible() ?? false;
  }

  public applyHardwareCursorVisibility(hidden: boolean): void {
    const gameContainer =
      (typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('game')
        : null) || this.container;
    if (gameContainer) {
      if (hidden) {
        gameContainer.classList.add('hide-hardware-cursor');
        gameContainer.style.cursor = 'none';
      } else {
        gameContainer.classList.remove('hide-hardware-cursor');
        gameContainer.style.cursor = '';
      }
    }
  }

  public toggleHardwareCursor(): boolean {
    this.settings.hideHardwareCursor = !this.settings.hideHardwareCursor;
    this.settings.save();
    this.applyHardwareCursorVisibility(this.settings.hideHardwareCursor);
    this.hud?.setHardwareCursorHidden(this.settings.hideHardwareCursor);
    return this.settings.hideHardwareCursor;
  }

  public setZoomLevel(normalized: number): void {
    this.sceneManager.setZoomLevel(normalized);
  }

  public async loadAllAssets(): Promise<void> {
    await Promise.all([
      this.visualFactory.loadCatalogAssets('units_160x320.png', 'unitsspritesheet.json'),
      this.hexBoard.loadTerrainAssets('textures/terrain/'),
    ]);
    this.syncAllSquads();
  }

  public initialize(events: BattleView3DEvents): void {
    this.events = events;
  }

  public setCpuPlayer(_cpuPlayer: CPUPlayer): void {
    // No-op for 3D view
  }

  public syncAllSquads(): void {
    // Clear existing
    this.clearCorpses();
    this.squadVisuals.forEach((squad) => {
      this.sceneManager.scene.remove(squad.rootGroup);
      squad.dispose();
    });
    this.squadVisuals.clear();

    // Spawn squads for all creatures in battle
    this.battle.creatures.forEach((creature) => {
      if (!creature.isAlive) return;

      const squad = this.visualFactory.createSquadVisual(creature);
      squad.showDamageIndicators = this.settings.hex.showDamageIndicators;
      squad.setOverheadStatusVisible(this.settings.hex.showHealthbars);
      squad.setShowDeadUnits(this.showDeadUnits);
      squad.setOnCorpseReady((model) => {
        this.corpsesGroup.updateMatrixWorld(true);
        model.object3D.updateWorldMatrix(true, false);
        this.corpsesGroup.attach(model.object3D);
        model.object3D.visible = true;
        model.setCasualtyFade(1.0);
        this.corpseVisuals.push({
          visual: model,
          elapsedMs: 0,
          durationMs: (this.settings.corpseDurationSec ?? 10) * 1000,
        });
      });
      const worldPos = this.hexBoard.hexToWorldWithElevation(creature.position.x, creature.position.y, true);
      squad.rootGroup.position.copy(worldPos);
      squad.setFacing(creature.facingDirection);
      squad.onWalkStep = (movingSquad) => {
        if (!this.soundSystem?.playUnitMovementSteps) return;
        const unitKey = Creature.CREATURE_NAMES[movingSquad.creature.creatureType] ?? '';
        if (!unitKey) return;
        this.soundSystem.playUnitMovementSteps(
          unitKey,
          movingSquad.creature.aliveModelCount,
          movingSquad.creature.stats.model_count
        );
      };

      this.sceneManager.scene.add(squad.rootGroup);
      this.squadVisuals.set(creature.GUID.toString(), squad);
    });

    this.updateActiveUnitSelection();
    this.sceneDebugger?.refreshEntityList();
    this.sceneDebugger?.updateStats();
  }

  public removeSquad(guid: string): void {
    const squad = this.squadVisuals.get(guid);
    if (squad) {
      this.sceneManager.scene.remove(squad.rootGroup);
      squad.dispose();
      this.squadVisuals.delete(guid);
      if (this.sceneDebugger?.isVisible()) {
        this.sceneDebugger.refreshEntityList();
        this.sceneDebugger.updateStats();
      }
    }
  }

  public updateActiveUnitSelection(): void {
    const active = this.battle.getActiveCreature();
    const isAiTurn = Boolean(this.battle.isCurrentTurnAI?.());
    if (active && active.isAlive) {
      this.hexBoard.setSelectedUnitHex(active.position, active.facingDirection);

      if (isAiTurn) {
        // During enemy (CPU) turns, do not show reachable hexes or range perimeter by default;
        // overlays are only shown if explicitly inspected by the human player.
        this.hexBoard.clearReachOverlays();
        this.hexBoard.clearRangePerimeter();
      } else {
        // Highlight walkable and attackable tiles
        const walkable: Coords[] = [];
        const attackable: Coords[] = [];

        if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET && this.battle.abilityToApply) {
          for (let x = 0; x < this.hexMap.width; x++) {
            for (let y = 0; y < this.hexMap.height; y++) {
              const tileVal = this.battle.ability_reach_tiles[x]?.[y] ?? 0;
              const targetVal = this.battle.ability_reach_targets[x]?.[y] ?? 0;
              if (targetVal > 0 && this.battle.isTargetAllowedForAbility(this.battle.abilityToApply, active, { x, y })) {
                attackable.push({ x, y });
              } else if (tileVal > 0) {
                walkable.push({ x, y });
              }
            }
          }

          // Render range perimeter for active skill (e.g. throw-javelin)
          this.hexBoard.updateRangePerimeter(this.battle.ability_reach_tiles, 0xffaa33, 0.4);
        } else {
          for (let x = 0; x < this.hexMap.width; x++) {
            for (let y = 0; y < this.hexMap.height; y++) {
              const pathVal = this.battle.pathfinding_tiles[x]?.[y] ?? 0;
              const rangeVal = this.battle.rangereach_targets[x]?.[y] ?? 0;

              if (pathVal > 0 && pathVal !== BattleHexMapPath.CELL_ENEMY) {
                walkable.push({ x, y });
              } else if (pathVal === BattleHexMapPath.CELL_ENEMY || rangeVal === BattleHexMapPath.CELL_ENEMY) {
                attackable.push({ x, y });
              }
            }
          }

          // Render range perimeter for ranged squad weapon attacks (e.g. archers)
          if (
            active.live_stats.is_ranged &&
            active.live_stats.remaining_ammo > 0 &&
            active.exhaustionState !== ExhaustionState.DEPLETED &&
            !active.isPanickedOrRouting
          ) {
            this.hexBoard.updateRangePerimeter(this.battle.rangereach_tiles, 0x44aacc, 0.35);
          } else {
            this.hexBoard.clearRangePerimeter();
          }
        }

        this.hexBoard.updateReachOverlays(walkable, attackable);
      }
    } else {
      this.hexBoard.setSelectedUnitHex(null);
      this.hexBoard.clearReachOverlays();
      this.hexBoard.clearRangePerimeter();
      this.hexBoard.clearEnemyRangePerimeter();
      this.hexBoard.clearEnemyMovementOverlays();
    }

    this.updateEnemyRangePerimeter();
  }

  /**
   * Renders or clears the attack range outline/perimeter and movement range overlays
   * of the currently selected enemy squad.
   */
  public updateEnemyRangePerimeter(enemyCreature?: Creature | null): void {
    const creature = enemyCreature ?? this.hud?.getSelectedEnemyCreature();
    if (creature && creature.isAlive && !creature.isPanickedOrRouting) {
      if (creature.live_stats?.is_ranged && creature.live_stats.remaining_ammo > 0) {
        const enemyRangeMatrix = this.battle.getRangeMatrixForCreature(creature);
        this.hexBoard.updateEnemyRangePerimeter(enemyRangeMatrix, 0xff4444, 0.35);
      } else {
        this.hexBoard.clearEnemyRangePerimeter();
      }

      const enemyMoveCells = this.battle.getMovementReachForCreature(creature);
      this.hexBoard.updateEnemyMovementOverlays(enemyMoveCells, 0xff8c22, 0.28);
    } else {
      this.hexBoard.clearEnemyRangePerimeter();
      this.hexBoard.clearEnemyMovementOverlays();
    }
  }

  public clearEnemyRangePerimeter(): void {
    this.hexBoard.clearEnemyRangePerimeter();
    this.hexBoard.clearEnemyMovementOverlays();
  }

  private static readonly DEFAULT_ANIMATION_FPS = 24;
  public static readonly PROJECTILE_ARC_ANGLE_DEG = 35;
  public static readonly PROJECTILE_DURATION_MS = 320; // 50% faster than previous 480ms

  private static computeProjectileApexHeight(dist: number): number {
    const tanAngle = Math.tan((BattleView3D.PROJECTILE_ARC_ANGLE_DEG * Math.PI) / 180);
    return Math.max(0.5, (dist * tanAngle) / 4);
  }

  private getRangedProjectileDelayMs(attacker: Creature | undefined): number {
    if (!attacker) return 0;
    if (typeof attacker.rangedProjectileDelayMs === 'number' && attacker.rangedProjectileDelayMs > 0) {
      return attacker.rangedProjectileDelayMs;
    }
    if (typeof attacker.rangedProjectileDelayFrames === 'number' && attacker.rangedProjectileDelayFrames > 0) {
      return Math.round((attacker.rangedProjectileDelayFrames / BattleView3D.DEFAULT_ANIMATION_FPS) * 1000);
    }
    return 0;
  }

  public showRangedAttackVisuals(data: RangedAttackData): void {
    const releaseDelayBaseMs = this.getRangedProjectileDelayMs(data.attacker);

    const fireVolley = () => {
      const attackerSquad = this.squadVisuals.get(data.attacker.GUID.toString());
      const sourcePos = attackerSquad
        ? attackerSquad.rootGroup.position.clone()
        : this.hexBoard.hexToWorldWithElevation(data.attacker.position.x, data.attacker.position.y);

      if (attackerSquad) {
        attackerSquad.setFacing(data.attacker.facingDirection);
        attackerSquad.playAnimation('attack_ranged', Math.max(400, releaseDelayBaseMs + 500));
      }

      const spawnProjectilesAndSound = () => {
        const isSlinger = data.attacker?.creatureType === CreatureType.SLINGER;
        if (this.soundSystem) {
          const rangedSoundType = isSlinger ? SoundType.STONE : SoundType.ARROW;
          const shooterCount = Math.max(
            1,
            data.attacker?.aliveModelCount ?? data.projectiles?.length ?? 1
          );
          const maxSquadSize = Math.max(
            shooterCount,
            data.attacker?.maxModels ?? data.attacker?.stats?.model_count ?? shooterCount
          );
          if (isSlinger && this.soundSystem.playStoneVolley) {
            this.soundSystem.playStoneVolley(shooterCount, maxSquadSize);
          } else if (this.soundSystem.playRangedVolley) {
            this.soundSystem.playRangedVolley(rangedSoundType, shooterCount, maxSquadSize);
          } else if (this.soundSystem.playArrowVolley) {
            this.soundSystem.playArrowVolley(shooterCount, maxSquadSize, undefined, rangedSoundType);
          } else {
            this.soundSystem.play(SoundCategory.SOUND, rangedSoundType, true);
          }
        }

        // Build array of individual projectile trajectories with distinct destination hexes
        const projectiles = data.projectiles.map((p) => {
          const hitSquad = p.hitCreature ? this.squadVisuals.get(p.hitCreature.GUID.toString()) : undefined;
          const targetPos = hitSquad
            ? hitSquad.rootGroup.position.clone()
            : this.hexBoard.hexToWorldWithElevation(p.targetHex.x, p.targetHex.y);

          return {
            targetPos,
            sourcePos,
          };
        });

        const onImpact = () => {
          data.targetDamages.forEach(({ target, damage, flankStatus }) => {
            const targetSquad = this.squadVisuals.get(target.GUID.toString());
            this.applyDamageVisuals(targetSquad, damage, flankStatus);
          });
        };

        const avgTargetPos = projectiles.length > 0 ? projectiles[0].targetPos : sourcePos;
        const dist = sourcePos.distanceTo(avgTargetPos);

        this.projectileSystem.spawnVolley({
          sourcePos,
          projectiles,
          projectileType: isSlinger ? 'stone' : 'arrow',
          durationMs: BattleView3D.PROJECTILE_DURATION_MS,
          apexHeight: BattleView3D.computeProjectileApexHeight(dist),
          onImpact,
        });
      };

      const scaledReleaseDelayMs = releaseDelayBaseMs / this.getAnimationSpeedMultiplier();
      if (scaledReleaseDelayMs > 0) {
        setTimeout(() => {
          spawnProjectilesAndSound();
        }, scaledReleaseDelayMs);
      } else {
        spawnProjectilesAndSound();
      }
    };

    const animMultiplier = this.getAnimationSpeedMultiplier();
    const attackerKey = data.attacker.GUID.toString();
    const now = performance.now();
    const lastTime = this.lastRangedAttackTimes.get(attackerKey) ?? -9999;
    const timeDelta = now - lastTime;
    this.lastRangedAttackTimes.set(attackerKey, now);

    if (timeDelta < 350 / animMultiplier) {
      setTimeout(() => {
        fireVolley();
      }, Math.max(450, releaseDelayBaseMs + 250) / animMultiplier);
    } else {
      fireVolley();
    }
  }

  public showAttackVisuals(
    attacker: Creature,
    defender: Creature,
    damage: number,
    attackType: BattleActionType,
    flankStatus: HexFlankStatus
  ): void {
    const attackerSquad = this.squadVisuals.get(attacker.GUID.toString());
    const defenderSquad = this.squadVisuals.get(defender.GUID.toString());

    if (attackType === BattleActionType.ATTACK_RANGED) {
      // Single-target fallback or legacy call
      const releaseDelayBaseMs = this.getRangedProjectileDelayMs(attacker);
      const sourcePos = attackerSquad
        ? attackerSquad.rootGroup.position.clone()
        : this.hexBoard.hexToWorldWithElevation(attacker.position.x, attacker.position.y);
      const targetPos = defenderSquad
        ? defenderSquad.rootGroup.position.clone()
        : this.hexBoard.hexToWorldWithElevation(defender.position.x, defender.position.y);

      if (attackerSquad) {
        attackerSquad.setFacing(attacker.facingDirection);
        attackerSquad.playAnimation('attack_ranged', Math.max(400, releaseDelayBaseMs + 500));
      }

      const spawnProjectilesAndSound = () => {
        const isSlinger = attacker?.creatureType === CreatureType.SLINGER;
        if (this.soundSystem) {
          const rangedSoundType = isSlinger ? SoundType.STONE : SoundType.ARROW;
          const shooterCount = Math.max(1, attacker.aliveModelCount ?? 1);
          const maxSquadSize = Math.max(
            shooterCount,
            attacker.maxModels ?? attacker.stats?.model_count ?? shooterCount
          );
          if (isSlinger && this.soundSystem.playStoneVolley) {
            this.soundSystem.playStoneVolley(shooterCount, maxSquadSize);
          } else if (this.soundSystem.playRangedVolley) {
            this.soundSystem.playRangedVolley(rangedSoundType, shooterCount, maxSquadSize);
          } else if (this.soundSystem.playArrowVolley) {
            this.soundSystem.playArrowVolley(shooterCount, maxSquadSize, undefined, rangedSoundType);
          } else {
            this.soundSystem.play(SoundCategory.SOUND, rangedSoundType, true);
          }
        }

        this.projectileSystem.spawnVolley({
          sourcePos,
          targetPos,
          projectileType: isSlinger ? 'stone' : 'arrow',
          durationMs: BattleView3D.PROJECTILE_DURATION_MS,
          apexHeight: BattleView3D.computeProjectileApexHeight(sourcePos.distanceTo(targetPos)),
          volleyCount: Math.min(8, Math.max(3, attacker.aliveModelCount)),
          onImpact: () => {
            this.applyDamageVisuals(defenderSquad, damage, flankStatus);
          },
        });
      };

      const scaledReleaseDelayMs = releaseDelayBaseMs / this.getAnimationSpeedMultiplier();
      if (scaledReleaseDelayMs > 0) {
        setTimeout(() => {
          spawnProjectilesAndSound();
        }, scaledReleaseDelayMs);
      } else {
        spawnProjectilesAndSound();
      }
    } else {
      // Melee attack: advance past hex edge -> strike (with sound) -> turn & return to origin hex -> face enemy
      const targetWorldPos = defenderSquad
        ? defenderSquad.rootGroup.position.clone()
        : this.hexBoard.hexToWorldWithElevation(defender.position.x, defender.position.y, true);

      const triggerStrikeEffects = () => {
        if (this.soundSystem) {
          this.soundSystem.play(SoundCategory.SOUND, SoundType.SWORD, true);
        }

        const animMultiplier = this.getAnimationSpeedMultiplier();
        setTimeout(() => {
          this.applyDamageVisuals(defenderSquad, damage, flankStatus);
        }, 180 / animMultiplier);
      };

      const startMeleeSequence = () => {
        if (attackerSquad) {
          attackerSquad.performMeleeAttackSequence(
            targetWorldPos,
            attacker.facingDirection,
            triggerStrikeEffects,
            450
          );
        } else {
          triggerStrikeEffects();
        }
      };

      if (attackerSquad && attackerSquad.isCurrentlyMoving()) {
        attackerSquad.enqueuePostMoveAction(startMeleeSequence);
      } else {
        startMeleeSequence();
      }
    }
  }

  private applyDamageVisuals(defenderSquad?: SquadVisual3D, damage?: number, flankStatus?: HexFlankStatus): void {
    if (!defenderSquad) return;

    defenderSquad.playAnimation('hit', 350);
    defenderSquad.updateStats(false);

    if (damage !== undefined && damage > 0) {
      if (this.settings.hex.showDamageIndicators) {
        defenderSquad.addDamageIndicator('health', -damage);
        if (flankStatus === HexFlankStatus.BACKSTAB) {
          defenderSquad.addFloatingCombatText('BACKSTAB!', '#ffaa00', 800);
        } else if (flankStatus === HexFlankStatus.FLANK) {
          defenderSquad.addFloatingCombatText('FLANK!', '#ffdd44', 800);
        }
      } else {
        let label = `-${damage}`;
        let color = '#ff3333';

        if (flankStatus === HexFlankStatus.BACKSTAB) {
          label = `-${damage}\nBACKSTAB!`;
          color = '#ffaa00';
        } else if (flankStatus === HexFlankStatus.FLANK) {
          label = `-${damage}\nFLANK!`;
          color = '#ffdd44';
        }

        defenderSquad.addFloatingCombatText(label, color, 1300);
      }

      if (!defenderSquad.creature.isAlive) {
        if (this.soundSystem) {
          this.soundSystem.play(SoundCategory.SOUND, SoundType.DIE, true);
        }
      }
    } else {
      defenderSquad.addFloatingCombatText('BLOCKED', '#88bbff', 1000);
    }
  }

  public showRestVisuals(creature: Creature, recoveredStamina: number): void {
    const squad = this.squadVisuals.get(creature.GUID.toString());
    if (squad) {
      squad.playAnimation('rest', 600);
      squad.updateStats(false);
      if (this.settings.hex.showDamageIndicators) {
        squad.addDamageIndicator('stamina', recoveredStamina);
      } else {
        squad.addFloatingCombatText(`+${recoveredStamina} STAMINA`, '#33ccff', 1200);
      }
    }
  }

  public showHealVisuals(healer: Creature, target: Creature, amount: number, moraleBoost?: number): void {
    const healerSquad = this.squadVisuals.get(healer.GUID.toString());
    if (healerSquad) {
      healerSquad.setFacing(healer.facingDirection);
      healerSquad.playAnimation('rest', 500);
    }

    const targetSquad = this.squadVisuals.get(target.GUID.toString());
    if (targetSquad) {
      targetSquad.playAnimation('rest', 600);
      targetSquad.updateStats(false);
      if (this.settings.hex.showDamageIndicators) {
        if (amount > 0) {
          targetSquad.addDamageIndicator('health', amount);
        }
        if (moraleBoost && moraleBoost > 0) {
          targetSquad.addDamageIndicator('morale', moraleBoost);
        }
      } else if (amount > 0) {
        targetSquad.addFloatingCombatText(`+${amount} HP`, '#44ee66', 1200);
      }
    }
  }

  public update(deltaMS: number): void {
    const animMultiplier = this.getAnimationSpeedMultiplier();
    const scaledDeltaMS = deltaMS * animMultiplier;

    // 0. Update smooth continuous camera keyboard inputs (W, A, S, D, Q, E)
    this.updateCameraKeyboardInput(deltaMS);

    // 0.5. Update hex board animations (slowly rotating selected unit halo disc)
    this.hexBoard.update(scaledDeltaMS);

    // 1. Process battle engine actions and updates
    const mapUpdate: MapRenderUpdate = this.battle.update(scaledDeltaMS);

    if (mapUpdate.somethingChanged || mapUpdate.unitRenderUpdate) {
      // Sync unit positions and alive counts
      this.squadVisuals.forEach((squad, guidStr) => {
        const creature = this.battle.creatures.find((c) => c.GUID.toString() === guidStr);
        if (creature && creature.isAlive && creature.aliveModelCount > 0) {
          if (!squad.isInMeleeAttackSequence()) {
            const worldPos = this.hexBoard.hexToWorldWithElevation(creature.position.x, creature.position.y, true);
            if (squad.hasMoveAnimation()) {
              squad.enqueueMoveStep(worldPos);
              if (!squad.isCurrentlyMoving()) {
                squad.setFacing(creature.facingDirection);
              }
            } else {
              squad.rootGroup.position.copy(worldPos);
              squad.setFacing(creature.facingDirection);
            }
          }
          squad.updateStats(this.settings.hex.showDamageIndicators);
        } else {
          squad.updateStats(this.settings.hex.showDamageIndicators);
        }
      });
      this.updateActiveUnitSelection();
      this.updateHoverVisuals();
    }

    // 2. Update 3D squads (overhead bars, animations, floating text) and cleanup eliminated squads
    const toRemoveGuids: string[] = [];
    this.squadVisuals.forEach((squad, guidStr) => {
      squad.update(scaledDeltaMS, this.sceneManager.camera);
      if (squad.isEliminated && !squad.hasActiveEffects) {
        toRemoveGuids.push(guidStr);
      }
    });

    for (const guid of toRemoveGuids) {
      const squad = this.squadVisuals.get(guid);
      if (squad) {
        this.sceneManager.scene.remove(squad.rootGroup);
        squad.dispose();
        this.squadVisuals.delete(guid);
      }
    }

    // 2.5 Expire and remove corpses after configurable corpseDurationSec
    if (this.corpseVisuals) {
      for (let i = this.corpseVisuals.length - 1; i >= 0; i--) {
        const corpse = this.corpseVisuals[i];
        corpse.elapsedMs += scaledDeltaMS;
        if (corpse.elapsedMs >= corpse.durationMs) {
          this.corpsesGroup?.remove(corpse.visual.object3D);
          corpse.visual.dispose();
          this.corpseVisuals.splice(i, 1);
        }
      }
    }

    // 3. Update 3D projectiles
    this.projectileSystem.update(scaledDeltaMS);

    // 3.2 Update weather system (rain particles, lightning, ground fog)
    if (this.sceneManager?.weatherSystem) {
      const windState = this.battle?.getWindState ? this.battle.getWindState() : { angleRad: 0, strength: 1 };
      this.sceneManager.weatherSystem.setWindState(windState.angleRad, windState.strength);
      this.sceneManager.weatherSystem.update(scaledDeltaMS);
    }

    // 3.5 Update scene debugger
    this.sceneDebugger?.update(deltaMS);

    // 3.8 Update hover duration, damage preview tooltip, and terrain tooltip
    this.updateDamagePreviewHover(deltaMS);
    this.updateTerrainTooltipHover?.();

    // 4. Render 3D scene
    this.sceneManager.render();
  }

  private updateDamagePreviewHover(deltaMS: number): void {
    const activeCreature = this.battle.getActiveCreature();
    if (!activeCreature || !this.hoveredHex) {
      if (this.targetHoverHex !== null || this.targetHoverDuration > 0) {
        this.targetHoverHex = null;
        this.targetHoverDuration = 0;
        this.hud?.hideDamagePreview?.();
      }
      return;
    }

    if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
      if (!this.battle.abilityToApply || !this.battle.isDamageAbility(this.battle.abilityToApply)) {
        if (this.targetHoverHex !== null || this.targetHoverDuration > 0) {
          this.targetHoverHex = null;
          this.targetHoverDuration = 0;
          this.hud?.hideDamagePreview?.();
        }
        return;
      }
    }

    const targetCreatureInBattle = this.battle.getCreatureAtPosition(this.hoveredHex);
    const targetCreature = targetCreatureInBattle?.creature;

    // Must be a valid enemy target creature
    if (!targetCreature || targetCreature.armyAlignment === activeCreature.armyAlignment || !targetCreature.isAlive) {
      if (this.targetHoverHex !== null || this.targetHoverDuration > 0) {
        this.targetHoverHex = null;
        this.targetHoverDuration = 0;
        this.hud?.hideDamagePreview?.();
      }
      return;
    }

    if (
      this.targetHoverHex &&
      this.targetHoverHex.x === this.hoveredHex.x &&
      this.targetHoverHex.y === this.hoveredHex.y
    ) {
      this.targetHoverDuration += deltaMS;
    } else {
      this.targetHoverHex = { ...this.hoveredHex };
      this.targetHoverDuration = deltaMS;
      this.hud?.hideDamagePreview?.();
    }

    if (this.targetHoverDuration >= 1000) {
      let preview: DamagePreviewResult | null = null;
      if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET && this.battle.abilityToApply) {
        preview = this.battle.calculateDamagePreview(
          this.hoveredHex,
          activeCreature,
          activeCreature.pos,
          false,
          this.battle.abilityToApply
        );
      } else {
        const { originHex, isRanged } = this.computeAttackAndHoverPaths();
        preview = this.battle.calculateDamagePreview(
          this.hoveredHex,
          activeCreature,
          originHex ?? undefined,
          !isRanged && this.hoveredDirection !== HexDirection.NONE
        );
      }

      if (preview) {
        const worldPos = this.hexBoard.hexToWorldWithElevation(this.hoveredHex.x, this.hoveredHex.y, true);
        const screenPos = this.sceneManager.projectToScreen(worldPos);
        const stagePos =
          typeof this.getStageCoords === 'function'
            ? this.getStageCoords(screenPos.x, screenPos.y)
            : screenPos;
        this.hud?.showDamagePreview?.(preview, stagePos.x, stagePos.y);
      }
    }
  }

  private updateTerrainTooltipHover(): void {
    if (!this.hoveredHex) {
      this.hud?.hideTerrainTooltip?.();
      return;
    }
    const worldPos = this.hexBoard.hexToWorldWithElevation(this.hoveredHex.x, this.hoveredHex.y, true);
    const screenPos = this.sceneManager.projectToScreen(worldPos);
    const stagePos =
      typeof this.getStageCoords === 'function'
        ? this.getStageCoords(screenPos.x, screenPos.y)
        : screenPos;
    this.hud?.showTerrainTooltip?.(this.hoveredHex, stagePos.x, stagePos.y);
  }

  public resize(width: number, height: number): void {
    this.sceneManager.resize(width, height);
  }

  public resetGridAndTerrain(): void {
    this.sceneManager.setSkyboxTheme(this.battle.getMajorTerrainType());
    const wind = this.battle.getWindState();
    this.hexBoard.setWindState(wind.angleRad, wind.strength);
    this.hexBoard.rebuildBoard();
    this.syncAllSquads();
    this.sceneManager.resetCamera();
  }

  public setMajorTerrainType(locationType: BattleLocationType | string): void {
    this.battle.setMajorTerrainType(locationType);
    const normalized = this.battle.getMajorTerrainType();
    this.sceneManager.setSkyboxTheme(normalized);
    this.hexBoard.setMajorTerrainType(normalized);
  }

  public getMajorTerrainType(): BattleLocationType {
    return this.battle.getMajorTerrainType();
  }

  public showTurnBanner(_turnNum: number, _armyIdx: number): void {
    const wind = this.battle.getWindState();
    this.hexBoard.setWindState(wind.angleRad, wind.strength);
    this.updateActiveUnitSelection();
  }

  private clearHoverState(): void {
    this.hoveredHex = null;
    this.hoveredDirection = HexDirection.NONE;
    this.targetHoverHex = null;
    this.targetHoverDuration = 0;
    this.hud?.hideDamagePreview?.();
    this.hud?.hideTerrainTooltip?.();
    this.hexBoard.setHoverHex(null);
    this.hexBoard.clearAttackPreview();
    this.hexBoard.clearPathPreview();
    this.hud?.setCursor('default');
  }

  public computeAttackAndHoverPaths(): { hoverPath: Coords[]; attackPath: Coords[]; originHex: Coords | null; isRanged: boolean } {
    const activeCreature = this.battle.getActiveCreature();
    if (!this.hoveredHex || !activeCreature) {
      return { hoverPath: [], attackPath: [], originHex: null, isRanged: false };
    }

    const targetCreature = this.battle.getCreatureAtPosition(this.hoveredHex);

    if (targetCreature && targetCreature.indexOFArmy !== activeCreature.armyAlignment) {
      const minAttackStamina = Math.max(2, this.battle.combatConfig.stamina.minAttackStamina ?? 2);
      const isAdjacent = this.hexMap.getNeighbours(activeCreature.position).some(
        (n) => n.x === this.hoveredHex!.x && n.y === this.hoveredHex!.y
      );
      const remainingAmmo = activeCreature.live_stats.remaining_ammo ?? activeCreature.stats.remaining_ammo ?? 0;
      const isRanged = activeCreature.live_stats.is_ranged && remainingAmmo > 0 && !this.isCtrlPressed && !isAdjacent;
      const requiredAttackStamina = isRanged
        ? Math.max(minAttackStamina, this.battle.combatConfig.stamina.actionCosts.rangedAttack)
        : Math.max(minAttackStamina, this.battle.combatConfig.stamina.actionCosts.meleeAttack);

      if (
        activeCreature.live_stats.remaining_attacks <= 0 ||
        activeCreature.isPanickedOrRouting ||
        activeCreature.exhaustionState === ExhaustionState.DEPLETED ||
        activeCreature.stats.stamina < requiredAttackStamina
      ) {
        return { hoverPath: [], attackPath: [], originHex: null, isRanged: false };
      }

      // Targeting an enemy unit
      if (isRanged) {
        return {
          hoverPath: [],
          attackPath: [activeCreature.position, this.hoveredHex],
          originHex: null,
          isRanged: true,
        };
      }

      // Melee attack: find approach hex
      let originHex: Coords | null = null;
      let movePath: Coords[] = [];

      // Check if user specified direction is reachable
      if (this.hoveredDirection !== HexDirection.NONE) {
        const neighbour = this.hexMap.getNeighbourInDirection(this.hoveredHex, this.hoveredDirection);
        if (neighbour) {
          if (neighbour.x === activeCreature.position.x && neighbour.y === activeCreature.position.y) {
            originHex = activeCreature.position;
            movePath = [activeCreature.position];
          } else {
            const path = this.battle.findPathFromSelectedUnitToCell(neighbour);
            if (path.length > 0 && !this.battle.getCreatureAtPosition(neighbour)) {
              originHex = neighbour;
              movePath = path;
            }
          }
        }
      }

      // If not determined via direction, look for closest / best reachable adjacent neighbour
      if (!originHex) {
        const isAdjacent = this.hexMap.getNeighbours(activeCreature.position).some(
          (n) => n.x === this.hoveredHex!.x && n.y === this.hoveredHex!.y
        );
        if (isAdjacent) {
          originHex = activeCreature.position;
          movePath = [activeCreature.position];
        } else {
          // Check all reachable neighbours of hoveredHex
          const neighbours = this.hexMap.getNeighbours(this.hoveredHex);
          let bestPath: Coords[] = [];
          for (const n of neighbours) {
            if (this.battle.getCreatureAtPosition(n)) continue;
            const path = this.battle.findPathFromSelectedUnitToCell(n);
            if (path.length > 0 && (bestPath.length === 0 || path.length < bestPath.length)) {
              bestPath = path;
              originHex = n;
            }
          }
          movePath = bestPath;
        }
      }

      if (originHex) {
        const attackPath = [...movePath, this.hoveredHex];
        return { hoverPath: movePath, attackPath, originHex, isRanged: false };
      } else {
        return { hoverPath: [], attackPath: [], originHex: null, isRanged: false };
      }
    } else {
      // Hovering over empty or friendly cell
      const hoverPath = this.battle.findPathFromSelectedUnitToCell(this.hoveredHex);
      return { hoverPath, attackPath: [], originHex: null, isRanged: false };
    }
  }

  public updateHoverVisuals(): void {
    if (!this.hoveredHex) {
      this.clearHoverState();
      return;
    }

    this.hexBoard.setHoverHex(this.hoveredHex);

    const activeCreature = this.battle.getActiveCreature();
    const targetCreature = this.battle.getCreatureAtPosition(this.hoveredHex);
    const renderUpdate = this.battle.nextRenderUpdate;

    // 1. Update cursor hint in HUD
    if (renderUpdate.cursorHint) {
      this.hud?.setCursor(renderUpdate.cursorHint);
    } else {
      this.hud?.setCursor('default');
    }

    if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
      if (
        activeCreature &&
        this.battle.abilityToApply &&
        this.battle.isTargetAllowedForAbility(this.battle.abilityToApply, activeCreature, this.hoveredHex)
      ) {
        this.hexBoard.setAttackPreview(this.hoveredHex, null, HexFlankStatus.NONE);
        this.hexBoard.clearPathPreview();
        this.hud?.setCursor('attack_ranged');
      } else {
        this.hexBoard.clearAttackPreview();
        this.hexBoard.clearPathPreview();
        this.hud?.setCursor('default');
      }
      return;
    }

    const { hoverPath, originHex, isRanged } = this.computeAttackAndHoverPaths();

    // 2. Attack Preview & Flank Calculation
    const minAttackStamina = Math.max(2, this.battle.combatConfig.stamina.minAttackStamina ?? 2);
    if (
      activeCreature &&
      targetCreature &&
      targetCreature.indexOFArmy !== activeCreature.armyAlignment &&
      activeCreature.live_stats.remaining_attacks > 0 &&
      !activeCreature.isPanickedOrRouting &&
      activeCreature.exhaustionState !== ExhaustionState.DEPLETED &&
      activeCreature.stats.stamina >= (isRanged ? Math.max(minAttackStamina, this.battle.combatConfig.stamina.actionCosts.rangedAttack) : Math.max(minAttackStamina, this.battle.combatConfig.stamina.actionCosts.meleeAttack))
    ) {
      if (isRanged) {
        // Standard Ranged Attack Preview: target ring only, no origin hex or melee ground arrow
        const inRangedReach =
          (this.battle.rangereach_tiles[this.hoveredHex.x]?.[this.hoveredHex.y] ?? 0) > 0 ||
          (this.battle.rangereach_targets[this.hoveredHex.x]?.[this.hoveredHex.y] ?? 0) > 0;

        if (inRangedReach) {
          this.hexBoard.setAttackPreview(this.hoveredHex, null, HexFlankStatus.NONE);
          this.hexBoard.clearPathPreview();
          this.hud?.setCursor('attack_ranged');
        } else {
          this.hexBoard.clearAttackPreview();
          this.hexBoard.clearPathPreview();
          this.hud?.setCursor('default');
        }
        return;
      }

      // Melee Attack Preview
      if (originHex) {
        const attackFromDir = this.hexMap.getDirectionForNeighbour(originHex, this.hoveredHex);
        const flankStatus = checkFlankingStatus(targetCreature.creature.facingDirection, attackFromDir);
        this.hexBoard.setAttackPreview(this.hoveredHex, originHex, flankStatus);
        if (hoverPath.length > 1) {
          this.hexBoard.setPathPreview(hoverPath);
        } else {
          this.hexBoard.clearPathPreview();
        }
        this.hud?.setCursor('attack_melee');
      } else {
        this.hexBoard.clearAttackPreview();
        this.hexBoard.clearPathPreview();
        this.hud?.setCursor('default');
      }
    } else {
      this.hexBoard.clearAttackPreview();

      if (hoverPath.length > 1) {
        this.hexBoard.setPathPreview(hoverPath);
      } else {
        this.hexBoard.clearPathPreview();
      }
      this.hud?.setCursor('default');
    }
  }

  private getStageCoords(clientX: number, clientY: number): Coords {
    if (!this.getStageInfo) return { x: clientX, y: clientY };
    const { offset, scale } = this.getStageInfo();
    const sx = scale.x || 1;
    const sy = scale.y || 1;
    return {
      x: (clientX - offset.x) / sx,
      y: (clientY - offset.y) / sy,
    };
  }

  private raycastHexAt(clientX: number, clientY: number): { hex: Coords; direction: HexDirection } | null {
    const rayTargets =
      typeof this.hexBoard.getTileMeshes === 'function'
        ? this.hexBoard.getTileMeshes()
        : [this.hexBoard.group];
    const isGroupFallback = rayTargets.length === 1 && rayTargets[0] === this.hexBoard.group;
    const hits = this.sceneManager.raycastFromScreen(
      clientX,
      clientY,
      rayTargets,
      isGroupFallback
    );
    if (hits.length > 0) {
      const hitTile = hits.find((h) => (h.object as any).userData?.isHexTile);
      if (hitTile) {
        const { hexX, hexY } = (hitTile.object as any).userData;
        const hex = { x: hexX, y: hexY };
        const centerWorld = this.hexBoard.hexToWorld(hexX, hexY);
        const dx = hitTile.point.x - centerWorld.x;
        const dz = hitTile.point.z - centerWorld.z;
        const direction = this.hexBoard.worldVectorToHexDirection(dx, dz);
        return { hex, direction };
      }
    }
    return null;
  }

  private setupPointerEvents(container: HTMLElement): void {
    this.boundContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
        this.battle.cancelTargetForAbilityIfApplicable();
        this.hud?.updateTargetAcquirementHint();
        this.updateActiveUnitSelection();
        this.updateHoverVisuals();
      }
    };

    this.boundPointerDown = (e: PointerEvent) => {
      this.targetHoverHex = null;
      this.targetHoverDuration = 0;
      this.hud?.hideDamagePreview?.();
    this.hud?.hideTerrainTooltip?.();
      if (this.pinchHandler?.shouldSuppressClick() || this.pinchHandler?.isPinching()) {
        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
        return;
      }
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (e.button === 2 && this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
        this.rightClickCanceledAbility = true;
        this.battle.cancelTargetForAbilityIfApplicable();
        this.hud?.updateTargetAcquirementHint();
        this.updateActiveUnitSelection();
        this.updateHoverVisuals();
      }
      if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
        return;
      }
      this.isPointerDown = true;
      this.pointerButton = e.button;
      this.lastPointerPos = { x: e.clientX, y: e.clientY };

      // Mobile single-finger drag-to-action initiation:
      // When pressing down on a friendly squad (or the active squad), prepare for potential drag-to-target.
      if (e.button === 0 && !this.battle.isCurrentTurnAI()) {
        const hit = this.raycastHexAt(e.clientX, e.clientY);
        if (hit) {
          this.hoveredHex = hit.hex;
          this.hoveredDirection = hit.direction;

          const activeCreature = this.battle.getActiveCreature();
          const creatureAtHex = this.battle.getCreatureAtPosition(hit.hex);
          const isFriendly = creatureAtHex && creatureAtHex.indexOFArmy === this.battle.currentArmyIndex;
          const isActiveSquad =
            activeCreature && activeCreature.position.x === hit.hex.x && activeCreature.position.y === hit.hex.y;

          if (isActiveSquad || isFriendly) {
            if (!isActiveSquad && isFriendly) {
              // Tap/touch directly selects friendly squad
              this.battle.handlePrimaryCellAction(hit.hex, hit.direction);
              this.updateActiveUnitSelection();
            }
            this.touchDragSourceHex = { x: hit.hex.x, y: hit.hex.y };
            this.touchDragStartPos = { x: e.clientX, y: e.clientY };
            this.isTouchDraggingAction = false;
          } else {
            this.touchDragSourceHex = null;
            this.isTouchDraggingAction = false;
          }
        } else {
          this.touchDragSourceHex = null;
          this.isTouchDraggingAction = false;
        }
      }
    };

    this.boundPointerUp = (e: PointerEvent) => {
      this.isPointerDown = false;
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
        if (e.button === 2) {
          if (this.rightClickCanceledAbility || this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
            this.battle.cancelTargetForAbilityIfApplicable();
            this.hud?.updateTargetAcquirementHint();
            this.updateActiveUnitSelection();
            this.updateHoverVisuals();
          }
          this.rightClickCanceledAbility = false;
        }
        return;
      }
      if (this.battle.isCurrentTurnAI()) {
        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
        return;
      }

      // Mobile single-finger drag-to-action gesture completion:
      // When releasing the finger from a drag operation that started on a friendly squad,
      // trigger the same action which would be triggered by a right mouse button click
      // (attack, move, face different direction).
      if (this.isTouchDraggingAction && this.touchDragSourceHex && !this.pinchHandler?.isPinching()) {
        this.suppressNextClick = true;

        if (!this.hoveredHex) {
          const hit = this.raycastHexAt(e.clientX, e.clientY);
          if (hit) {
            this.hoveredHex = hit.hex;
            this.hoveredDirection = hit.direction;
          }
        }

        if (this.hoveredHex) {
          this.battle.handleSecondaryCellAction(this.hoveredHex, this.hoveredDirection, !!e.ctrlKey);
          const active = this.battle.getActiveCreature();
          if (active) {
            const squad = this.squadVisuals.get(active.GUID.toString());
            squad?.setFacing(active.facingDirection);
          }
          this.updateActiveUnitSelection();
          this.updateHoverVisuals();
        }

        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
        this.touchDragStartPos = null;
        return;
      }

      this.touchDragSourceHex = null;
      this.isTouchDraggingAction = false;
      this.touchDragStartPos = null;

      // Right-click: Target for movement, attack, orientation change, or cancel ability targeting
      if (e.button === 2) {
        if (this.rightClickCanceledAbility || this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
          this.rightClickCanceledAbility = false;
          this.battle.cancelTargetForAbilityIfApplicable();
          this.hud?.updateTargetAcquirementHint();
          this.updateActiveUnitSelection();
          this.updateHoverVisuals();
          return;
        }
        if (!this.hoveredHex) {
          const hit = this.raycastHexAt(e.clientX, e.clientY);
          if (hit) {
            this.hoveredHex = hit.hex;
            this.hoveredDirection = hit.direction;
          }
        }

        if (this.hoveredHex) {
          this.battle.handleSecondaryCellAction(this.hoveredHex, this.hoveredDirection, !!e.ctrlKey);
          const active = this.battle.getActiveCreature();
          if (active) {
            const squad = this.squadVisuals.get(active.GUID.toString());
            squad?.setFacing(active.facingDirection);
          }
          this.updateActiveUnitSelection();
          this.updateHoverVisuals();
        }
      }
    };

    this.boundPointerMove = (e: PointerEvent) => {
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      this.hud?.updateCursorPosition(stageCoords);

      if (this.pinchHandler?.isPinching()) {
        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
      }

      if (this.isPointerDown) {
        const dx = e.clientX - this.lastPointerPos.x;
        const dy = e.clientY - this.lastPointerPos.y;

        if (this.pointerButton === 1) {
          // Middle-click drag: Pan camera
          this.sceneManager.panCamera(-dx * 0.02, -dy * 0.02);
        } else if (this.touchDragSourceHex && this.touchDragStartPos) {
          const dragDist = Math.hypot(e.clientX - this.touchDragStartPos.x, e.clientY - this.touchDragStartPos.y);
          if (dragDist > 8) {
            this.isTouchDraggingAction = true;
          }
        }
        this.lastPointerPos = { x: e.clientX, y: e.clientY };
      }

      if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
        this.clearHoverState();
        return;
      }

      const hit = this.raycastHexAt(e.clientX, e.clientY);
      if (hit) {
        this.hoveredHex = hit.hex;
        this.hoveredDirection = hit.direction;
        this.battle.onMouseOverCell(this.hoveredHex, this.hoveredDirection, !!e.ctrlKey);
        this.updateHoverVisuals();
        return;
      }
      this.clearHoverState();
    };

    this.boundWheel = (e: WheelEvent) => {
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
        return;
      }
      e.preventDefault();
      this.sceneManager.zoomCamera(e.deltaY * 0.012);
    };

    this.boundClick = (e: MouseEvent) => {
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        return;
      }
      if (this.pinchHandler?.shouldSuppressClick()) {
        return;
      }
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
        this.hud.handleClick(stageCoords.x, stageCoords.y);
        this.hud.updateTargetAcquirementHint();
        this.updateActiveUnitSelection();
        this.updateHoverVisuals();
        return;
      }
      if (this.battle.isCurrentTurnAI()) return;

      if (e.button === 0) {
        if (!this.hoveredHex) {
          const hit = this.raycastHexAt(e.clientX, e.clientY);
          if (hit) {
            this.hoveredHex = hit.hex;
            this.hoveredDirection = hit.direction;
          }
        }

        if (this.hoveredHex) {
          if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET) {
            this.hud?.hideEnemyStats();
            this.clearEnemyRangePerimeter();
            this.battle.handlePrimaryCellAction(this.hoveredHex, this.hoveredDirection);
            this.hud?.updateTargetAcquirementHint();
            this.updateActiveUnitSelection();
            this.updateHoverVisuals();
            return;
          } else {
            const creatureInBattle = this.battle.getCreatureAtPosition(this.hoveredHex);
            if (creatureInBattle && creatureInBattle.indexOFArmy !== this.battle.currentArmyIndex) {
              // Clicked an enemy squad: show secondary enemy stats panel
              this.hud?.showEnemyStats(creatureInBattle.creature);
              this.updateEnemyRangePerimeter(creatureInBattle.creature);
            } else {
              // Clicked own squad or empty hex: close enemy stats panel
              this.hud?.hideEnemyStats();
              this.clearEnemyRangePerimeter();
              this.battle.handlePrimaryCellAction(this.hoveredHex, this.hoveredDirection);
            }
          }
        } else {
          // Clicked outside of board
          this.hud?.hideEnemyStats();
          this.clearEnemyRangePerimeter();
        }
        this.updateActiveUnitSelection();
        this.updateHoverVisuals();
      }
    };

    this.pinchHandler = new PinchGestureHandler({
      isEnabled: () => !this.battle.isCurrentTurnAI(),
      onPinchStart: () => {
        this.touchDragSourceHex = null;
        this.isTouchDraggingAction = false;
        this.clearHoverState?.();
      },
      onPinchZoom: (event) => {
        const stageCoords = this.getStageCoords(event.center.x, event.center.y);
        if (this.hud?.isPointerOverUI(stageCoords.x, stageCoords.y)) {
          return;
        }

        // In 3D:
        // Spreading fingers (deltaDistance > 0) -> zoom in (negative deltaDistance for zoomCamera).
        // Pinching together (deltaDistance < 0) -> zoom out (positive deltaDistance for zoomCamera).
        if (Math.abs(event.deltaDistance) > 0.5) {
          this.sceneManager.zoomCamera(-event.deltaDistance * 0.05);
        }

        // Pan camera with two-finger drag
        if (Math.abs(event.deltaCenter.x) > 0.5 || Math.abs(event.deltaCenter.y) > 0.5) {
          this.sceneManager.panCamera(-event.deltaCenter.x * 0.02, -event.deltaCenter.y * 0.02);
        }

        // Rotate battle map with two-finger pinch-and-rotate gesture
        if (Math.abs(event.deltaAngle) > 0.002) {
          this.sceneManager.rotateCamera(event.deltaAngle);
        }
      },
    });

    container.addEventListener('contextmenu', this.boundContextMenu);
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.boundPointerDown);
      window.addEventListener('pointerup', this.boundPointerUp);
      window.addEventListener('pointermove', this.boundPointerMove);
      window.addEventListener('wheel', this.boundWheel, { passive: false });
      window.addEventListener('click', this.boundClick);
      this.pinchHandler.attach(window);
    }
  }

  public updateCameraKeyboardInput(deltaMS: number): void {
    if (this.pressedKeys.size === 0) return;

    const dt = deltaMS / 1000;
    const moveDist = this.cameraPanSpeed * dt;
    const rotateAngle = this.cameraRotateSpeed * dt;

    let panX = 0;
    let panZ = 0;
    let rotateYaw = 0;

    if (this.pressedKeys.has('w')) panZ -= moveDist;
    if (this.pressedKeys.has('s')) panZ += moveDist;
    if (this.pressedKeys.has('a')) panX -= moveDist;
    if (this.pressedKeys.has('d')) panX += moveDist;

    if (this.pressedKeys.has('q')) rotateYaw -= rotateAngle;
    if (this.pressedKeys.has('e')) rotateYaw += rotateAngle;

    if (panX !== 0 || panZ !== 0) {
      this.sceneManager.panCamera(panX, panZ);
    }
    if (rotateYaw !== 0) {
      this.sceneManager.rotateCamera(rotateYaw);
    }
  }

  public isKeyPressed(key: string): boolean {
    return this.pressedKeys.has(key.toLowerCase());
  }

  public setKeyPressed(key: string, pressed: boolean): void {
    if (pressed) {
      this.pressedKeys.add(key.toLowerCase());
    } else {
      this.pressedKeys.delete(key.toLowerCase());
    }
  }

  public printPathPreview(): { hoverPath: Coords[]; attackPath: Coords[] } {
    const { hoverPath, attackPath } = this.computeAttackAndHoverPaths();
    const activeCreature = this.battle.getActiveCreature();
    const targetCreature = this.hoveredHex ? this.battle.getCreatureAtPosition(this.hoveredHex) : null;

    const report = {
      hoverPath,
      attackPath,
      hoveredHex: this.hoveredHex ? { ...this.hoveredHex } : null,
      hoveredDirection: this.hoveredDirection,
      selectedUnit: activeCreature ? { name: Creature.CREATURE_NAMES[activeCreature.creatureType] ?? `Type${activeCreature.creatureType}`, position: { ...activeCreature.position } } : null,
      targetEnemy: targetCreature ? { name: Creature.CREATURE_NAMES[targetCreature.creature.creatureType] ?? `Type${targetCreature.creature.creatureType}`, position: { ...targetCreature.creature.position } } : null,
    };

    console.log('[Path Preview Array]', report);
    return { hoverPath, attackPath };
  }

  public triggerSkillByIndex(index: number): boolean {
    if (this.hud?.isMenuBlockingInput()) return false;
    if (this.battle.hasRunningActions()) return false;
    if (this.battle.isCurrentTurnAI()) return false;

    let handled = false;
    if (this.hud) {
      handled = this.hud.triggerSkill(index);
    } else {
      const active = this.battle.getActiveCreature();
      if (active && index < active.abilities.length) {
        const ability = active.abilities[index];
        if (this.battle.verifyAbilityUseByCreatureHasResources(ability, active)) {
          this.battle.selectActiveAbilityForCurrentUnit(index, active);
          handled = true;
        }
      }
    }
    if (handled) {
      this.updateActiveUnitSelection();
      this.updateHoverVisuals();
    }
    return handled;
  }

  private setupKeyboardControls(): void {
    this.boundKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      if (e.key === 'Control' || e.ctrlKey) {
        this.isCtrlPressed = true;
        if (this.hoveredHex) {
          this.battle.onMouseOverCell(this.hoveredHex, this.hoveredDirection, true);
          this.updateHoverVisuals();
        }
      }

      // Continuous movement/rotation keys are tracked in pressedKeys for smooth frame-by-frame updates
      if (['w', 'a', 's', 'd', 'q', 'e'].includes(key)) {
        this.pressedKeys.add(key);
        return;
      }

      // Single-input hotkeys (only trigger once on initial keydown, ignore OS auto-repeat)
      if (e.repeat) return;
      if (this.hud?.isMenuBlockingInput()) return;

      // Skill hotkeys: keys 1-5 trigger skills 0-4 for the selected squad
      const skillKeys = ['1', '2', '3', '4', '5'];
      const digitCodes = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'];
      const numpadCodes = ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5'];

      let skillIndex = skillKeys.indexOf(e.key);
      if (skillIndex === -1) {
        skillIndex = digitCodes.indexOf(e.code);
      }
      if (skillIndex === -1) {
        skillIndex = numpadCodes.indexOf(e.code);
      }

      if (skillIndex !== -1) {
        e.preventDefault();
        this.triggerSkillByIndex(skillIndex);
        return;
      }

      const printKey = (this.settings?.hotkeys?.printPathPreview ?? 'p').toLowerCase();
      const restKey = (this.settings?.hotkeys?.rest ?? 'r').toLowerCase();
      const nextTurnKey = (this.settings?.hotkeys?.nextTurn ?? ' ').toLowerCase();
      const nextUnitKey = (this.settings?.hotkeys?.nextUnit ?? 'tab').toLowerCase();
      const resetCamKey = (this.settings?.hotkeys?.resetCamera ?? 'home').toLowerCase();
      const toggleStatsKey = (this.settings?.hotkeys?.toggleStats ?? 'f4').toLowerCase();
      const toggleCursorKey = (this.settings?.hotkeys?.toggleHardwareCursor ?? 'f8').toLowerCase();

      if (key === printKey) {
        this.printPathPreview();
      } else if (key === restKey) {
        if (this.events?.onRest) this.events.onRest();
      } else if (key === nextTurnKey || (nextTurnKey === ' ' && (key === ' ' || key === 'enter'))) {
        if (this.events?.onNextTurn) this.events.onNextTurn();
      } else if (key === nextUnitKey) {
        e.preventDefault();
        if (this.events?.onNextUnit) this.events.onNextUnit();
      } else if (key === resetCamKey) {
        this.sceneManager.resetCamera();
      } else if (key === toggleStatsKey || key === 'f4') {
        e.preventDefault();
        if (this.events?.onToggleStats) {
          this.events.onToggleStats();
        } else if (this.hud?.toggleUnitStats) {
          this.hud.toggleUnitStats();
        }
      } else if (key === toggleCursorKey || key === 'f8') {
        e.preventDefault();
        this.toggleHardwareCursor();
      }
    };

    this.boundKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      this.pressedKeys.delete(key);

      if (e.key === 'Control' || !e.ctrlKey) {
        this.isCtrlPressed = false;
        if (this.hoveredHex) {
          this.battle.onMouseOverCell(this.hoveredHex, this.hoveredDirection, false);
          this.updateHoverVisuals();
        }
      }
    };

    this.boundBlur = () => {
      this.pressedKeys.clear();
      this.isCtrlPressed = false;
    };

    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundBlur);
  }

  public destroy(): void {
    if (this.boundContextMenu) {
      this.container?.removeEventListener('contextmenu', this.boundContextMenu);
      if (typeof window !== 'undefined') window.removeEventListener('contextmenu', this.boundContextMenu);
    }
    if (this.boundPointerDown) {
      this.container?.removeEventListener('pointerdown', this.boundPointerDown);
      if (typeof window !== 'undefined') window.removeEventListener('pointerdown', this.boundPointerDown);
    }
    if (typeof window !== 'undefined') {
      if (this.boundPointerUp) window.removeEventListener('pointerup', this.boundPointerUp);
      if (this.boundPointerMove) window.removeEventListener('pointermove', this.boundPointerMove);
      if (this.boundWheel) window.removeEventListener('wheel', this.boundWheel);
      if (this.boundClick) window.removeEventListener('click', this.boundClick);
      if (this.boundKeyDown) window.removeEventListener('keydown', this.boundKeyDown);
      if (this.boundKeyUp) window.removeEventListener('keyup', this.boundKeyUp);
      if (this.boundBlur) window.removeEventListener('blur', this.boundBlur);
    }
    this.pinchHandler?.detach();
    this.pressedKeys.clear();
    this.applyHardwareCursorVisibility(false);

    this.clearCorpses();
    this.squadVisuals.forEach((s) => s.dispose());
    this.hexBoard.dispose();
    this.projectileSystem.dispose();
    this.sceneDebugger?.dispose();
    this.sceneManager.dispose();
  }
}
