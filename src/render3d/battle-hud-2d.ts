import { BitmapText, Container, NineSliceSprite, Sprite, Text, Texture } from "pixi.js";
import { sound } from "@pixi/sound";
import { AdvancedBloomFilter } from "pixi-filters";
import { GameAssets } from "../core/scene";
import { BattleSettings, UnitRosterMode } from "../battle/settings";
import { Battle, ArmyControlType, InputState, DamagePreviewResult } from "../battle";
import pkg from "../../package.json";
import { CPUPersonalityType, CPUPlayer } from "../battle/cpu-player";
import { CPUPlayerFactory } from "../battle/cpu-player-factory";
import { Creature, CreatureType } from "../battle/creature";
import { Ability } from "../battle/ability";
import { Coords } from "../shared";
import { FpsDisplayTracker } from "../shared/fps-tracker";
import { CommonControls } from "../ui/common-controls";
import { TopSidePanel } from "../ui/top-side-panel";
import { BattleMenuPanel } from "../ui/battle-menu";
import { UnitStatsPanel } from "../ui/unit-stats-panel";
import { EnemyStatsPanel } from "../ui/enemy-stats-panel";
import { DamagePreviewTooltip } from "../ui/damage-preview-tooltip";
import { buildTerrainTooltipInfo, TerrainTooltip } from "../ui/terrain-tooltip";
import { TurnChangeCollection } from "../ui/turn-change-display";
import { PostBattlePanel } from "../ui/post-battle-panel";
import { BattleLogPanel } from "../ui/battle-log-panel";
import { UnitRosterSidebar } from "../ui/unit-roster-sidebar";

import { BattleSaveEntry, SaveManager } from "../battle/save-manager";
import { setActiveUISoundSystem } from "../battle/ui-sounds";
import { WeatherType } from "../ui/weather-dropdown";

export interface BattleHud2DEvents {
  onRotateLeft?: () => void;
  onRotateRight?: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomSliderUpdate: (value: number) => void;
  onAltitudeUp?: () => void;
  onAltitudeDown?: () => void;
  onResetCamera?: () => void;
  onNextTurn: () => void;
  onNextUnit: () => void;
  onReset: () => void;
  onRest: () => void;
  onUnitRetreat?: () => void;
  onRetreat?: () => void;
  onSurrender?: () => void;
  onActiveAbility1?: () => void;
  onToggleStats?: () => void;
  onToggleFps?: (showFps: boolean) => void;
  onToggleGrid?: (showGrid: boolean) => void;
  onToggleCoords?: (showCoords: boolean) => void;
  onToggleHealthbars?: (showHealthbars: boolean) => void;
  onToggleMusic?: (musicOn: boolean) => void;
  onToggleSceneInspector?: (showInspector: boolean) => void;
  onToggleHardwareCursor?: (hide: boolean) => void;
  onToggleDamageIndicators?: (showDamageIndicators: boolean) => void;
  onToggleShowDeadUnits?: (enabled: boolean) => void;
  onCorpseDurationChange?: (sec: number) => void;
  onAnimationSpeedChange?: (speed: number) => void;
  onToggleAutoBattle?: (enabled: boolean) => void;
  onAutoBattlePersonalityChange?: (personality: CPUPersonalityType) => void;
  onExitReplay?: () => void;
  onWeatherChange?: (weather: WeatherType) => void;
  onToggleRimLighting?: (enabled: boolean) => void;
  onToggleTiltShift?: (enabled: boolean) => void;
  onToggleSimpleTrees?: (enabled: boolean) => void;
  onInternalResolutionScalingChange?: (scaling: number) => void;
  onSaveBattle?: (name: string) => boolean;
  onLoadSave?: (entry: BattleSaveEntry) => void;
}

/**
 * 2D PixiJS UI overlay for the 3D Battle Arena.
 * Contains TopSidePanel, CommonControls (Rest, End Turn, Next Unit, Zoom, Menu),
 * UnitStatsPanel, EnemyStatsPanel, BattleMenuPanel, and TurnChangeDisplay banners.
 */
export class BattleHud2D {
  public readonly container: Container = new Container();

  public readonly uiRenderGroup: Container = new Container();
  public readonly uiPlusRenderGroup: Container = new Container();
  public readonly uiCursorRenderGroup: Container = new Container();

  public commonControls!: CommonControls;
  public topSidePanel?: TopSidePanel;
  public battleMenuPanel?: BattleMenuPanel;
  public postBattlePanel?: PostBattlePanel;
  public unitStats?: UnitStatsPanel;
  public enemyStats?: EnemyStatsPanel;
  public battleLogPanel?: BattleLogPanel;
  public unitRosterSidebar?: UnitRosterSidebar;
  private lastRosterSignature: string = '';
  public damagePreviewTooltip?: DamagePreviewTooltip;
  public terrainTooltip?: TerrainTooltip;
  public onShowEnemyStats?: (creature: Creature) => void;
  public onHideEnemyStats?: () => void;
  public fpsText?: BitmapText;
  private fpsTracker: FpsDisplayTracker = new FpsDisplayTracker(5000);
  public versionText?: BitmapText;
  public turnChangeDisplay: TurnChangeCollection = new TurnChangeCollection();
  public softCursorSprite?: Sprite;
  public targetAcquirementBanner?: Container;
  public targetAcquirementText?: Text;
  public targetAcquirementBg?: NineSliceSprite;

  private gameVersion: string = pkg.version;
  private assets: GameAssets;
  public readonly settings: BattleSettings;
  private battle: Battle;
  private cpuPlayer?: CPUPlayer;
  private playerCpuPlayer?: CPUPlayer;
  public isAutoBattleEnabled: boolean = false;
  public autoBattlePersonality: CPUPersonalityType = CPUPersonalityType.DEFENSIVE;
  private screenWidth: number = UnitStatsPanel.NATIVE_WIDTH;
  private screenHeight: number = UnitStatsPanel.NATIVE_HEIGHT;
  private stageWidth: number = UnitStatsPanel.NATIVE_WIDTH;
  private stageHeight: number = UnitStatsPanel.NATIVE_HEIGHT;
  private armyNames: [string, string] = [
    "The Count of Ekkina",
    "Knights of the Grand Duke"
  ];

  constructor(
    assets: GameAssets,
    settings: BattleSettings,
    battle: Battle,
    cpuPlayer?: CPUPlayer,
    armyNames?: [string, string],
    gameVersion?: string
  ) {
    this.assets = assets;
    this.settings = settings;
    setActiveUISoundSystem(undefined, this.settings);
    this.battle = battle;
    this.cpuPlayer = cpuPlayer;
    this.playerCpuPlayer = CPUPlayerFactory.create(this.autoBattlePersonality, this.battle);
    if (armyNames) {
      this.armyNames = armyNames;
    } else if (battle.armyNames) {
      this.armyNames = battle.armyNames;
    }
    if (gameVersion) {
      this.gameVersion = gameVersion;
    }

    this.container.addChild(this.uiRenderGroup);
    this.container.addChild(this.uiPlusRenderGroup);
    this.container.addChild(this.uiCursorRenderGroup);

    this.initializeFpsIndicator();
    this.initializeTargetAcquirementBanner();
  }

