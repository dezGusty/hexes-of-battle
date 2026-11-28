import * as THREE from 'three';
import { BattleSettings } from '../../battle/settings';
import { OverviewAmbientAudio } from '../../overview/overview-ambient-audio';
import { MerchantTurnMove, OverviewCampaign } from '../../overview/overview-campaign';
import { Coords } from '../../shared';
import { ThreeSceneDebugger } from '../debug/three-scene-debugger';
import { ThreeRendererHost } from '../three-renderer-host';
import { ThreeSceneManager } from '../three-scene-manager';
import { setUnitRimLightingEnabled, isUnitRimLightingEnabled } from '../units/unit-rim-lighting';
import { OverviewBoard3D } from './overview-board-3d';
import { OverviewHoverTarget } from './overview-hover-outline';

export type OverviewSelectionKind = 'army' | 'settlement' | 'merchant' | 'other';

export interface OverviewView3DCallbacks {
  onSelectHex?: (coords: Coords, focusKind?: OverviewSelectionKind) => void;
  onSelectSettlement?: (regionId: string) => void;
  onSelectMerchant?: (merchantId: string) => void;
  onMoveArmy?: (armyId: string, targetCoords: Coords) => void;
  onHoverRegion?: (regionId: string | null) => void;
  onHoverInteractable?: (target: OverviewHoverTarget | null) => void;
  onMoveTargetModeChange?: (active: boolean) => void;
  onPointerMove?: (stageCoords: Coords) => void;
  getStageInfo?: () => { offset: Coords; scale: Coords };
  isMenuBlockingInput?: () => boolean;
  isPointerOverHud?: (stageCoords: Coords) => boolean;
}

export class OverviewView3D {
  public readonly sceneManager: ThreeSceneManager;
  public readonly board: OverviewBoard3D;
  public readonly settings: BattleSettings;
  public readonly ambientAudio: OverviewAmbientAudio;
  public readonly sceneDebugger?: ThreeSceneDebugger;
  public selectedArmyId: string | null = null;
  public selectedSettlementRegionId: string | null = null;
  public selectedHexCoords: Coords | null = null;
  public selectedEntityKind: OverviewSelectionKind | null = null;
  public isMoveTargetMode: boolean = false;
  public cameraPanSpeed: number = 16.0;
  public cameraRotateSpeed: number = 2.2;

  private isPointerDown = false;
  private isDragging = false;
  private pointerDownPos: Coords = { x: 0, y: 0 };
  private lastPointerPos: Coords = { x: 0, y: 0 };
  private pointerButton = 0;
  private pressedKeys: Set<string> = new Set();
  private lastHoveredHexKey: string | null = null;
  private lastHoveredInteractableKey: string | null = null;
  private activeTouchPointers: Map<number, Coords> = new Map();
  private lastPinchDistance: number | null = null;
  private isPinching = false;
  private previousContainerTouchAction: string | null = null;

  private boundPointerDown?: (e: PointerEvent) => void;
  private boundPointerMove?: (e: PointerEvent) => void;
  private boundPointerUp?: (e: PointerEvent) => void;
  private boundPointerCancel?: (e: PointerEvent) => void;
  private boundTouchMove?: (e: TouchEvent) => void;
  private boundWheel?: (e: WheelEvent) => void;
  private boundContextMenu?: (e: MouseEvent) => void;
  private boundKeyDown?: (e: KeyboardEvent) => void;
  private boundKeyUp?: (e: KeyboardEvent) => void;
  private boundBlur?: () => void;