  public initialize(events: BattleHud2DEvents): void {
    if (this.assets.uiSheet) {
      this.turnChangeDisplay.setUISheet(this.assets.uiSheet);
      if (this.assets.softCursorTextures['default']) {
        this.softCursorSprite = new Sprite(this.assets.softCursorTextures['default']);
        this.uiCursorRenderGroup.addChild(this.softCursorSprite);
      }
      this.unitStats = new UnitStatsPanel(this.uiPlusRenderGroup, this.assets.uiSheet, this.battle.traitsConfig, this.battle);
      this.unitStats.onSkillClick = (index: number, _ability?: Ability, creature?: Creature) => {
        this.battle.selectActiveAbilityForCurrentUnit(index, creature);
        const active = this.battle.getActiveCreature();
        if (active) {
          this.updateUnitStats(active);
        }
        this.hideEnemyStats();
        this.updateTargetAcquirementHint();
      };
      this.unitStats.onRestClick = () => {
        if (this.commonControls?.isRestEnabled !== false) {
          events.onRest();
        }
      };
      this.unitStats.onNextUnitClick = () => events.onNextUnit();
      this.unitStats.onEndTurnClick = () => events.onNextTurn();
      if (this.settings.hex.showStats) {
        this.unitStats.show();
      } else {
        this.unitStats.hide();
      }
      this.enemyStats = new EnemyStatsPanel(this.uiPlusRenderGroup, this.assets.uiSheet, this.battle.traitsConfig);
      this.enemyStats.hide();
      this.damagePreviewTooltip = new DamagePreviewTooltip(this.uiPlusRenderGroup, this.assets.uiSheet);
      this.damagePreviewTooltip.hide();
    }
    this.terrainTooltip = new TerrainTooltip(this.uiPlusRenderGroup, this.assets.uiSheet);
    this.terrainTooltip.hide();

    this.battleLogPanel = new BattleLogPanel(this.uiPlusRenderGroup, this.battle.battleLog);
    this.unitRosterSidebar = new UnitRosterSidebar(
      this.uiPlusRenderGroup,
      this.battle,
      this.assets.unitsSheet,
      this.settings.unitRosterMode
    );
    this.unitRosterSidebar.onSquadClick = (creature) => {
      if (creature.isAlive && creature.armyAlignment !== this.battle.currentArmyIndex) {
        this.showEnemyStats(creature);
      }
    };

    this.initializeCommonControls(events);
    if (this.unitStats && this.commonControls) {
      this.unitStats.bindCommonControls(this.commonControls);
    }
    this.initializeTopPanel();
    this.updateArmyNames();

    const gameEl =
      typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('game')
        : null;
    const initW =
      gameEl && gameEl.clientWidth > 0
        ? gameEl.clientWidth
        : typeof window !== 'undefined' && window.innerWidth > 0
          ? window.innerWidth
          : this.screenWidth;
    const initH =
      gameEl && gameEl.clientHeight > 0
        ? gameEl.clientHeight
        : typeof window !== 'undefined' && window.innerHeight > 0
          ? window.innerHeight
          : this.screenHeight;
    this.resize(initW, initH);
  }

  public resize(width: number, height: number): void {
    if (width > 0) this.screenWidth = width;
    if (height > 0) this.screenHeight = height;
    const scaleX = this.screenWidth / UnitStatsPanel.NATIVE_WIDTH;
    const scaleY = this.screenHeight / UnitStatsPanel.NATIVE_HEIGHT;
    const minScale = Math.min(scaleX, scaleY) || 1;
    const stageW = this.screenWidth / minScale;
    const stageH = this.screenHeight / minScale;
    this.stageWidth = stageW;
    this.stageHeight = stageH;

    // Double tooltip size (font & panel) on narrow displays for legibility
    const isNarrowScreen =
      this.screenWidth < 1200 || this.screenWidth / Math.max(1, this.screenHeight) < 1.35;
    const tooltipScale = isNarrowScreen ? 2.0 : 1.0;
    this.damagePreviewTooltip?.setDisplayScale(tooltipScale);
    this.terrainTooltip?.setDisplayScale(tooltipScale);

    const topLayout = this.topSidePanel?.centerInViewport(stageW);
    if (topLayout) {
      const camLayout = this.commonControls?.layoutCameraControls(
        topLayout.rightX,
        topLayout.bottomY
      );
      if (this.fpsText && camLayout) {
        this.fpsText.x = camLayout.buttonRightX + 14;
        this.fpsText.y = 4;
      }
      if (this.versionText) {
        this.versionText.x = Math.round((topLayout.x + topLayout.rightX) / 2);
        this.versionText.y = Math.round(topLayout.bottomY + 4);
      }
    } else if (this.versionText) {
      this.versionText.x = Math.round(stageW / 2);
      this.versionText.y = 69;
    }

    let unitStatsTopY: number | undefined;
    if (this.unitStats) {
      this.unitStats.layoutForScreenSize(this.screenWidth, this.screenHeight);
      unitStatsTopY = this.unitStats.window.y;
      this.battleLogPanel?.layoutAboveUnitStats(
        this.unitStats.window.x,
        this.unitStats.window.y,
        1840
      );
    } else if (this.commonControls && typeof this.commonControls.setPanelOrigin === 'function') {
      const originX = Math.round((stageW - 1840) / 2);
      const originY = Math.round(stageH - 140 - UnitStatsPanel.BOTTOM_MARGIN);
      unitStatsTopY = originY;
      this.commonControls.setPanelOrigin(originX, originY);
      this.battleLogPanel?.layoutAboveUnitStats(originX, originY, 1840);
    }

    if (this.unitRosterSidebar) {
      this.unitRosterSidebar.layoutForViewport(
        this.screenWidth,
        this.screenHeight,
        stageW,
        stageH,
        unitStatsTopY,
        false
      );
    }
  }

  public setUnitRosterMode(mode: UnitRosterMode): void {
    this.settings.setUnitRosterMode(mode);
    this.settings.save();
    this.battleMenuPanel?.setUnitRosterMode(this.settings.unitRosterMode);
    this.unitRosterSidebar?.setMode(this.settings.unitRosterMode);
  }

  public refreshUnitRoster(): void {
    if (!this.unitRosterSidebar) return;
    this.lastRosterSignature = this.computeRosterSignature();
    this.unitRosterSidebar.refresh();
  }

  private computeRosterSignature(): string {
    const active = this.battle.getActiveCreature();
    const parts: string[] = [active?.GUID?.toString?.() ?? ''];
    for (let armyIdx = 0; armyIdx < 2; armyIdx++) {
      const squads = this.battle.getInitialCreatures(armyIdx);
      for (const s of squads) {
        parts.push(
          `${s.aliveModelCount}:${s.isAlive ? 1 : 0}:${(s as any).hasRetreated ? 1 : 0}:${(s as any).isRoutedFromBattle ? 1 : 0}`
        );
      }
    }
    parts.push(`c:${this.battle.casualties?.length ?? 0}`);
    parts.push(`r:${this.battle.routedCreatures?.length ?? 0}`);
    return parts.join('|');
  }

  public setCpuPlayer(cpuPlayer: CPUPlayer | undefined): void {
    this.cpuPlayer = cpuPlayer;
    this.updateArmyNames();
  }

  public getPlayerCpuPlayer(): CPUPlayer | undefined {
    return this.playerCpuPlayer;
  }

  public setAutoBattleEnabled(enabled: boolean): void {
    this.isAutoBattleEnabled = enabled;
    this.commonControls?.setAutoBattleEnabled(enabled);
    this.battle.army_control[0] = enabled ? ArmyControlType.AI : ArmyControlType.PLAYER;

    if (enabled) {
      this.battle.cancelTargetForAbilityIfApplicable();
      this.hideEnemyStats();
      this.hideDamagePreview();
      if (!this.playerCpuPlayer || this.playerCpuPlayer.personalityName !== this.autoBattlePersonality) {
        this.playerCpuPlayer = CPUPlayerFactory.create(this.autoBattlePersonality, this.battle);
      } else {
        this.playerCpuPlayer.reset();
      }
    } else {
      this.playerCpuPlayer?.reset();
      if (this.battle.currentArmyIndex === 0 && !this.battle.isFinished()) {
        if (this.battle.activeCreatureIndex < 0 || !this.battle.getActiveCreature()) {
          this.battle.selectNextUnitAndGetIndex();
        } else {
          this.battle.reselectCurrentUnit();
        }
      }
    }

    this.updateArmyNames();
    this.updateTargetAcquirementHint();
  }

  public toggleAutoBattle(): boolean {
    this.setAutoBattleEnabled(!this.isAutoBattleEnabled);
    return this.isAutoBattleEnabled;
  }

  public setAutoBattlePersonality(personality: CPUPersonalityType): void {
    this.autoBattlePersonality = personality;
    this.commonControls?.setAutoBattlePersonality(personality, false);
    this.playerCpuPlayer = CPUPlayerFactory.create(personality, this.battle);
    this.updateArmyNames();
  }

  public getFormattedArmyName(armyIndex: number): string {
    const baseName = this.armyNames[armyIndex] ?? (armyIndex === 0 ? "The Count of Ekkina's 1st Army" : "Knights of The Grand Duke");
    const isPlayer = this.battle.army_control[armyIndex] === ArmyControlType.PLAYER;

    let tag = '';
    if (isPlayer) {
      tag = 'Human';
    } else {
      const personality =
        armyIndex === 0 && this.isAutoBattleEnabled
          ? (this.playerCpuPlayer?.personalityName ?? this.autoBattlePersonality)
          : this.cpuPlayer?.personalityName;
      if (personality) {
        const capitalized = personality.charAt(0).toUpperCase() + personality.slice(1);
        tag = `CPU ${capitalized}`;
      } else {
        tag = 'CPU';
      }
    }

    if (armyIndex === 0) {
      return `${baseName} - ${tag}`;
    } else {
      return `${tag} - ${baseName}`;
    }
  }

  public updateArmyNames(): void {
    if (!this.topSidePanel) return;
    this.topSidePanel.setLeftArmyName(this.getFormattedArmyName(0));
    this.topSidePanel.setRightArmyName(this.getFormattedArmyName(1));
  }