  constructor(
    private readonly container: HTMLElement,
    private readonly campaign: OverviewCampaign,
    private readonly callbacks: OverviewView3DCallbacks = {},
    sharedRendererHost?: ThreeRendererHost,
    settings?: BattleSettings
  ) {
    this.settings = settings ?? new BattleSettings();
    this.sceneManager = new ThreeSceneManager(container, sharedRendererHost, {
      enableWeather: false,
      internalResolutionScaling: this.settings.internalResolutionScaling,
    });
    this.sceneManager.setOverviewDayStarrySkybox();
    this.board = new OverviewBoard3D(campaign);
    this.sceneManager.scene.add(this.board.group);
    this.sceneManager.setCameraTarget(new THREE.Vector3(0, 0, 0));
    void this.board.loadTerrainAssets('textures/terrain/');
    this.ambientAudio = new OverviewAmbientAudio(campaign, this.settings);
    void this.ambientAudio.init();

    this.sceneManager.setTiltShiftEnabled(this.settings.tiltShift ?? true);
    setUnitRimLightingEnabled(this.settings.unitRimLighting ?? true);
    this.board.setSimpleTreesEnabled(this.settings.simpleTrees ?? false);
    this.board.setGridVisible(this.settings.hex.showGrid ?? true);
    this.board.setCoordsVisible(this.settings.debug.showCoords ?? false);
    this.applyHardwareCursorVisibility(this.settings.hideHardwareCursor ?? false);

    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      this.sceneDebugger = new ThreeSceneDebugger(this.sceneManager, this as any, {
        autoOpen: this.settings.debug.showSceneInspector ?? false,
      });
    }