  private initializeCommonControls(events: BattleHud2DEvents): void {
    this.commonControls = new CommonControls({
      zoomMin: 75,
      zoomMax: 400,
      zoomStep: 5,
      zoomValue: 100,
    });
    this.commonControls.initializeButtons();

    const dockedButtons = new Set<any>([
      this.commonControls.unitRetreatButton,
      this.commonControls.restButton,
      this.commonControls.nextUnitButton,
      this.commonControls.nextTurnButton,
    ]);
    this.commonControls.getControls().forEach((control) => {
      if (dockedButtons.has(control)) {
        this.uiPlusRenderGroup.addChild(control);
      } else {
        this.uiRenderGroup.addChild(control);
      }
    });

    if (this.assets.uiSheet) {
      this.battleMenuPanel = new BattleMenuPanel(this.uiPlusRenderGroup, this.assets.uiSheet);
      this.battleMenuPanel.battle = this.battle;
      this.battleMenuPanel.setSoundValues(this.settings.sound.musicVolume, this.settings.sound.soundVolume);
      this.battleMenuPanel.setAnimationSpeed(this.settings.animationSpeed);
      this.battleMenuPanel.onAnimationSpeedChange = (speed) => {
        this.settings.setAnimationSpeed(speed);
        this.settings.save();
        if (events.onAnimationSpeedChange) {
          events.onAnimationSpeedChange(this.settings.animationSpeed);
        }
      };
      this.battleMenuPanel.setWeather(this.settings.weather);
      this.battleMenuPanel.onWeatherChange = (weather) => {
        this.settings.weather = weather;
        this.settings.save();
        if (events.onWeatherChange) {
          events.onWeatherChange(weather);
        }
      };
      this.battleMenuPanel.setRimLightingEnabled(this.settings.unitRimLighting);
      this.battleMenuPanel.onToggleRimLighting = (enabled) => {
        this.settings.unitRimLighting = enabled;
        this.settings.save();
        events.onToggleRimLighting?.(enabled);
      };
      this.battleMenuPanel.setTiltShiftEnabled(this.settings.tiltShift);
      this.battleMenuPanel.onToggleTiltShift = (enabled) => {
        this.settings.tiltShift = enabled;
        this.settings.save();
        events.onToggleTiltShift?.(enabled);
      };
      this.battleMenuPanel.setSimpleTreesEnabled(this.settings.simpleTrees);
      this.battleMenuPanel.onToggleSimpleTrees = (enabled) => {
        this.settings.simpleTrees = enabled;
        this.settings.save();
        events.onToggleSimpleTrees?.(enabled);
      };
      this.battleMenuPanel.setShowDeadUnitsEnabled(this.settings.showDeadUnits);
      this.battleMenuPanel.onToggleShowDeadUnits = (enabled) => {
        this.settings.showDeadUnits = enabled;
        this.settings.save();
        events.onToggleShowDeadUnits?.(enabled);
      };
      this.battleMenuPanel.setCorpseDurationSec(this.settings.corpseDurationSec);
      this.battleMenuPanel.onCorpseDurationChange = (sec) => {
        this.settings.setCorpseDurationSec(sec);
        this.settings.save();
        events.onCorpseDurationChange?.(this.settings.corpseDurationSec);
      };
      this.battleMenuPanel.setInternalResolutionScaling(this.settings.internalResolutionScaling);
      this.battleMenuPanel.onInternalResolutionScalingChange = (scaling) => {
        this.settings.setInternalResolutionScaling(scaling);
        this.settings.save();
        events.onInternalResolutionScalingChange?.(this.settings.internalResolutionScaling);
      };
      this.battleMenuPanel.setUnitRosterMode(this.settings.unitRosterMode);
      this.battleMenuPanel.onUnitRosterModeChange = (mode) => {
        this.setUnitRosterMode(mode);
      };
      this.battleMenuPanel.onSaveBattle = (name) => {
        if (events.onSaveBattle) {
          return events.onSaveBattle(name);
        }
        SaveManager.saveBattle(this.battle, name);
        return true;
      };
      this.battleMenuPanel.onLoadSave = (entry) => {
        if (events.onLoadSave) {
          events.onLoadSave(entry);
        } else {
          SaveManager.loadBattle(entry, this.battle);
        }
      };
      this.battleMenuPanel.setHardwareCursorHidden(this.settings.hideHardwareCursor);
      this.battleMenuPanel.hide();
    }

    this.postBattlePanel = new PostBattlePanel(
      this.uiPlusRenderGroup,
      this.assets.unitsSheet,
      this.assets.bannersSheet
    );

    this.commonControls.menuButton?.onPress.connect(() => {
      this.battleMenuPanel?.toggleVisibility();
    });

    this.commonControls.setAutoBattleEnabled(this.isAutoBattleEnabled);
    this.commonControls.setAutoBattlePersonality(this.autoBattlePersonality, false);

    this.commonControls.autoBattleButton?.onPress.connect(() => {
      const enabled = this.toggleAutoBattle();
      events.onToggleAutoBattle?.(enabled);
    });

    this.commonControls.exitReplayButton?.onPress.connect(() => {
      events.onExitReplay?.();
    });

    if (this.commonControls.autoBattlePersonalityDropdown) {
      this.commonControls.autoBattlePersonalityDropdown.onChange = (personality) => {
        this.setAutoBattlePersonality(personality);
        events.onAutoBattlePersonalityChange?.(personality);
      };
    }

    this.battleMenuPanel?.toggleGridButton?.onPress.connect(() => {
      this.settings.hex.showGrid = !this.settings.hex.showGrid;
      this.settings.save();
      if (events.onToggleGrid) {
        events.onToggleGrid(this.settings.hex.showGrid);
      }
    });

    this.battleMenuPanel?.toggleCoordsButton?.onPress.connect(() => {
      this.settings.debug.showCoords = !this.settings.debug.showCoords;
      this.settings.save();
      if (events.onToggleCoords) {
        events.onToggleCoords(this.settings.debug.showCoords);
      }
    });

    this.battleMenuPanel?.showHealthbarsButton?.onPress.connect(() => {
      this.settings.hex.showHealthbars = !this.settings.hex.showHealthbars;
      this.settings.save();
      events.onToggleHealthbars?.(this.settings.hex.showHealthbars);
    });

    this.battleMenuPanel?.toggleDamageIndicatorsButton?.onPress.connect(() => {
      this.settings.hex.showDamageIndicators = !this.settings.hex.showDamageIndicators;
      this.settings.save();
      if (events.onToggleDamageIndicators) {
        events.onToggleDamageIndicators(this.settings.hex.showDamageIndicators);
      }
    });

    this.battleMenuPanel?.musicVolumeSlider?.onUpdate.connect((val) => {
      const vol = Math.max(0, Math.min(1, val / 100));
      const wasMusicOn = this.settings.sound.musicOn;
      this.settings.sound.musicVolume = vol;
      this.settings.sound.musicOn = vol > 0;
      this.settings.save();
      if (this.musicManager) {
        void this.musicManager.updateVolume(this.settings);
      } else {
        try {
          if (vol <= 0) {
            sound.stop('track_dark_whispers');
          } else if (!wasMusicOn) {
            sound.play('track_dark_whispers', { loop: true, volume: vol });
          } else {
            sound.volume('track_dark_whispers', vol);
          }
        } catch {}
      }
      if (events.onToggleMusic && wasMusicOn !== this.settings.sound.musicOn) {
        events.onToggleMusic(this.settings.sound.musicOn);
      }
    });

    this.battleMenuPanel?.soundVolumeSlider?.onUpdate.connect((val) => {
      const vol = Math.max(0, Math.min(1, val / 100));
      this.settings.sound.soundVolume = vol;
      this.settings.sound.soundOn = vol > 0;
      this.settings.save();
    });

    this.battleMenuPanel?.toggleSceneInspectorButton?.onPress.connect(() => {
      this.settings.debug.showSceneInspector = !this.settings.debug.showSceneInspector;
      this.settings.save();
      if (events.onToggleSceneInspector) {
        events.onToggleSceneInspector(this.settings.debug.showSceneInspector);
      }
    });

    this.battleMenuPanel?.toggleStatsButton?.onPress.connect(() => {
      this.toggleUnitStats();
      if (events.onToggleStats) {
        events.onToggleStats();
      }
    });

    this.battleMenuPanel?.toggleFpsButton?.onPress.connect(() => {
      this.setFpsVisible(!this.settings.debug.showFps);
      this.settings.save();
      if (events.onToggleFps) {
        events.onToggleFps(this.settings.debug.showFps);
      }
    });

    this.battleMenuPanel?.toggleHardwareCursorButton?.onPress.connect(() => {
      this.settings.hideHardwareCursor = !this.settings.hideHardwareCursor;
      this.settings.save();
      this.battleMenuPanel?.setHardwareCursorHidden(this.settings.hideHardwareCursor);
      if (events.onToggleHardwareCursor) {
        events.onToggleHardwareCursor(this.settings.hideHardwareCursor);
      }
    });

    if (events.onRotateLeft) {
      this.commonControls.rotateLeftButton?.onPress.connect(() => events.onRotateLeft!());
    }
    if (events.onRotateRight) {
      this.commonControls.rotateRightButton?.onPress.connect(() => events.onRotateRight!());
    }
    let isSyncingZoomSlider = false;
    const applyZoomStep = (delta: number) => {
      isSyncingZoomSlider = true;
      const nextVal = this.commonControls.stepZoom(delta);
      isSyncingZoomSlider = false;
      events.onZoomSliderUpdate(nextVal);
    };
    this.commonControls.zoomInButton?.onPress.connect(() =>
      applyZoomStep(CommonControls.ZOOM_BUTTON_STEP)
    );
    this.commonControls.zoomOutButton?.onPress.connect(() =>
      applyZoomStep(-CommonControls.ZOOM_BUTTON_STEP)
    );
    this.commonControls.zoomSlider?.onUpdate.connect((val) => {
      if (!isSyncingZoomSlider) {
        events.onZoomSliderUpdate(val);
      }
    });
    if (events.onAltitudeUp) {
      this.commonControls.altitudeUpButton?.onPress.connect(() => events.onAltitudeUp!());
    }
    if (events.onAltitudeDown) {
      this.commonControls.altitudeDownButton?.onPress.connect(() => events.onAltitudeDown!());
    }
    if (events.onResetCamera) {
      this.commonControls.resetCameraButton?.onPress.connect(() => {
        isSyncingZoomSlider = true;
        this.commonControls.setZoomValue(100);
        isSyncingZoomSlider = false;
        events.onResetCamera!();
      });
    }

    this.commonControls.nextTurnButton?.onPress.connect(() => events.onNextTurn());
    this.commonControls.nextUnitButton?.onPress.connect(() => events.onNextUnit());
    this.commonControls.restButton?.onPress.connect(() => {
      if (this.commonControls?.isRestEnabled !== false) {
        events.onRest();
      }
    });
    if (events.onUnitRetreat) {
      this.commonControls.unitRetreatButton?.onPress.connect(() => {
        if (this.commonControls?.isUnitRetreatEnabled !== false) {
          events.onUnitRetreat!();
        }
      });
    }
    this.commonControls.resetButton?.onPress.connect(() => events.onReset());

    if (events.onActiveAbility1) {
      this.commonControls.activeAbility1Button?.onPress.connect(() => events.onActiveAbility1!());
    }
    if (events.onRetreat) {
      this.commonControls.retreatButton?.onPress.connect(() => events.onRetreat!());
    }
    if (events.onSurrender) {
      this.commonControls.surrenderButton?.onPress.connect(() => events.onSurrender!());
    }
  }

  private initializeFpsIndicator(): void {
    const fpsFontSize = (this.settings.debug.fpsFontSize || 14) * 2;
    this.fpsText = new BitmapText({
      text: 'FPS\n0\n(0)',
      style: {
        fontFamily: this.settings.debug.fpsFontFamily || 'Modern Antiqua',
        fontSize: fpsFontSize,
        align: 'center',
      },
    });
    this.fpsText.x = 1836;
    this.fpsText.y = 4;
    this.fpsText.alpha = this.settings.debug.fpsAlpha ?? 0.7;
    this.fpsText.visible = this.settings.debug.showFps;
    this.fpsText.eventMode = 'none';
    this.uiRenderGroup.addChild(this.fpsText);

    this.versionText = new BitmapText({
      text: `Hexes Of Battle v.${this.gameVersion}`,
      style: {
        fontFamily: this.settings.debug.fpsFontFamily || 'Modern Antiqua',
        fontSize: this.settings.debug.fpsFontSize || 14,
        align: 'center',
      },
    });
    if (this.versionText.anchor) {
      if (typeof this.versionText.anchor.set === 'function') {
        this.versionText.anchor.set(0.5, 0);
      } else {
        (this.versionText.anchor as any).x = 0.5;
        (this.versionText.anchor as any).y = 0;
      }
    }
    this.versionText.x = 960;
    this.versionText.y = 69;
    this.versionText.alpha = this.settings.debug.fpsAlpha ?? 0.7;
    this.versionText.visible = this.settings.debug.showFps;
    this.versionText.eventMode = 'none';
    this.uiRenderGroup.addChild(this.versionText);
  }

  private initializeTopPanel(): void {
    if (!this.assets.uiSheet) return;

    this.topSidePanel = new TopSidePanel(this.uiRenderGroup, this.assets.uiSheet);

    const bannerLeftTexture = this.getBannerTextureForArmyIndex(0);
    const bannerRightTexture = this.getBannerTextureForArmyIndex(1);
    this.topSidePanel.setLeftBannerTexture(bannerLeftTexture);
    this.topSidePanel.setRightBannerTexture(bannerRightTexture);

    this.topSidePanel.setLeftArmyName(this.getFormattedArmyName(0));
    this.topSidePanel.setRightArmyName(this.getFormattedArmyName(1));
    this.topSidePanel.setActiveArmyIndex(0);
    this.topSidePanel.setTurnNumber(this.battle.turnNumber);
  }

  public getBannerTextureForArmyIndex(armyIndex: number): Texture | undefined {
    if (!this.assets.bannersSheet) return undefined;
    const name = this.battle.getBannerForArmy(armyIndex);
    return this.assets.bannersSheet.textures[name] || this.assets.bannersSheet.textures['banner1.png'];
  }

  public showTurnBanner(turnNum: number, armyIdx: number): void {
    const isPlayer = this.battle.army_control[armyIdx] === ArmyControlType.PLAYER;
    const baseName = this.armyNames[armyIdx] ?? (armyIdx === 0 ? "Player 1" : "Player 2");
    const bannerText = `Turn ${turnNum + 1}\n${baseName} (${isPlayer ? 'Human' : 'CPU'})`;
    const texture = this.getBannerTextureForArmyIndex(armyIdx);

    this.turnChangeDisplay.addTurnChange(bannerText, this.uiPlusRenderGroup, { x: 500, y: 350 }, texture);

    if (this.topSidePanel) {
      this.topSidePanel.setActiveArmyIndex(armyIdx);
      this.topSidePanel.setTurnNumber(turnNum);
    }
    if (this.commonControls?.nextTurnButton) {
      this.commonControls.nextTurnButton.filters = [];
    }
  }

  public showVictoryBanner(victorArmyIndex: number): void {
    const isDraw = victorArmyIndex < 0;
    if (this.topSidePanel && !isDraw) {
      this.topSidePanel.setActiveArmyIndex(victorArmyIndex);
    }

    this.showPostBattleScreen(victorArmyIndex);
  }

  public showPostBattleScreen(victorArmyIndex?: number): void {
    if (this.postBattlePanel && this.battle) {
      const victor =
        victorArmyIndex !== undefined ? victorArmyIndex : this.battle.checkVictoryConditions();
      const bannerTexture =
        victor >= 0 ? this.getBannerTextureForArmyIndex(victor) : undefined;
      this.postBattlePanel.show(this.battle, victor, bannerTexture);
    }
  }

  public hidePostBattleScreen(): void {
    this.postBattlePanel?.hide();
  }