    this.attachInputListeners();
  }

  private getStageCoords(clientX: number, clientY: number): Coords {
    if (!this.callbacks.getStageInfo) return { x: clientX, y: clientY };
    const { offset, scale } = this.callbacks.getStageInfo();
    const sx = scale.x || 1;
    const sy = scale.y || 1;
    return {
      x: (clientX - offset.x) / sx,
      y: (clientY - offset.y) / sy,
    };
  }

  private getPinchDistance(): number | null {
    if (this.activeTouchPointers.size < 2) return null;
    const iter = this.activeTouchPointers.values();
    const p1 = iter.next().value as Coords;
    const p2 = iter.next().value as Coords;
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  private attachInputListeners(): void {
    if (typeof window === 'undefined' || !this.container?.addEventListener) return;

    if (this.container.style) {
      this.previousContainerTouchAction = this.container.style.touchAction ?? '';
      this.container.style.touchAction = 'none';
    }
    if (this.sceneManager.canvas?.style) {
      this.sceneManager.canvas.style.touchAction = 'none';
    }

    this.boundContextMenu = (e: MouseEvent) => e.preventDefault();
    this.boundTouchMove = (e: TouchEvent) => {
      if (e.touches && e.touches.length >= 2) {
        e.preventDefault();
      }
    };
    this.boundPointerDown = (e: PointerEvent) => {
      if (this.callbacks.isMenuBlockingInput?.()) return;
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (this.callbacks.isPointerOverHud?.(stageCoords)) return;

      if (e.pointerType === 'touch') {
        this.activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.activeTouchPointers.size >= 2) {
          this.isPinching = true;
          this.isDragging = true;
          this.isPointerDown = true;
          this.lastPinchDistance = this.getPinchDistance();
          return;
        }
      }

      this.isPointerDown = true;
      this.isDragging = false;
      this.pointerButton = e.button;
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      this.lastPointerPos = { x: e.clientX, y: e.clientY };
    };
    this.boundPointerMove = (e: PointerEvent) => {
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      this.callbacks.onPointerMove?.(stageCoords);

      if (this.callbacks.isMenuBlockingInput?.()) {
        this.isPointerDown = false;
        this.isDragging = false;
        this.isPinching = false;
        this.lastPinchDistance = null;
        this.activeTouchPointers.clear();
        return;
      }

      if (e.pointerType === 'touch' && this.activeTouchPointers.has(e.pointerId)) {
        this.activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.activeTouchPointers.size >= 2) {
          const dist = this.getPinchDistance();
          if (dist !== null && this.lastPinchDistance !== null) {
            const deltaPx = dist - this.lastPinchDistance;
            if (Math.abs(deltaPx) > 0.01) {
              // Spread fingers apart (deltaPx > 0) -> zoom in (reduce camera distance);
              // Pinch fingers together (deltaPx < 0) -> zoom out (increase camera distance).
              this.sceneManager.zoomCamera(-deltaPx * 0.045);
            }
          }
          this.lastPinchDistance = dist;
          this.isPinching = true;
          this.isDragging = true;
          return;
        }
      }

      if (!this.isPointerDown) {
        if (this.callbacks.isPointerOverHud?.(stageCoords)) {
          this.hoverAtHex(null);
          return;
        }
        if (typeof this.sceneManager.canvas?.getBoundingClientRect === 'function') {
          const directMerchantId = this.raycastInteractableMerchant(e.clientX, e.clientY);
          if (directMerchantId) {
            this.hoverMerchantById(directMerchantId);
            return;
          }
          const hits = this.sceneManager.raycastFromScreen(
            e.clientX,
            e.clientY,
            this.board.tileMeshes
          );
          const hit = hits[0];
          const hitCoords =
            (hit?.object?.userData?.coords as Coords | undefined) ??
            (hit ? this.board.worldToHex(hit.point) : null);
          this.hoverAtHex(hitCoords ?? null);
        }
        return;
      }
      const dx = e.clientX - this.lastPointerPos.x;
      const dy = e.clientY - this.lastPointerPos.y;
      if (
        Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) > 6
      ) {
        this.isDragging = true;
      }
      if (this.isDragging) {
        if (this.pointerButton === 2 || e.ctrlKey) {
          this.sceneManager.rotateCamera(-dx * 0.006, -dy * 0.006);
        } else {
          this.sceneManager.panCamera(-dx * 0.02, -dy * 0.02);
        }
      }
      this.lastPointerPos = { x: e.clientX, y: e.clientY };
    };
    const handlePointerEnd = (e: PointerEvent, isCancel: boolean) => {
      if (e.pointerType === 'touch') {
        this.activeTouchPointers.delete(e.pointerId);
        if (this.isPinching) {
          this.lastPinchDistance = this.getPinchDistance();
          if (this.activeTouchPointers.size === 1) {
            const remaining = this.activeTouchPointers.values().next().value as Coords;
            this.lastPointerPos = { x: remaining.x, y: remaining.y };
            this.pointerDownPos = { x: remaining.x, y: remaining.y };
          } else if (this.activeTouchPointers.size === 0) {
            this.isPinching = false;
            this.isPointerDown = false;
            this.isDragging = false;
          }
          return;
        }
      }

      if (isCancel || this.callbacks.isMenuBlockingInput?.()) {
        this.isPointerDown = false;
        this.isDragging = false;
        return;
      }
      const wasPointerDownOnMap = this.isPointerDown;
      const wasDragging = this.isDragging;
      this.isPointerDown = false;
      this.isDragging = false;
      const stageCoords = this.getStageCoords(e.clientX, e.clientY);
      if (!wasPointerDownOnMap || this.callbacks.isPointerOverHud?.(stageCoords)) {
        return;
      }
      if (!wasDragging && (e.button === 0 || e.button === 2)) {
        this.handleHexClick(e.clientX, e.clientY, e.button);
      }
    };
    this.boundPointerUp = (e: PointerEvent) => handlePointerEnd(e, false);
    this.boundPointerCancel = (e: PointerEvent) => handlePointerEnd(e, true);
    this.boundWheel = (e: WheelEvent) => {
      if (this.callbacks.isMenuBlockingInput?.()) return;
      this.sceneManager.zoomCamera(e.deltaY * 0.01);
    };

    this.boundKeyDown = (e: KeyboardEvent) => {
      if (this.callbacks.isMenuBlockingInput?.()) return;
      if (e.key === 'Escape' && this.isMoveTargetMode) {
        e.preventDefault();
        this.setMoveTargetMode(false);
        return;
      }
      const key = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'q', 'e'].includes(key)) {
        this.pressedKeys.add(key);
      }
    };
    this.boundKeyUp = (e: KeyboardEvent) => {
      this.pressedKeys.delete(e.key.toLowerCase());
    };
    this.boundBlur = () => {
      this.pressedKeys.clear();
      this.activeTouchPointers.clear();
      this.isPinching = false;
      this.lastPinchDistance = null;
      this.isPointerDown = false;
      this.isDragging = false;
    };

    this.container.addEventListener('contextmenu', this.boundContextMenu);
    this.container.addEventListener('touchmove', this.boundTouchMove, { passive: false });
    window.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerCancel);
    window.addEventListener('wheel', this.boundWheel, { passive: true });
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundBlur);
  }

  private raycastInteractableMerchant(clientX: number, clientY: number): string | null {
    if (this.board.merchantsGroup.children.length === 0) return null;
    const hits = this.sceneManager.raycastFromScreen(
      clientX,
      clientY,
      this.board.merchantsGroup.children,
      true
    );
    for (const hit of hits) {
      let curr: THREE.Object3D | null = hit.object;
      while (curr) {
        if (curr.userData?.merchantId) {
          const merchant = this.campaign.getMerchantById(curr.userData.merchantId);
          if (
            merchant &&
            this.campaign.isHexVisible(merchant.coords) &&
            this.campaign.isMerchantInPlayerRegion(merchant, 'player')
          ) {
            return merchant.id;
          }
          break;
        }
        curr = curr.parent;
      }
    }
    return null;
  }

  public hoverMerchantById(merchantId: string): void {
    const merchant = this.campaign.getMerchantById(merchantId);
    if (
      !merchant ||
      !this.campaign.isHexVisible(merchant.coords) ||
      !this.campaign.isMerchantInPlayerRegion(merchant, 'player')
    ) {
      return;
    }
    const hex = this.campaign.getHex(merchant.coords);
    this.board.setHoveredRegion(hex?.regionId ?? null);
    this.callbacks.onHoverRegion?.(hex?.regionId ?? null);

    const interactable: OverviewHoverTarget = {
      kind: 'merchant',
      merchantId: merchant.id,
      ownerPlayerId: 'player',
    };
    const key = `merchant:${merchant.id}`;
    if (key !== this.lastHoveredInteractableKey) {
      this.lastHoveredInteractableKey = key;
      this.board.setHoveredInteractable(interactable);
      this.callbacks.onHoverInteractable?.(interactable);
    }
  }

  public handleHexClick(clientX: number, clientY: number, button: number = 0): void {
    if (this.callbacks.isMenuBlockingInput?.()) return;
    if (button === 0 && !this.isMoveTargetMode) {
      const directMerchantId = this.raycastInteractableMerchant(clientX, clientY);
      if (directMerchantId) {
        const merchant = this.campaign.getMerchantById(directMerchantId);
        if (merchant) {
          this.selectedArmyId = null;
          this.selectedSettlementRegionId = null;
          this.selectedHexCoords = { ...merchant.coords };
          this.selectedEntityKind = 'merchant';
          this.board.setReachableHexes([]);
          this.board.setMovePath([]);
          this.callbacks.onSelectMerchant?.(merchant.id);
          return;
        }
      }
    }
    const hits = this.sceneManager.raycastFromScreen(
      clientX,
      clientY,
      this.board.tileMeshes,
      false
    );
    if (hits.length === 0) return;
    const hit = hits[0];
    const coords =
      (hit.object.userData?.coords as Coords | undefined) ??
      this.board.worldToHex(hit.point);
    if (!coords) return;

    this.selectOrMoveAtHex(coords, button);
  }

  private resolveHoverInteractableAtHex(coords: Coords | null, isVisibleHex: boolean): OverviewHoverTarget | null {
    if (!coords || !isVisibleHex) return null;
    const hex = this.campaign.getHex(coords);
    if (!hex) return null;

    const army = this.campaign.getArmyAt(coords);
    const visibleArmy =
      army && army.squads.length > 0 && (army.ownerPlayerId === 'player' || isVisibleHex)
        ? army
        : null;
    const region = this.campaign.getRegionById(hex.regionId);
    const hasSettlement = Boolean(hex.isSettlement && region?.settlementTier);

    // If both an army and settlement share this hex, highlight whichever one the next click will select
    if (visibleArmy && hasSettlement && region) {
      const sameAsSelected =
        this.selectedHexCoords !== null &&
        this.selectedHexCoords.x === coords.x &&
        this.selectedHexCoords.y === coords.y;
      if (sameAsSelected && this.selectedEntityKind === 'army') {
        return {
          kind: 'settlement',
          regionId: region.id,
          ownerPlayerId: region.ownerPlayerId,
        };
      }
      return {
        kind: 'army',
        armyId: visibleArmy.id,
        ownerPlayerId: visibleArmy.ownerPlayerId,
      };
    }

    if (visibleArmy) {
      return {
        kind: 'army',
        armyId: visibleArmy.id,
        ownerPlayerId: visibleArmy.ownerPlayerId,
      };
    }

    if (hasSettlement && region) {
      return {
        kind: 'settlement',
        regionId: region.id,
        ownerPlayerId: region.ownerPlayerId,
      };
    }

    const merchant = this.campaign.getMerchantAt(coords);
    if (merchant && region && region.ownerPlayerId === 'player') {
      return {
        kind: 'merchant',
        merchantId: merchant.id,
        ownerPlayerId: 'player',
      };
    }

    return null;
  }

  public setMoveTargetMode(active: boolean): void {
    const next = Boolean(active && this.selectedArmyId);
    if (this.isMoveTargetMode === next) return;
    this.isMoveTargetMode = next;
    if (next && this.selectedArmyId) {
      const reachable = this.campaign.getReachableHexes(this.selectedArmyId);
      this.board.setReachableHexes(reachable.keys());
    }
    this.callbacks.onMoveTargetModeChange?.(next);
  }

  public toggleMoveTargetMode(armyId?: string): boolean {
    if (armyId && armyId !== this.selectedArmyId) {
      const army = this.campaign.getArmyById(armyId);
      if (army && army.ownerPlayerId === 'player') {
        this.selectedArmyId = army.id;
        this.selectedSettlementRegionId = null;
        this.selectedHexCoords = { ...army.coords };
        this.selectedEntityKind = 'army';
        const reachable = this.campaign.getReachableHexes(army.id);
        this.board.setReachableHexes(reachable.keys());
      }
    }
    this.setMoveTargetMode(!this.isMoveTargetMode);
    return this.isMoveTargetMode;
  }

  public hoverAtHex(coords: Coords | null): void {
    const hoveredHex = coords ? this.campaign.getHex(coords) : null;
    const isVisibleHex = Boolean(
      coords && this.campaign.getVisibleHexKeys().has(`${coords.x},${coords.y}`)
    );
    const hoveredRegionId = isVisibleHex ? (hoveredHex?.regionId ?? null) : null;
    this.board.setHoveredRegion(hoveredRegionId);
    this.callbacks.onHoverRegion?.(hoveredRegionId);

    const interactable = this.resolveHoverInteractableAtHex(coords, isVisibleHex);
    const interactableKey = interactable
      ? interactable.kind === 'army'
        ? `army:${interactable.armyId}`
        : interactable.kind === 'settlement'
          ? `settlement:${interactable.regionId}`
          : `merchant:${interactable.merchantId}`
      : null;
    if (interactableKey !== this.lastHoveredInteractableKey) {
      this.lastHoveredInteractableKey = interactableKey;
      this.board.setHoveredInteractable(interactable);
      this.callbacks.onHoverInteractable?.(interactable);
    }

    const key = coords ? `${coords.x},${coords.y}` : null;
    if (key === this.lastHoveredHexKey) return;
    this.lastHoveredHexKey = key;

    if (!this.selectedArmyId || !coords) {
      this.board.setMovePath([]);
      return;
    }

    const path = this.campaign.getPathToHex(this.selectedArmyId, coords);
    this.board.setMovePath(path);
  }

  public selectAtHex(coords: Coords): void {
    this.lastHoveredHexKey = null;
    this.board.setMovePath([]);

    const hex = this.campaign.getHex(coords);
    const army = this.campaign.getArmyAt(coords);
    const region = hex ? this.campaign.getRegionById(hex.regionId) : undefined;
    const hasSettlement = Boolean(hex?.isSettlement && region);

    // Clicking a hex while in Move target mode executes the move if reachable
    if (this.isMoveTargetMode && this.selectedArmyId) {
      const reachable = this.campaign.getReachableHexes(this.selectedArmyId);
      const key = `${coords.x},${coords.y}`;
      if (reachable.has(key)) {
        this.moveSelectedArmyToHex(coords);
        return;
      }
      this.setMoveTargetMode(false);
    }

    const sameHexAsCurrent =
      this.selectedHexCoords !== null &&
      this.selectedHexCoords.x === coords.x &&
      this.selectedHexCoords.y === coords.y;

    // Shared Army + Settlement hex: cycle 1st click -> army, 2nd click -> settlement, 3rd click -> army
    if (army && hasSettlement && region) {
      if (sameHexAsCurrent && this.selectedEntityKind === 'army') {
        this.selectedArmyId = null;
        this.selectedSettlementRegionId = region.id;
        this.selectedHexCoords = { ...coords };
        this.selectedEntityKind = 'settlement';
        this.setMoveTargetMode(false);
        this.board.setReachableHexes([]);
        this.callbacks.onSelectHex?.(coords, 'settlement');
        return;
      }

      this.selectedSettlementRegionId = null;
      this.selectedHexCoords = { ...coords };
      this.selectedEntityKind = 'army';
      if (army.ownerPlayerId === 'player') {
        this.selectedArmyId = army.id;
        const reachable = this.campaign.getReachableHexes(army.id);
        this.board.setReachableHexes(reachable.keys());
      } else {
        this.selectedArmyId = null;
        this.board.setReachableHexes([]);
      }
      this.callbacks.onSelectHex?.(coords, 'army');
      return;
    }

    // Army-only hex
    if (army) {
      this.selectedSettlementRegionId = null;
      this.selectedHexCoords = { ...coords };
      this.selectedEntityKind = 'army';
      if (army.ownerPlayerId === 'player') {
        this.selectedArmyId = army.id;
        const reachable = this.campaign.getReachableHexes(army.id);
        this.board.setReachableHexes(reachable.keys());
      } else {
        this.selectedArmyId = null;
        this.board.setReachableHexes([]);
      }
      this.callbacks.onSelectHex?.(coords, 'army');
      return;
    }

    // Settlement-only hex
    if (hasSettlement && region) {
      this.selectedArmyId = null;
      this.selectedSettlementRegionId = region.id;
      this.selectedHexCoords = { ...coords };
      this.selectedEntityKind = 'settlement';
      this.setMoveTargetMode(false);
      this.board.setReachableHexes([]);
      this.callbacks.onSelectHex?.(coords, 'settlement');
      return;
    }

    // Merchant in player-owned region
    const merchant = this.campaign.getMerchantAt(coords);
    if (merchant && region && region.ownerPlayerId === 'player') {
      this.selectedArmyId = null;
      this.selectedSettlementRegionId = null;
      this.selectedHexCoords = { ...coords };
      this.selectedEntityKind = 'merchant';
      this.setMoveTargetMode(false);
      this.board.setReachableHexes([]);
      this.callbacks.onSelectMerchant?.(merchant.id);
      return;
    }

    // Other hex (resource building, agricultural plot, or empty)
    this.selectedArmyId = null;
    this.selectedSettlementRegionId = null;
    this.selectedHexCoords = { ...coords };
    this.selectedEntityKind = 'other';
    this.setMoveTargetMode(false);
    this.board.setReachableHexes([]);
    this.callbacks.onSelectHex?.(coords, 'other');
  }

  public moveSelectedArmyToHex(coords: Coords): void {
    if (!this.selectedArmyId) return;
    const reachable = this.campaign.getReachableHexes(this.selectedArmyId);
    const key = `${coords.x},${coords.y}`;
    if (reachable.has(key)) {
      const movingId = this.selectedArmyId;
      this.selectedArmyId = null;
      this.selectedSettlementRegionId = null;
      this.selectedEntityKind = null;
      this.setMoveTargetMode(false);
      this.lastHoveredHexKey = null;
      this.board.setMovePath([]);
      this.board.setReachableHexes([]);
      this.callbacks.onMoveArmy?.(movingId, coords);
    } else if (this.isMoveTargetMode) {
      this.setMoveTargetMode(false);
    }
  }

  public selectOrMoveAtHex(coords: Coords, button: number = 0): void {
    if (button === 2) {
      this.moveSelectedArmyToHex(coords);
    } else {
      this.selectAtHex(coords);
    }
  }

  public setRimLightingEnabled(enabled: boolean): void {
    this.settings.unitRimLighting = enabled;
    this.settings.save();
    setUnitRimLightingEnabled(enabled);
  }

  public isRimLightingEnabled(): boolean {
    return isUnitRimLightingEnabled();
  }

  public setTiltShiftEnabled(enabled: boolean): void {
    this.settings.tiltShift = enabled;
    this.settings.save();
    this.sceneManager.setTiltShiftEnabled(enabled);
  }

  public setInternalResolutionScaling(scaling: number): void {
    this.settings.setInternalResolutionScaling(scaling);
    this.settings.save();
    this.sceneManager.setInternalResolutionScaling(this.settings.internalResolutionScaling);
  }

  public isTiltShiftEnabled(): boolean {
    return this.sceneManager.isTiltShiftEnabled();
  }

  public setSimpleTreesEnabled(enabled: boolean): void {
    this.settings.simpleTrees = enabled;
    this.settings.save();
    this.board.setSimpleTreesEnabled(enabled);
  }

  public isSimpleTreesEnabled(): boolean {
    return this.board.isSimpleTreesEnabled();
  }

  public setGridVisible(visible: boolean): void {
    this.board.setGridVisible(visible);
    this.settings.hex.showGrid = visible;
    this.settings.save();
  }

  public setCoordsVisible(visible: boolean): void {
    this.board.setCoordsVisible(visible);
    this.settings.debug.showCoords = visible;
    this.settings.save();
  }

  public setOverviewAnimationSpeed(speed: number): void {
    this.settings.setOverviewAnimationSpeed(speed);
    this.settings.save();
  }

  public getOverviewAnimationSpeedMultiplier(): number {
    return this.settings.getOverviewAnimationSpeedMultiplier();
  }

  public toggleSceneInspector(): boolean {
    this.sceneDebugger?.toggle();
    const visible = this.sceneDebugger?.isVisible() ?? false;
    this.settings.debug.showSceneInspector = visible;
    this.settings.save();
    return visible;
  }

  public applyHardwareCursorVisibility(hidden: boolean): void {
    const gameContainer =
      (typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('game')
        : null) || this.container;
    if (gameContainer && gameContainer.style) {
      if (hidden) {
        gameContainer.classList?.add('hide-hardware-cursor');
        gameContainer.style.cursor = 'none';
      } else {
        gameContainer.classList?.remove('hide-hardware-cursor');
        gameContainer.style.cursor = 'auto';
      }
    }
  }

  public syncAll(): void {
    this.board.rebuildLandmarks();
    this.board.rebuildSettlementLabels();
    this.board.syncArmies();
    this.board.syncMerchants();
    if (this.selectedArmyId) {
      const reachable = this.campaign.getReachableHexes(this.selectedArmyId);
      this.board.setReachableHexes(reachable.keys());
    }
  }

  public animateMerchantsTurn(
    moves: MerchantTurnMove[],
    onComplete?: () => void
  ): boolean {
    const speedMult = this.settings.getOverviewAnimationSpeedMultiplier?.() ?? 1;
    const baseMsPerHex = 380;
    return this.board.animateMerchantsSimultaneously(moves, {
      msPerHex: Math.max(80, baseMsPerHex / Math.max(0.25, speedMult)),
      onComplete,
    });
  }

  public animateArmyAlongPath(
    armyId: string,
    path: Coords[],
    options?: {
      msPerHex?: number;
      onStep?: (coords: Coords, stepIndex: number) => void;
      onComplete?: () => void;
    }
  ): boolean {
    const speedMult = this.settings.getOverviewAnimationSpeedMultiplier?.() ?? 1;
    const baseMsPerHex = options?.msPerHex ?? 360;
    this.board.setMovePath([]);
    this.board.setReachableHexes([]);
    return this.board.animateArmyAlongPath(armyId, path, {
      msPerHex: Math.max(80, baseMsPerHex / Math.max(0.25, speedMult)),
      onStep: options?.onStep,
      onComplete: options?.onComplete,
    });
  }

  public setKeyPressed(key: string, pressed: boolean): void {
    if (pressed) {
      this.pressedKeys.add(key.toLowerCase());
    } else {
      this.pressedKeys.delete(key.toLowerCase());
    }
  }

  public isKeyPressed(key: string): boolean {
    return this.pressedKeys.has(key.toLowerCase());
  }

  public updateCameraKeyboardInput(deltaMS: number): void {
    if (this.callbacks.isMenuBlockingInput?.()) {
      this.pressedKeys.clear();
      return;
    }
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

  public update(deltaMS: number): void {
    this.updateCameraKeyboardInput(deltaMS);
    this.board.update(deltaMS, this.sceneManager.camera.position);
    const camCfg = this.sceneManager.getCameraConfig();
    const centerHex = this.board.worldToHex(this.sceneManager.getCameraTarget());
    this.ambientAudio.update(
      deltaMS,
      centerHex,
      this.sceneManager.getCameraDistance(),
      camCfg.minDistance,
      camCfg.maxDistance
    );
    this.sceneManager.render();
  }

  public resize(width: number, height: number): void {
    this.sceneManager.resize(width, height);
  }

  public destroy(): void {
    this.ambientAudio.destroy();
    this.sceneDebugger?.dispose();
    if (this.boundContextMenu) {
      this.container?.removeEventListener('contextmenu', this.boundContextMenu);
    }
    if (this.boundTouchMove) {
      this.container?.removeEventListener('touchmove', this.boundTouchMove);
    }
    if (this.container?.style && this.previousContainerTouchAction !== null) {
      this.container.style.touchAction = this.previousContainerTouchAction;
    }
    if (typeof window !== 'undefined') {
      if (this.boundPointerDown) window.removeEventListener('pointerdown', this.boundPointerDown);
      if (this.boundPointerMove) window.removeEventListener('pointermove', this.boundPointerMove);
      if (this.boundPointerUp) window.removeEventListener('pointerup', this.boundPointerUp);
      if (this.boundPointerCancel) window.removeEventListener('pointercancel', this.boundPointerCancel);
      if (this.boundWheel) window.removeEventListener('wheel', this.boundWheel);
      if (this.boundKeyDown) window.removeEventListener('keydown', this.boundKeyDown);
      if (this.boundKeyUp) window.removeEventListener('keyup', this.boundKeyUp);
      if (this.boundBlur) window.removeEventListener('blur', this.boundBlur);
    }
    this.activeTouchPointers.clear();
    this.pressedKeys.clear();
    this.board.dispose();
    this.sceneManager.dispose();
  }
}