  public showEndTurnRecommendation(): void {
    if (this.commonControls?.nextTurnButton) {
      this.commonControls.nextTurnButton.filters = [
        new AdvancedBloomFilter({ threshold: 0.25, bloomScale: 1, brightness: 1, blur: 5, quality: 3 }),
      ];
    }
  }

  public updateActiveUnitAbility(creature?: Creature): void {
    let description = '';
    let canUse = true;

    if (creature && creature.abilities.length > 0) {
      const ability = creature.abilities[0];
      description = ability.tooltipName || ability.name;
      if (creature.isQuickDrawActive) {
        description = `${description} [ON]`;
      }
      if (this.battle) {
        canUse = this.battle.verifyAbilityUseByCreatureHasResources(ability, creature);
      }
    }

    if (this.commonControls?.activeAbility1Button) {
      this.commonControls.activeAbility1Button.text = description;
      this.commonControls.activeAbility1Button.visible = false; // Replaced by skill icon buttons in unit stats panel
      this.commonControls.activeAbility1Button.alpha = canUse ? 1.0 : 0.4;
    }

    if (this.commonControls) {
      const canRest = creature ? (this.unitStats ? this.unitStats.isRestApplicable(creature) : creature.canRest()) : false;
      if (typeof this.commonControls.setRestApplicable === 'function') {
        this.commonControls.setRestApplicable(canRest);
      } else if (this.commonControls.restButton) {
        this.commonControls.restButton.alpha = canRest ? 1.0 : 0.4;
      }
      const canUnitRetreat = Boolean(
        creature &&
          creature.isAlive &&
          !creature.isPanickedOrRouting &&
          creature.stats.stamina > 0 &&
          creature.live_stats.remaining_movement > 0
      );
      if (typeof this.commonControls.setUnitRetreatApplicable === 'function') {
        this.commonControls.setUnitRetreatApplicable(canUnitRetreat);
      } else if (this.commonControls.unitRetreatButton) {
        this.commonControls.unitRetreatButton.alpha = canUnitRetreat ? 1.0 : 0.4;
      }
    }

    if (creature && this.unitStats?.isVisible()) {
      this.unitStats.setCreature(creature);
      this.unitStats.update();
    }
  }

  public getFaceTextureForCreature(creature: Creature): Texture | undefined {
    if (!this.assets.unitsSheet) return undefined;
    if (creature.portrait && this.assets.unitsSheet.textures[creature.portrait]) {
      return this.assets.unitsSheet.textures[creature.portrait];
    }
    let faceName = 'peasant_face.png';
    switch (creature.creatureType) {
      case CreatureType.PEASANT:
      case 'peasant' as any:
        faceName = 'peasant_face.png';
        break;
      case CreatureType.PEASANT_ARCHER:
      case 'peasant_archer' as any:
        faceName = 'peasant_archer_face.png';
        break;
      case CreatureType.SWORDSMAN:
      case 'swordsman' as any:
      case 'swordman' as any:
        faceName = 'swordman_face.png';
        break;
      case CreatureType.SPEARMAN:
      case 'spearman' as any:
        faceName = 'spearman_face.png';
        break;
      case CreatureType.CROSSBOWMAN:
      case 'crossbowman' as any:
        faceName = 'crossbowman_face.png';
        break;
      case CreatureType.ARCHER:
      case 'archer' as any:
        faceName = 'peasant_archer_face.png';
        break;
      case CreatureType.BARBARIAN:
      case 'barbarian' as any:
        faceName = 'barbarian_face.png';
        break;
      case CreatureType.HEAVY_KNIGHTS:
      case 'heavy_knights' as any:
      case CreatureType.HERO_COMMANDER:
      case 'hero_commander' as any:
        faceName = 'swordman_face.png';
        break;
      case CreatureType.BEHEMOTH:
      case 'behemoth' as any:
        faceName = 'barbarian_face.png';
        break;
      case CreatureType.SLINGER:
      case 'slinger' as any:
        faceName = 'slinger_face.png';
        break;
      case CreatureType.HEALER:
      case 'healer' as any:
        faceName = 'peasant_face.png';
        break;
      case CreatureType.MACEMAN:
      case 'maceman' as any:
        faceName = 'spearman_face.png';
        break;
      case CreatureType.ARMORED_KNIGHT:
      case 'armored-knight' as any:
      case 'armored_knight' as any:
        faceName = 'swordman_face.png';
        break;
      default:
        faceName = 'peasant_face.png';
        break;
    }
    return this.assets.unitsSheet.textures[faceName];
  }

  public updateUnitStats(creature?: Creature): void {
    if (!this.unitStats || !creature) return;
    const bannerTexture = this.getBannerTextureForArmyIndex(creature.armyAlignment);
    this.unitStats.setBannerTexture(bannerTexture);
    this.unitStats.setCreature(creature);
    this.unitStats.setTraitsConfig(this.battle.traitsConfig);

    const faceTexture = this.getFaceTextureForCreature(creature);
    this.unitStats.setFaceTexture(faceTexture);
    this.unitStats.update();

    if (this.commonControls) {
      const canRest = this.unitStats.isRestApplicable(creature);
      if (typeof this.commonControls.setRestApplicable === 'function') {
        this.commonControls.setRestApplicable(canRest);
      } else if (this.commonControls.restButton) {
        this.commonControls.restButton.alpha = canRest ? 1.0 : 0.4;
      }
      const canUnitRetreat = Boolean(
        creature &&
          creature.isAlive &&
          !creature.isPanickedOrRouting &&
          creature.stats.stamina > 0 &&
          creature.live_stats.remaining_movement > 0
      );
      if (typeof this.commonControls.setUnitRetreatApplicable === 'function') {
        this.commonControls.setUnitRetreatApplicable(canUnitRetreat);
      } else if (this.commonControls.unitRetreatButton) {
        this.commonControls.unitRetreatButton.alpha = canUnitRetreat ? 1.0 : 0.4;
      }
    }
  }

  public toggleUnitStats(): void {
    if (!this.assets.uiSheet) return;
    if (!this.unitStats) {
      this.unitStats = new UnitStatsPanel(this.uiPlusRenderGroup, this.assets.uiSheet, this.battle.traitsConfig, this.battle);
      this.unitStats.onSkillClick = (index: number, _ability?: Ability, creature?: Creature) => {
        this.battle.selectActiveAbilityForCurrentUnit(index, creature);
        const active = this.battle.getActiveCreature();
        if (active) {
          this.updateUnitStats(active);
        }
        this.hideEnemyStats();
        this.updateTargetAcquirementHint();
      };
      if (this.commonControls) {
        this.unitStats.bindCommonControls(this.commonControls);
      }
      this.unitStats.layoutForScreenSize(this.screenWidth, this.screenHeight);
    }
    this.unitStats.toggleVisibility();
    this.settings.hex.showStats = this.unitStats.isVisible();
    this.settings.save();
    const active = this.battle.getActiveCreature();
    if (active) {
      this.updateUnitStats(active);
    }
  }

  public triggerSkill(index: number): boolean {
    if (this.isMenuBlockingInput()) return false;
    if (this.battle.hasRunningActions()) return false;
    if (this.battle.isCurrentTurnAI()) return false;

    const active = this.battle.getActiveCreature();
    if (!active || !active.isAlive) return false;

    if (this.unitStats) {
      if (this.unitStats.getCurrentCreature() !== active) {
        this.updateUnitStats(active);
      }
      const handled = this.unitStats.triggerSkill(index);
      if (handled) {
        this.updateTargetAcquirementHint();
      }
      return handled;
    } else {
      if (index >= active.abilities.length) return false;
      const ability = active.abilities[index];
      if (!this.battle.verifyAbilityUseByCreatureHasResources(ability, active)) return false;
      this.battle.selectActiveAbilityForCurrentUnit(index, active);
      this.updateTargetAcquirementHint();
      return true;
    }
  }

  public showEnemyStats(creature: Creature): void {
    if (this.battle.input_state === InputState.SELECT_ABILITY_TARGET) return;
    if (!this.enemyStats || !creature) return;
    const bannerTexture = this.getBannerTextureForArmyIndex(creature.armyAlignment);
    this.enemyStats.setBannerTexture(bannerTexture);
    this.enemyStats.setCreature(creature);
    this.enemyStats.setTraitsConfig(this.battle.traitsConfig);

    const faceTexture = this.getFaceTextureForCreature(creature);
    this.enemyStats.setFaceTexture(faceTexture);
    this.enemyStats.update();
    this.enemyStats.show();
    this.onShowEnemyStats?.(creature);
  }

  public hideEnemyStats(): void {
    this.enemyStats?.hide();
    this.onHideEnemyStats?.();
  }

  public showDamagePreview(preview: DamagePreviewResult, anchorX: number, anchorY: number): void {
    this.damagePreviewTooltip?.show(preview, anchorX, anchorY, this.stageWidth, this.stageHeight);
    if (this.terrainTooltip?.isVisible() && this.damagePreviewTooltip?.isVisible()) {
      const gap = Math.round(8 * (this.damagePreviewTooltip.displayScale || 1));
      const minTopY =
        this.damagePreviewTooltip.container.position.y +
        this.damagePreviewTooltip.getEffectiveHeight() +
        gap;
      this.terrainTooltip.setPosition(anchorX, anchorY, this.stageWidth, this.stageHeight, minTopY);
    }
  }

  public hideDamagePreview(): void {
    this.damagePreviewTooltip?.hide();
  }

  public showTerrainTooltip(coords: Coords, anchorX: number, anchorY: number): void {
    if (!this.terrainTooltip) return;
    const terrainType = this.battle.getTerrainAt(coords);
    const info = buildTerrainTooltipInfo(terrainType, this.battle.combatConfig);
    const minTopY = this.damagePreviewTooltip?.isVisible()
      ? this.damagePreviewTooltip.container.position.y +
        this.damagePreviewTooltip.getEffectiveHeight() +
        Math.round(8 * (this.damagePreviewTooltip.displayScale || 1))
      : undefined;
    this.terrainTooltip.show(info, anchorX, anchorY, this.stageWidth, this.stageHeight, minTopY);
  }

  public hideTerrainTooltip(): void {
    this.terrainTooltip?.hide();
  }

  public getSelectedEnemyCreature(): Creature | undefined {
    if (this.enemyStats?.isVisible()) {
      return this.enemyStats.getCreature();
    }
    return undefined;
  }

  public updateCursorPosition(coords: Coords): void {
    if (this.softCursorSprite) {
      this.softCursorSprite.position.set(coords.x, coords.y);
    }
    if (this.unitStats?.isVisible()) {
      this.unitStats.mousemove(coords);
    }
    if (this.enemyStats?.isVisible()) {
      this.enemyStats.mousemove(coords);
    }
  }

  public setHardwareCursorHidden(hidden: boolean): void {
    this.battleMenuPanel?.setHardwareCursorHidden(hidden);
  }

  public setWeather(weather: WeatherType): void {
    this.battleMenuPanel?.setWeather(weather);
  }

  public getWeather(): WeatherType {
    return this.battleMenuPanel?.getWeather() ?? this.settings.weather;
  }

  public setCursor(cursorHint?: string): void {
    if (!this.softCursorSprite) return;
    const hint = cursorHint || 'default';
    const tex = this.assets.softCursorTextures[hint] || this.assets.softCursorTextures['default'];
    if (tex && this.softCursorSprite.texture !== tex) {
      this.softCursorSprite.texture = tex;
      const srcAnchor = (tex as any).defaultAnchor;
      if (this.softCursorSprite.anchor) {
        this.softCursorSprite.anchor.set(srcAnchor ? srcAnchor.x : 0, srcAnchor ? srcAnchor.y : 0);
      }
    }
  }

  public setReplayMode(replayMode: boolean): void {
    this.commonControls?.setReplayMode(replayMode);
  }

  public isPointerOverUI(stageX: number, stageY: number): boolean {
    if (this.isMenuBlockingInput()) return true;

    // Enemy stats panel
    if (this.enemyStats?.isVisible() && this.enemyStats.containsPoint(stageX, stageY)) {
      return true;
    }

    // Battle Log toggle button & collapsible panel
    if (this.battleLogPanel?.containsPoint(stageX, stageY)) {
      return true;
    }

    // Unit Roster Sidebar (left & right edges)
    if (this.unitRosterSidebar?.containsPoint(stageX, stageY)) {
      return true;
    }

    // Unit stats panel (combined with abilities, perks, and common actions)
    if (this.unitStats?.isVisible() && this.unitStats.containsPoint(stageX, stageY)) {
      return true;
    }

    // Common actions dock on bottom right of the panel (Rest, Next Unit, End Turn)
    const panelX =
      this.unitStats?.window.x ??
      (typeof this.commonControls?.getPanelOrigin === 'function'
        ? this.commonControls.getPanelOrigin().x
        : CommonControls.DEFAULT_PANEL_ORIGIN.x);
    const panelY =
      this.unitStats?.window.y ??
      (typeof this.commonControls?.getPanelOrigin === 'function'
        ? this.commonControls.getPanelOrigin().y
        : CommonControls.DEFAULT_PANEL_ORIGIN.y);
    if (
      stageX >= panelX + 1510 &&
      stageX <= panelX + 1835 &&
      stageY >= panelY - 6 &&
      stageY <= panelY + 144
    ) {
      return true;
    }

    // Auto-battle button and CPU personality dropdown at top-left
    if (this.commonControls?.autoBattleButton?.visible) {
      const abBounds = CommonControls.AUTO_BATTLE_BUTTON_BOUNDS;
      if (
        stageX >= abBounds.x &&
        stageX <= abBounds.x + abBounds.width &&
        stageY >= abBounds.y &&
        stageY <= abBounds.y + abBounds.height
      ) {
        return true;
      }
    }
    if (
      this.commonControls?.autoBattlePersonalityDropdown?.visible &&
      this.commonControls.autoBattlePersonalityDropdown.containsStagePoint(stageX, stageY)
    ) {
      return true;
    }
    if (this.commonControls?.exitReplayButton?.visible) {
      const erBounds = CommonControls.EXIT_REPLAY_BUTTON_BOUNDS;
      if (
        stageX >= erBounds.x &&
        stageX <= erBounds.x + erBounds.width &&
        stageY >= erBounds.y &&
        stageY <= erBounds.y + erBounds.height
      ) {
        return true;
      }
    }

    // Left sidebar controls (Menu at top)
    if (stageX >= 0 && stageX <= 165) {
      if ((stageY >= 0 && stageY <= 65) || (stageY >= 295 && stageY <= 890)) {
        return true;
      }
    }

    // Top banner header
    if (stageY >= 0 && stageY <= 65) {
      return true;
    }

    // Camera dropdown toggle button & collapsible camera controls panel
    if (this.commonControls?.containsCameraControlPoint(stageX, stageY)) {
      return true;
    }

    // Active ability button
    if (this.commonControls?.activeAbility1Button?.visible) {
      if (stageX >= 800 && stageX <= 970 && stageY >= 790 && stageY <= 870) {
        return true;
      }
    }

    return false;
  }

  public handleClick(stageX: number, stageY: number): boolean {
    if (this.unitStats?.isVisible() && this.unitStats.containsPoint(stageX, stageY)) {
      return this.unitStats.click({ x: stageX, y: stageY });
    }
    return false;
  }

  public update(deltaMS: number, fps?: number): void {
    const animMultiplier = this.settings.getAnimationSpeedMultiplier();
    this.turnChangeDisplay.update(deltaMS * animMultiplier);
    this.updateTargetAcquirementHint();
    if (this.unitRosterSidebar) {
      const sig = this.computeRosterSignature();
      if (sig !== this.lastRosterSignature) {
        this.lastRosterSignature = sig;
        this.unitRosterSidebar.refresh();
      }
      this.unitRosterSidebar.update(deltaMS);
    }
    if (this.fpsText && fps !== undefined) {
      const rec = this.fpsTracker.record(fps, deltaMS);
      this.fpsText.text = `FPS\n${rec.current}\n(${rec.average})`;
      this.fpsText.visible = this.settings.debug.showFps;
    }
    if (this.versionText) {
      this.versionText.visible = this.settings.debug.showFps;
    }
  }

  public initializeTargetAcquirementBanner(): void {
    if (this.targetAcquirementBanner) return;

    this.targetAcquirementBanner = new Container();
    this.targetAcquirementBanner.position.set(800, 75);
    this.targetAcquirementBanner.eventMode = 'none';
    this.targetAcquirementBanner.visible = false;

    const bannerWidth = 720;
    const bannerHeight = 40;

    if (this.assets.uiSheet?.textures) {
      this.targetAcquirementBg = new NineSliceSprite({
        texture:
          this.assets.uiSheet.textures['thin_panel_semitransparent.png'] ||
          this.assets.uiSheet.textures['panel.png'] ||
          Texture.EMPTY,
        leftWidth: 8,
        topHeight: 8,
        rightWidth: 8,
        bottomHeight: 8,
      });
      this.targetAcquirementBg.width = bannerWidth;
      this.targetAcquirementBg.height = bannerHeight;
      this.targetAcquirementBg.position.set(-bannerWidth / 2, -bannerHeight / 2);
      this.targetAcquirementBg.tint = 0x162238;
      this.targetAcquirementBanner.addChild(this.targetAcquirementBg);
    }

    this.targetAcquirementText = new Text({
      text: '',
      style: {
        fontFamily: 'Modern Antiqua',
        fill: { color: '#ffea75', alpha: 1 },
        fontSize: 16,
        fontWeight: 'bold',
        align: 'center',
      },
    });
    this.targetAcquirementText.anchor.set(0.5, 0.5);
    this.targetAcquirementBanner.addChild(this.targetAcquirementText);

    this.uiPlusRenderGroup.addChild(this.targetAcquirementBanner);
  }

  public updateTargetAcquirementHint(): void {
    const isHumanTurn =
      this.battle.army_control[this.battle.currentArmyIndex] === ArmyControlType.PLAYER;
    if (
      isHumanTurn &&
      this.battle.input_state === InputState.SELECT_ABILITY_TARGET &&
      this.battle.abilityToApply
    ) {
      const abilityName = this.battle.abilityToApply.tooltipName || this.battle.abilityToApply.name || 'skill';
      this.showTargetAcquirementHint(abilityName);
    } else {
      this.hideTargetAcquirementHint();
    }
  }

  public showTargetAcquirementHint(skillName: string): void {
    if (!this.targetAcquirementBanner) {
      this.initializeTargetAcquirementBanner();
    }
    if (this.targetAcquirementText) {
      this.targetAcquirementText.text = `Select target for ${skillName}: Left-click on target to use, Right-click to cancel`;
    }
    if (this.targetAcquirementBanner) {
      this.targetAcquirementBanner.visible = true;
    }
    this.hideEnemyStats();
  }

  public hideTargetAcquirementHint(): void {
    if (this.targetAcquirementBanner) {
      this.targetAcquirementBanner.visible = false;
    }
  }

  public setFpsVisible(visible: boolean): void {
    this.settings.debug.showFps = visible;
    if (this.fpsText) {
      this.fpsText.visible = visible;
    }
    if (this.versionText) {
      this.versionText.visible = visible;
    }
  }

  public isFpsVisible(): boolean {
    return this.fpsText?.visible ?? this.settings.debug.showFps;
  }

  private musicManager?: import('../core/music-manager').MusicManager;

  public setMusicManager(musicManager?: import('../core/music-manager').MusicManager): void {
    this.musicManager = musicManager;
  }

  public isMenuBlockingInput(): boolean {
    return this.battleMenuPanel?.isVisible() ?? false;
  }

  public destroy(): void {
    this.postBattlePanel?.destroy();
    this.battleMenuPanel?.destroy();
    this.battleLogPanel?.destroy();
    this.unitRosterSidebar?.destroy();
    this.targetAcquirementBanner?.destroy({ children: true });
    this.versionText?.destroy();
    this.container.removeChildren();
  }
}
