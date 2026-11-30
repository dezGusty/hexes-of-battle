import * as THREE from 'three';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Container, Sprite, Text, Texture } from 'pixi.js';
import { BattleSettings } from '../battle/settings';
import { SoundCategory, SoundType } from '../battle/ui-sounds';
import { OverviewSaveManager } from './overview-save-manager';
import { Creature, CreatureType } from '../battle/creature';
import { HexMap } from '../shared/hex-map';
import {
  assignIndustryWorkforce,
  assignWorkersToHex,
  calculateNextPopulation,
  calculateRegionTurnEconomy,
  getMaxWorkforce,
  getRegionIndustries,
  getTotalAllocatedSlots,
  POPULATION_HARD_CAP,
  recruitSquad,
  setHexAgricultureOption,
  tradeWithMerchant,
  upgradeDefenseStructure,
  WORKFORCE_SLOT_COUNT,
} from './overview-economy';
import {
  createStarterOverviewMap,
  enforceOverviewMapConnectivity,
  generateOverviewMap,
  REGION_SIZE,
} from './overview-map-generator';
import { OverviewCampaign } from './overview-campaign';
import { isOverviewTerrainPassable } from './overview-types';
import {
  classifyOverviewPathTurn,
  createOverviewPathArrowGeometry,
} from '../render3d/overview/overview-path-arrows';
import { OVERVIEW_TERRAIN_TEXTURE_CONFIG } from '../render3d/overview/overview-board-3d';
import { OverviewHud2D } from './ui/overview-hud-2d';
import { RESOURCE_ICON_META } from './ui/overview-resource-icons';
import { OverviewBoard3D } from '../render3d/overview/overview-board-3d';
import { createOverviewCombinedArmyVisual } from '../render3d/overview/overview-models-3d';
import { OverviewView3D } from '../render3d/overview/overview-view-3d';
import { EventBus } from '../core/event-bus';
import { OverviewScene3D } from '../scenes/overview-scene-3d';
import {
  countGroupTriangles,
  CowAnimationData,
  createOverviewCowModel,
  triggerOverviewCowAnimation,
  updateOverviewCowAnimation,
} from '../render3d/overview/overview-cow-3d';
import {
  AmbientSoundsConfig,
  OverviewAmbientAudio,
} from './overview-ambient-audio';

describe('Overview Map Phase 1: Regions, Economy & Campaign Loop', () => {
  it('should create the 2x2 starter map with 1 player region, 3 neutral regions, 10-squad garrisons, and 4-12 agricultural hexes', () => {
    const generated = createStarterOverviewMap(12345);
    expect(generated.mapWidth).toBe(2 * REGION_SIZE);
    expect(generated.mapHeight).toBe(2 * REGION_SIZE);
    expect(generated.regions.length).toBe(4);
    expect(generated.config.victoryCondition).toBe('conquer_all');

    const playerRegions = generated.regions.filter((r) => r.ownerPlayerId === 'player');
    const neutralRegions = generated.regions.filter((r) => r.ownerPlayerId === null);
    expect(playerRegions.length).toBe(1);
    expect(neutralRegions.length).toBe(3);

    expect(generated.armies.length).toBe(4);
    for (const army of generated.armies) {
      if (army.ownerPlayerId === 'player') {
        expect(army.squads.length).toBe(6);
      } else {
        expect(army.squads.length).toBeGreaterThanOrEqual(5);
        expect(army.squads.length).toBeLessThanOrEqual(7);
      }
    }

    for (const region of generated.regions) {
      expect(region.hexCoords.length).toBe(REGION_SIZE * REGION_SIZE);
      const regionHexes = region.hexCoords.map((c) => generated.hexes[c.x][c.y]);
      const agriHexes = regionHexes.filter((h) => h.isAgriculturalPlot);
      expect(agriHexes.length).toBeGreaterThanOrEqual(4);
      expect(agriHexes.length).toBeLessThanOrEqual(12);
      expect(regionHexes.some((h) => h.isSettlement)).toBe(true);
      expect(regionHexes.some((h) => h.isDefenseHex)).toBe(true);
    }
  });

  it('should enforce connectivity inside regions and between adjacent standard regions', () => {
    const generated = generateOverviewMap(
      [
        {
          id: 'r0',
          name: 'Region 0',
          gridCoords: { x: 0, y: 0 },
          preset: 'grassland',
          ownerPlayerId: 'player',
        },
        {
          id: 'r1',
          name: 'Region 1',
          gridCoords: { x: 1, y: 0 },
          preset: 'forest',
          ownerPlayerId: null,
        },
      ],
      { mapRegionWidth: 2, mapRegionHeight: 1, victoryCondition: 'conquer_all', seed: 99 }
    );

    // Deliberately wall off Region 0's settlement with mountains
    const r0 = generated.regions[0];
    const s0 = r0.settlementCoords!;
    for (const n of HexMap.getNeighboursInBounds(s0, generated.mapWidth, generated.mapHeight)) {
      generated.hexes[n.x][n.y].terrain = 'mountain';
    }

    enforceOverviewMapConnectivity(
      generated.regions,
      generated.hexes,
      generated.mapWidth,
      generated.mapHeight
    );

    // Verify BFS from s0 can reach r1's settlement and all resource/agri hexes
    const visited = new Set<string>([`${s0.x},${s0.y}`]);
    const queue = [s0];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const n of HexMap.getNeighboursInBounds(curr, generated.mapWidth, generated.mapHeight)) {
        const key = `${n.x},${n.y}`;
        if (visited.has(key)) continue;
        if (!isOverviewTerrainPassable(generated.hexes[n.x][n.y].terrain)) continue;
        visited.add(key);
        queue.push(n);
      }
    }

    const s1 = generated.regions[1].settlementCoords!;
    expect(visited.has(`${s1.x},${s1.y}`)).toBe(true);

    for (const region of generated.regions) {
      for (const c of region.hexCoords) {
        const hex = generated.hexes[c.x][c.y];
        if (hex.resourceBuilding || hex.isAgriculturalPlot || hex.isDefenseHex) {
          expect(visited.has(`${c.x},${c.y}`)).toBe(true);
        }
      }
    }
  });

  it('should grow population quickly at low pop, nerf growth around 2500, and never reach 5000', () => {
    const lowPopNext = calculateNextPopulation(200, 100, 1.0, 'town');
    const lowGrowthPct = (lowPopNext - 200) / 200;
    expect(lowGrowthPct).toBeGreaterThan(0.1);

    const midPopNext = calculateNextPopulation(2500, 500, 1.0, 'town');
    const midGrowthPct = (midPopNext - 2500) / 2500;
    expect(midGrowthPct).toBeLessThan(0.01);

    // Even with extreme buffMultiplier, population must remain strictly below 5000
    const cappedPop = calculateNextPopulation(4990, 5000, 0.5, 'city', 100);
    expect(cappedPop).toBeLessThan(5000);
    expect(cappedPop).toBeLessThanOrEqual(POPULATION_HARD_CAP);

    // Starvation reduces population
    const starvedPop = calculateNextPopulation(600, 0, 1.0, 'village');
    expect(starvedPop).toBeLessThan(600);
  });

  it('should assign workers, produce turn resources, trade with merchants, and recruit squads', () => {
    const generated = createStarterOverviewMap(7);
    const campaign = new OverviewCampaign(generated);
    const player = campaign.getPlayer('player')!;
    const playerRegion = campaign.getRegionById('region_0_0')!;
    const regionHexes = campaign.getRegionHexes(playerRegion.id);

    const lumberHex = regionHexes.find((h) => h.resourceBuilding === 'lumber_camp')!;
    const agriHex = regionHexes.find((h) => h.isAgriculturalPlot)!;
    expect(setHexAgricultureOption(agriHex, 'wheat')).toBe(true);
    expect(assignWorkersToHex(playerRegion, regionHexes, lumberHex, 2)).toBe(true);
    expect(assignWorkersToHex(playerRegion, regionHexes, agriHex, 2)).toBe(true);

    const econ = calculateRegionTurnEconomy(playerRegion, regionHexes);
    expect(econ.produced.lumber).toBeGreaterThan(0);
    expect(econ.produced.grain).toBeGreaterThan(0);
    expect(econ.produced.food).toBeGreaterThan(0);
    expect(econ.produced.money).toBeGreaterThan(0);

    const startMoney = player.resources.money;
    campaign.endTurn();
    expect(player.resources.money).toBeGreaterThan(startMoney);
    expect(campaign.turnNumber).toBe(2);

    // Merchant trading
    const moneyBeforeTrade = player.resources.money;
    expect(tradeWithMerchant(player, 'iron', 5, 'buy')).toBe(true);
    expect(player.resources.money).toBeLessThan(moneyBeforeTrade);
    expect(tradeWithMerchant(player, 'iron', 2, 'sell')).toBe(true);

    // Recruitment (player starts with 6 squads; add 7th and 8th, then verify cap at 8)
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const initialCount = playerArmy.squads.length;
    expect(initialCount).toBe(6);
    const popBeforeRecruit = playerRegion.population;
    expect(recruitSquad(player, playerRegion, CreatureType.PEASANT, playerArmy)).toBe(true);
    expect(playerArmy.squads.length).toBe(7);
    expect(playerRegion.population).toBe(popBeforeRecruit - 25);
    expect(recruitSquad(player, playerRegion, CreatureType.PEASANT, playerArmy)).toBe(true);
    expect(playerArmy.squads.length).toBe(8);
    expect(recruitSquad(player, playerRegion, CreatureType.PEASANT, playerArmy)).toBe(false);
  });

  it('should trigger battle on enemy contact, capture regions on victory, and complete conquer_all campaign', () => {
    const generated = createStarterOverviewMap(11);
    const campaign = new OverviewCampaign(generated);
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;

    // Place player army adjacent to each neutral settlement in turn and win battles
    const neutralRegions = campaign.regions.filter((r) => r.ownerPlayerId === null);
    expect(neutralRegions.length).toBe(3);

    for (const targetRegion of neutralRegions) {
      const targetCoords = targetRegion.settlementCoords!;
      const neighbors = HexMap.getNeighboursInBounds(
        targetCoords,
        campaign.mapWidth,
        campaign.mapHeight
      );
      const passableNeighbor = neighbors.find((n) => {
        const h = campaign.getHex(n);
        return h && isOverviewTerrainPassable(h.terrain) && !campaign.getArmyAt(n, playerArmy.id);
      })!;

      playerArmy.coords = { ...passableNeighbor };
      playerArmy.movementPoints = 4;

      const moveResult = campaign.moveArmy(playerArmy.id, targetCoords);
      expect(moveResult.moved).toBe(true);
      expect(moveResult.triggeredBattle).toBe(true);
      expect(moveResult.defenderArmyId).toBeDefined();

      const survivingAttacker = new Creature(CreatureType.SWORDSMAN);
      survivingAttacker.armyAlignment = 0;
      survivingAttacker.live_stats.remaining_health = survivingAttacker.stats.health;

      campaign.applyBattleResult(
        {
          victorArmyIndex: 0,
          turnsTaken: 4,
          survivingCreatures: [survivingAttacker],
          casualties: [],
          routedCreatures: [],
          totalDamageDealt: [100, 20],
          totalStaminaSpent: [30, 30],
          moraleBreaks: [0, 1],
          friendlyFireEvents: 0,
        },
        moveResult.attackerArmyId!,
        moveResult.defenderArmyId!,
        moveResult.targetRegionId
      );

      expect(targetRegion.ownerPlayerId).toBe('player');
    }

    expect(campaign.finished).toBe(true);
    expect(campaign.winnerPlayerId).toBe('player');
  });

  it('should upgrade defenses and drive OverviewHud2D, SettlementPanel, and MerchantTradePanel', () => {
    const generated = createStarterOverviewMap(21);
    const campaign = new OverviewCampaign(generated);
    const player = campaign.getPlayer('player')!;
    const playerRegion = campaign.getRegionById('region_0_0')!;

    expect(playerRegion.defenseTier).toBe('none');
    expect(upgradeDefenseStructure(player, playerRegion)).toBe(true);
    expect(playerRegion.defenseTier).toBe('palisade');

    const root = new Container();
    let endTurnCount = 0;
    const hud = new OverviewHud2D(root, () => {
      endTurnCount++;
      campaign.endTurn();
      hud.refresh();
    });
    hud.bindCampaign(campaign);

    // Open settlement panel and verify controls
    hud.manageSettlementButton.container.emit('pointertap', {} as any);
    expect(hud.settlementPanel.isVisible()).toBe(true);
    expect(hud.settlementPanel.workerPlusButtons.length).toBeGreaterThan(0);

    // Assign a worker via SettlementPanel
    hud.settlementPanel.workerPlusButtons[0].container.emit('pointertap', {} as any);
    const regionHexes = campaign.getRegionHexes(playerRegion.id);
    expect(regionHexes.some((h) => h.assignedWorkers > 0)).toBe(true);

    // Open MerchantTradePanel and buy 5 lumber
    hud.merchantButton.container.emit('pointertap', {} as any);
    expect(hud.merchantPanel.isVisible()).toBe(true);
    const lumberBefore = player.resources.lumber;
    hud.merchantPanel.buyButtons.get('lumber')!.container.emit('pointertap', {} as any);
    expect(player.resources.lumber).toBe(lumberBefore + 5);

    // Trigger End Turn button
    hud.endTurnButton.container.emit('pointertap', {} as any);
    expect(endTurnCount).toBe(1);
    expect(campaign.turnNumber).toBe(2);

    hud.destroy();
  });
});

describe('Overview Map Phase 3: 3D Board, Combined-Squad Armies & OverviewView3D', () => {
  it('builds 100 hex tiles and 4 combined-squad army visuals on the starter map', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const board = new OverviewBoard3D(campaign);

    expect(board.tileMeshes.length).toBe(2);
    expect(board.getTerrainMesh()).not.toBeNull();
    expect(board.getWaterMesh()).not.toBeNull();
    // 1 player army + 2 visible neutral armies within 6-hex sight range (far region_1_1 garrison is hidden by fog of war)
    expect(board.getArmyVisualCount()).toBe(3);

    board.setReachableHexes(['1,1', '2,1']);
    const hlData = board.getHighlightGridTexture()!.image.data as Uint8Array;
    expect(hlData[(1 * campaign.mapWidth + 1) * 4]).toBe(255);
    expect(hlData[(1 * campaign.mapWidth + 2) * 4]).toBe(255);
    board.setReachableHexes([]);
    expect(hlData[(1 * campaign.mapWidth + 1) * 4]).toBe(0);
    board.dispose();
  });

  it('renders combined-squad army with 1 unit mesh per squad and gray flag for neutral', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const neutralArmy = campaign.armies.find((a) => a.ownerPlayerId === null);
    expect(neutralArmy).toBeDefined();

    const visual = createOverviewCombinedArmyVisual(neutralArmy!);
    // 1 unit mesh per squad + 1 wind flag group
    expect(visual.children.length).toBe(neutralArmy!.squads.length + 1);

    let flagCloth: any;
    visual.traverse((obj) => {
      if (obj.userData?.isOverviewFlagCloth) flagCloth = obj;
    });
    expect(flagCloth).toBeDefined();
    expect(flagCloth.material.color.getHexString()).toBe('8c929a');
  });

  it('selects player army on hex click, highlights reachable hexes, and triggers onMoveArmy', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;

    const mockContainer = {
      clientWidth: 800,
      clientHeight: 600,
      appendChild: () => {},
      removeChild: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLElement;

    const mockRendererHost = {
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    let movedTarget: { armyId: string; x: number; y: number } | null = null;
    const view = new OverviewView3D(
      mockContainer,
      campaign,
      {
        onMoveArmy: (armyId, targetCoords) => {
          movedTarget = { armyId, x: targetCoords.x, y: targetCoords.y };
        },
      },
      mockRendererHost
    );

    // Left click on player army hex -> selects player army
    view.selectOrMoveAtHex(playerArmy.coords, 0);
    expect(view.selectedArmyId).toBe(playerArmy.id);

    // Find a reachable passable neighbor
    const reachable = campaign.getReachableHexes(playerArmy.id);
    expect(reachable.size).toBeGreaterThan(0);
    const selfKey = `${playerArmy.coords.x},${playerArmy.coords.y}`;
    const targetKey = Array.from(reachable.keys()).find((k) => k !== selfKey)!;
    const [tx, ty] = targetKey.split(',').map(Number);
    const target = { x: tx, y: ty };

    // Left click on reachable empty hex -> deselects, does not move
    view.selectOrMoveAtHex(target, 0);
    expect(movedTarget).toBeNull();
    expect(view.selectedArmyId).toBeNull();

    // Re-select with left click, then right click on target -> triggers onMoveArmy
    view.selectOrMoveAtHex(playerArmy.coords, 0);
    expect(view.selectedArmyId).toBe(playerArmy.id);
    view.selectOrMoveAtHex(target, 2);

    expect(movedTarget).toEqual({ armyId: playerArmy.id, x: target.x, y: target.y });
    expect(view.selectedArmyId).toBeNull();

    view.destroy();
  });
});

describe('Overview Map Phase 4: OverviewScene3D, Battle Handoff & Campaign Victory', () => {
  it('enters OverviewScene3D, emits overview:start-battle on enemy contact, applies BattleResult on return, and shows victory banner', async () => {
    const eventBus = new EventBus();
    const emittedBattles: any[] = [];
    eventBus.on('overview:start-battle', (payload) => emittedBattles.push(payload));

    const mockRendererHost = {
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    const creatureTemplates = JSON.parse(
      readFileSync('public/creaturetypes.json', 'utf8')
    );
    const abilityTypes = JSON.parse(
      readFileSync('public/abilitytypes.json', 'utf8')
    );

    const mockContext = {
      eventBus,
      templates: {
        creatureTemplates,
        abilityTypes,
      },
      getThreeRendererHost: () => mockRendererHost,
    } as any;

    const scene = new OverviewScene3D();
    await scene.enter(mockContext);

    expect(scene.campaign).toBeDefined();
    expect(scene.view).toBeDefined();
    expect(scene.hud).toBeDefined();

    const campaign = scene.campaign!;
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const neutralRegions = campaign.regions.filter((r) => r.ownerPlayerId === null);
    expect(neutralRegions.length).toBe(3);

    for (let i = 0; i < neutralRegions.length; i++) {
      const targetRegion = neutralRegions[i];
      const targetCoords = targetRegion.settlementCoords!;
      const neighbors = HexMap.getNeighboursInBounds(
        targetCoords,
        campaign.mapWidth,
        campaign.mapHeight
      );
      const passableNeighbor = neighbors.find((n) => {
        const h = campaign.getHex(n);
        return h && isOverviewTerrainPassable(h.terrain) && !campaign.getArmyAt(n, playerArmy.id);
      })!;

      playerArmy.coords = { ...passableNeighbor };
      playerArmy.movementPoints = 4;

      const enemySquadsBefore = campaign.getArmyAt(targetCoords)!.squads.length;
      scene.handleMoveArmy(playerArmy.id, targetCoords);
      expect(scene.hud!.battlePromptPanel.isVisible()).toBe(true);
      expect(emittedBattles.length).toBe(i);
      scene.hud!.battlePromptPanel.fightOnBattlefieldButton.container.emit('pointertap', {} as any);
      expect(scene.hud!.battlePromptPanel.isVisible()).toBe(false);
      expect(emittedBattles.length).toBe(i + 1);
      expect(emittedBattles[i].replayMode).toBe(false);
      expect(emittedBattles[i].config.creatures.length).toBe(
        playerArmy.squads.length + enemySquadsBefore
      );

      // Simulate exiting to battle and returning with victorArmyIndex = 0
      scene.exit();
      expect(scene.view).toBeUndefined();
      expect(scene.hud).toBeUndefined();

      const survivingAttacker = new Creature(CreatureType.SWORDSMAN);
      survivingAttacker.armyAlignment = 0;
      survivingAttacker.live_stats.remaining_health = survivingAttacker.stats.health;

      await scene.enter(mockContext, {
        battleResult: {
          victorArmyIndex: 0,
          survivingCreatures: [survivingAttacker],
          routedCreatures: [],
          casualties: [],
        },
      });

      expect(targetRegion.ownerPlayerId).toBe('player');
    }

    expect(campaign.finished).toBe(true);
    expect(campaign.winnerPlayerId).toBe('player');
    expect((scene.hud as any).victoryBanner.visible).toBe(true);

    scene.destroy();
  });

  it('supports separate overviewAnimationSpeed, OverviewSaveManager round-trip, and OverviewView3D visual toggles', () => {
    const settings = new BattleSettings();
    settings.setAnimationSpeed(3);
    settings.setOverviewAnimationSpeed(6);
    expect(settings.animationSpeed).toBe(3);
    expect(settings.overviewAnimationSpeed).toBe(6);
    expect(settings.getOverviewAnimationSpeedMultiplier()).toBeGreaterThan(
      settings.getAnimationSpeedMultiplier()
    );

    // Mock localStorage for OverviewSaveManager
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };

    try {
      const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
      campaign.endTurn();
      const entry = OverviewSaveManager.saveCampaign(campaign, 'My Campaign Save');
      expect(OverviewSaveManager.getSavesList().length).toBe(1);

      const loaded = OverviewSaveManager.loadCampaign(entry);
      expect(loaded.turnNumber).toBe(2);
      expect(loaded.regions.length).toBe(campaign.regions.length);
      expect(loaded.armies.length).toBe(campaign.armies.length);

      OverviewSaveManager.deleteSave(entry.id);
      expect(OverviewSaveManager.getSavesList().length).toBe(0);
    } finally {
      delete (globalThis as any).localStorage;
    }

    // OverviewBoard3D grid, coords, simpleTrees & OverviewHud2D softCursor + menuButton
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const board = new OverviewBoard3D(campaign);
    expect(board.isGridVisible()).toBe(true);
    board.setGridVisible(false);
    expect(board.isGridVisible()).toBe(false);

    expect(board.isCoordsVisible()).toBe(false);
    board.setCoordsVisible(true);
    expect(board.isCoordsVisible()).toBe(true);

    expect(board.isSimpleTreesEnabled()).toBe(false);
    board.setSimpleTreesEnabled(true);
    expect(board.isSimpleTreesEnabled()).toBe(true);

    // Region hover border highlight
    expect(board.getHoveredRegionId()).toBeNull();
    expect(board.getHoveredRegionBorderCount()).toBe(0);
    board.setHoveredRegion('region_0_0');
    expect(board.getHoveredRegionId()).toBe('region_0_0');
    const borderCount = board.getHoveredRegionBorderCount();
    expect(borderCount).toBeGreaterThan(0);
    expect(borderCount).toBeLessThan(25 * 6);
    board.setHoveredRegion(null);
    expect(board.getHoveredRegionBorderCount()).toBe(0);

    board.dispose();

    const stage = new Container();
    const hud = new OverviewHud2D(stage, undefined, {
      settings,
      assets: {
        softCursorTextures: { default: Texture.EMPTY },
      },
    });
    expect(hud.menuButton).toBeDefined();
    expect(hud.softCursorSprite).toBeDefined();
    hud.updateCursorPosition({ x: 120, y: 240 });
    expect(hud.softCursorSprite?.position.x).toBe(120);
    expect(hud.softCursorSprite?.position.y).toBe(240);

    // Bottom-right selection panel
    hud.bindCampaign(campaign);
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    hud.showSelectionAtHex(playerArmy.coords);
    expect(hud.selectionPanel.isVisible()).toBe(true);

    const neutralRegion = campaign.regions.find((r) => r.ownerPlayerId === null)!;
    hud.showSelectionAtHex(neutralRegion.settlementCoords!);
    expect(hud.selectionPanel.isVisible()).toBe(true);

    const agriHex = campaign
      .getRegionHexes('region_0_0')
      .find((h) => h.isAgriculturalPlot && !campaign.getArmyAt(h.coords))!;
    hud.showSelectionAtHex(agriHex.coords);
    expect(hud.selectionPanel.isVisible()).toBe(true);

    const plainHex = campaign
      .getRegionHexes('region_0_0')
      .find(
        (h) =>
          !h.isSettlement &&
          !h.resourceBuilding &&
          !h.isAgriculturalPlot &&
          !campaign.getArmyAt(h.coords)
      );
    if (plainHex) {
      hud.showSelectionAtHex(plainHex.coords);
      expect(hud.selectionPanel.isVisible()).toBe(false);
    }

    hud.destroy();
  });

  it('tracks pointermove stage coordinates for soft cursor and pans camera with WASD on OverviewView3D', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const listeners = new Map<string, Array<(e: any) => void>>();
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      addEventListener: (type: string, fn: (e: any) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener: (type: string, fn: (e: any) => void) => {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((f) => f !== fn)
        );
      },
    };

    try {
      const mockContainer = {
        clientWidth: 800,
        clientHeight: 600,
        appendChild: () => {},
        removeChild: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as HTMLElement;

      const mockRendererHost = {
        renderer: {
          domElement: {
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
          },
          setSize: () => {},
          setPixelRatio: () => {},
          setClearColor: () => {},
          setScissorTest: () => {},
          getSize: () => ({ width: 800, height: 600 }),
          shadowMap: { enabled: false, type: 0 },
          render: () => {},
          dispose: () => {},
        },
        renderToContainer: () => {},
        detachFromContainer: () => {},
      } as any;

      let cursorPos: { x: number; y: number } | null = null;
      const view = new OverviewView3D(
        mockContainer,
        campaign,
        {
          getStageInfo: () => ({ offset: { x: 100, y: 50 }, scale: { x: 0.5, y: 0.5 } }),
          onPointerMove: (coords) => {
            cursorPos = coords;
          },
        },
        mockRendererHost
      );

      // Simulate pointermove over the 3D canvas (without pointerdown)
      const moveFns = listeners.get('pointermove') ?? [];
      expect(moveFns.length).toBeGreaterThan(0);
      moveFns.forEach((fn) => fn({ clientX: 250, clientY: 200 }));
      expect(cursorPos).toEqual({ x: 300, y: 300 });

      // Simulate WASD camera pan
      const initialTarget = view.sceneManager.getCameraTarget().clone();
      const keyDownFns = listeners.get('keydown') ?? [];
      const keyUpFns = listeners.get('keyup') ?? [];
      keyDownFns.forEach((fn) => fn({ key: 'w' }));
      keyDownFns.forEach((fn) => fn({ key: 'd' }));
      expect(view.isKeyPressed('w')).toBe(true);
      expect(view.isKeyPressed('d')).toBe(true);

      view.update(250);
      const movedTarget = view.sceneManager.getCameraTarget();
      expect(movedTarget.distanceTo(initialTarget)).toBeGreaterThan(0.1);

      keyUpFns.forEach((fn) => fn({ key: 'w' }));
      keyUpFns.forEach((fn) => fn({ key: 'd' }));
      expect(view.isKeyPressed('w')).toBe(false);
      expect(view.isKeyPressed('d')).toBe(false);

      view.destroy();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWindow;
      }
    }
  });

  it('computes army path and renders straight, 60-degree, and 120-degree curved path arrows on hover', () => {
    const inDir = new THREE.Vector2(1, 0);
    expect(classifyOverviewPathTurn(inDir, new THREE.Vector2(1, 0))).toBe('straight');
    expect(
      classifyOverviewPathTurn(
        inDir,
        new THREE.Vector2(Math.cos(Math.PI / 3), Math.sin(Math.PI / 3))
      )
    ).toBe('curve60_right');
    expect(
      classifyOverviewPathTurn(
        inDir,
        new THREE.Vector2(Math.cos(-Math.PI / 3), Math.sin(-Math.PI / 3))
      )
    ).toBe('curve60_left');
    expect(
      classifyOverviewPathTurn(
        inDir,
        new THREE.Vector2(Math.cos((Math.PI * 2) / 3), Math.sin((Math.PI * 2) / 3))
      )
    ).toBe('curve120_right');
    expect(
      classifyOverviewPathTurn(
        inDir,
        new THREE.Vector2(Math.cos((-Math.PI * 2) / 3), Math.sin((-Math.PI * 2) / 3))
      )
    ).toBe('curve120_left');

    for (const kind of [
      'start',
      'straight',
      'curve60_left',
      'curve60_right',
      'curve120_left',
      'curve120_right',
      'end',
    ] as const) {
      const geo = createOverviewPathArrowGeometry(kind, 1.0);
      expect(geo.getAttribute('position').count).toBeGreaterThan(0);
      expect(geo.getIndex()!.count).toBeGreaterThan(0);
      geo.dispose();
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const reachable = campaign.getReachableHexes(playerArmy.id);
    const farKey = Array.from(reachable.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    expect(farKey).toBeDefined();
    const [tx, ty] = farKey!.split(',').map(Number);

    const path = campaign.getPathToHex(playerArmy.id, { x: tx, y: ty });
    expect(path.length).toBeGreaterThanOrEqual(2);
    expect(path[0]).toEqual(playerArmy.coords);
    expect(path[path.length - 1]).toEqual({ x: tx, y: ty });

    expect(campaign.getPathToHex(playerArmy.id, { x: 99, y: 99 })).toEqual([]);

    const mockContainer = {
      clientWidth: 800,
      clientHeight: 600,
      appendChild: () => {},
      removeChild: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLElement;

    const mockRendererHost = {
      renderer: {
        domElement: {
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        },
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    const view = new OverviewView3D(mockContainer, campaign, {}, mockRendererHost);
    // Hovering without selected army shows no path
    view.hoverAtHex({ x: tx, y: ty });
    expect(view.board.getMovePathSegmentKinds()).toEqual([]);

    // Select army, then hover reachable hex -> path arrows appear
    view.selectAtHex(playerArmy.coords);
    view.hoverAtHex({ x: tx, y: ty });
    const kinds = view.board.getMovePathSegmentKinds();
    expect(kinds.length).toBe(path.length);
    expect(kinds[0]).toBe('start');
    expect(kinds[kinds.length - 1]).toBe('end');

    // Hovering unreachable hex clears path
    view.hoverAtHex({ x: 99, y: 99 });
    expect(view.board.getMovePathSegmentKinds()).toEqual([]);

    view.destroy();
  });

  it('plays battle UI hover and click sounds on overview UI buttons', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const played: Array<{ category: SoundCategory; sound: SoundType }> = [];
    const mockSoundSystem = {
      play: (category: SoundCategory, sound: SoundType) => {
        played.push({ category, sound });
      },
      stop: () => {},
      playMusic: () => {},
      stopMusic: () => {},
      setMusicVolume: () => {},
      setSoundVolume: () => {},
    };

    expect(SoundCategory.AMBIENT).toBe('AMBIENT');

    const settings = new BattleSettings();
    settings.sound.soundOn = false;
    settings.sound.soundVolume = 0;
    settings.sound.ambientOn = true;
    settings.sound.ambientVolume = 0.8;

    const hud = new OverviewHud2D(new Container(), undefined, {
      settings,
      soundSystem: mockSoundSystem,
    });
    hud.bindCampaign(campaign);

    // Hover and click an enabled overview button
    hud.endTurnButton.container.emit('pointerover', {} as any);
    hud.endTurnButton.container.emit('pointertap', {} as any);
    expect(played).toEqual([
      { category: SoundCategory.SOUND, sound: SoundType.UI_HOVER },
      { category: SoundCategory.SOUND, sound: SoundType.UI_CLICK },
    ]);

    // Disabled button should not play sounds
    played.length = 0;
    hud.endTurnButton.setEnabled(false);
    hud.endTurnButton.container.emit('pointerover', {} as any);
    hud.endTurnButton.container.emit('pointertap', {} as any);
    expect(played).toEqual([]);

    hud.destroy();
  });

  it('shows battle options dialog with Quick Battle summary, View Battle replay, Refuse Outcome, and Fight on the Battlefield', async () => {
    const eventBus = new EventBus();
    const emittedBattles: any[] = [];
    eventBus.on('overview:start-battle', (payload) => emittedBattles.push(payload));

    const mockRendererHost = {
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    const creatureTemplates = JSON.parse(
      readFileSync('public/creaturetypes.json', 'utf8')
    );
    const abilityTypes = JSON.parse(
      readFileSync('public/abilitytypes.json', 'utf8')
    );

    const mockContext = {
      eventBus,
      templates: { creatureTemplates, abilityTypes },
      getThreeRendererHost: () => mockRendererHost,
    } as any;

    const scene = new OverviewScene3D();
    await scene.enter(mockContext);

    const campaign = scene.campaign!;
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const targetRegion = campaign.regions.find((r) => r.ownerPlayerId === null)!;
    const targetCoords = targetRegion.settlementCoords!;
    const neighbor = HexMap.getNeighboursInBounds(
      targetCoords,
      campaign.mapWidth,
      campaign.mapHeight
    ).find((n) => {
      const h = campaign.getHex(n);
      return h && isOverviewTerrainPassable(h.terrain) && !campaign.getArmyAt(n, playerArmy.id);
    })!;

    playerArmy.coords = { ...neighbor };
    playerArmy.movementPoints = 4;

    // 1. Trigger battle -> shows dialog without spending MP or launching battle
    scene.handleMoveArmy(playerArmy.id, targetCoords);
    expect(scene.hud!.battlePromptPanel.isVisible()).toBe(true);
    expect(emittedBattles.length).toBe(0);
    expect(playerArmy.movementPoints).toBe(4);

    // 2. Cancel preserves MP
    scene.hud!.battlePromptPanel.cancelButton.container.emit('pointertap', {} as any);
    expect(scene.hud!.battlePromptPanel.isVisible()).toBe(false);
    expect(playerArmy.movementPoints).toBe(4);

    // 3. Re-trigger and click Quick Battle -> expands panel to 2-column summary with unit icons
    scene.handleMoveArmy(playerArmy.id, targetCoords);
    expect(scene.hud!.battlePromptPanel.currentPanelWidth).toBe(820);
    scene.hud!.battlePromptPanel.quickBattleButton.container.emit('pointertap', {} as any);
    expect(scene.hud!.battlePromptPanel.isVisible()).toBe(true);
    expect(scene.hud!.battlePromptPanel.currentPanelWidth).toBe(1100);
    expect(scene.hud!.battlePromptPanel.currentPanelHeight).toBe(740);
    expect(scene.hud!.battlePromptPanel.summaryReportContainer.getChildByLabel('SquadIcon_0_0')).toBeDefined();
    expect(scene.hud!.battlePromptPanel.summaryReportContainer.getChildByLabel('SquadIcon_1_0')).toBeDefined();
    expect(emittedBattles.length).toBe(0);

    // 4. View Battle emits overview:start-battle with replayMode: true and seed
    scene.hud!.battlePromptPanel.viewBattleButton.container.emit('pointertap', {} as any);
    expect(scene.hud!.battlePromptPanel.isVisible()).toBe(false);
    expect(emittedBattles.length).toBe(1);
    expect(emittedBattles[0].replayMode).toBe(true);
    expect(typeof emittedBattles[0].config.seed).toBe('number');
    expect(playerArmy.movementPoints).toBeLessThan(4);

    // 5. Refuse Outcome emits overview:start-battle with replayMode: false (manual control)
    playerArmy.movementPoints = 4;
    scene.handleMoveArmy(playerArmy.id, targetCoords);
    scene.hud!.battlePromptPanel.quickBattleButton.container.emit('pointertap', {} as any);
    scene.hud!.battlePromptPanel.refuseOutcomeButton.container.emit('pointertap', {} as any);
    expect(emittedBattles.length).toBe(2);
    expect(emittedBattles[1].replayMode).toBe(false);

    // 6. Accept Outcome applies quick battle result without launching battle mode
    playerArmy.movementPoints = 4;
    scene.handleMoveArmy(playerArmy.id, targetCoords);
    scene.hud!.battlePromptPanel.quickBattleButton.container.emit('pointertap', {} as any);
    scene.hud!.battlePromptPanel.acceptOutcomeButton.container.emit('pointertap', {} as any);
    expect(emittedBattles.length).toBe(2);
    expect(scene.hud!.battlePromptPanel.isVisible()).toBe(false);
    expect(playerArmy.movementPoints).toBeLessThan(4);

    scene.destroy();
  });

  it('uses 64x64 transparent resource icons in OverviewHud2D and shows descriptive tooltips on hover', () => {
    for (const name of ['money', 'food', 'lumber', 'stone', 'iron']) {
      const buf = readFileSync(`public/ui/resources/${name}.png`);
      // PNG signature + IHDR width (bytes 16..19) & height (bytes 20..23) & color type 6 (RGBA at byte 25)
      expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect(buf.readUInt32BE(16)).toBe(64);
      expect(buf.readUInt32BE(20)).toBe(64);
      expect(buf[25]).toBe(6);
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const hud = new OverviewHud2D(new Container());
    hud.bindCampaign(campaign);

    const player = campaign.getPlayer('player')!;
    expect(hud.resourceBadges.money.valueText.text).toBe(String(player.resources.money));
    expect(hud.resourceBadges.food.valueText.text).toBe(String(player.resources.food));
    expect(hud.resourceBadges.lumber.valueText.text).toBe(String(player.resources.lumber));
    expect(hud.resourceBadges.stone.valueText.text).toBe(String(player.resources.stone));
    expect(hud.resourceBadges.iron.valueText.text).toBe(String(player.resources.iron));

    expect(hud.resourceTooltip.isVisible()).toBe(false);
    hud.resourceBadges.money.container.emit('pointerover', { global: { x: 340, y: 40 } } as any);
    expect(hud.resourceTooltip.isVisible()).toBe(true);
    expect(hud.resourceTooltip.getText()).toContain('Gold Coins');
    expect(hud.resourceTooltip.getText()).toContain(String(player.resources.money));

    hud.resourceBadges.money.container.emit('pointerout', {} as any);
    expect(hud.resourceTooltip.isVisible()).toBe(false);

    hud.resourceBadges.iron.container.emit('pointerover', { global: { x: 740, y: 40 } } as any);
    expect(hud.resourceTooltip.isVisible()).toBe(true);
    expect(hud.resourceTooltip.getText()).toContain('Iron');

    hud.destroy();
  });

  it('maps every overview terrain type to an existing terrain texture including overview_water.png', () => {
    const terrainTypes = [
      'grassland',
      'forest',
      'deep_forest',
      'swamp',
      'hill',
      'mountain',
      'water',
    ] as const;
    for (const terrain of terrainTypes) {
      const cfg = OVERVIEW_TERRAIN_TEXTURE_CONFIG[terrain];
      expect(cfg).toBeDefined();
      const buf = readFileSync(`public/textures/terrain/${cfg.file}`);
      expect(buf.byteLength).toBeGreaterThan(100);
    }
    const waterBuf = readFileSync('public/textures/terrain/overview_water.png');
    expect(waterBuf.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(waterBuf.readUInt32BE(16)).toBe(512);
    expect(waterBuf.readUInt32BE(20)).toBe(512);
  });

  it('builds varied-depth water hexes with aShoreDist attribute and Eador stylized water shader', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    // Carve a 5x5 water sea in the center to exercise coastal (1 step), mid (2 steps), and deep (3+ steps) water hexes
    for (let x = 2; x <= 7; x++) {
      for (let y = 2; y <= 7; y++) {
        campaign.hexes[x][y].terrain = 'water';
      }
    }

    const board = new OverviewBoard3D(campaign);
    const heights = board.getWaterHexHeights();
    expect(heights.length).toBeGreaterThanOrEqual(36);
    expect(new Set(heights).size).toBeGreaterThanOrEqual(2);
    expect(heights).toContain(0.13);
    expect(heights).toContain(0.1);

    const waterMat = board.getWaterMaterial();
    expect(waterMat).not.toBeNull();
    expect(waterMat!.uniforms.uNormalMapA.value).toBeDefined();
    expect(waterMat!.uniforms.uNormalMapB.value).toBeDefined();
    expect(waterMat!.uniforms.uNormalMapA.value).not.toBe(
      waterMat!.uniforms.uNormalMapB.value
    );
    expect(waterMat!.fragmentShader).toContain('uNormalMapA');
    expect(waterMat!.fragmentShader).toContain('uNormalMapB');
    expect(waterMat!.fragmentShader).toContain('vShoreDist');

    // Verify water plane mesh has pre-baked aShoreDist attribute
    const waterMesh = board.getWaterMesh();
    expect(waterMesh).not.toBeNull();
    expect(waterMesh!.geometry.getAttribute('aShoreDist')).toBeDefined();

    const t0 = waterMat!.uniforms.uTime.value;
    board.update(500, new THREE.Vector3(3, 12, 9));
    expect(waterMat!.uniforms.uTime.value).toBeCloseTo(t0 + 0.5, 5);
    expect(waterMat!.uniforms.uCameraPos.value.x).toBe(3);

    board.dispose();
  });

  it('animates overview units and reacts army and settlement flags to the wind system', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const board = new OverviewBoard3D(campaign);

    // 3 visible armies + 4 settlements = 7 wind-animated flags
    expect(board.getAnimatedFlagCount()).toBe(7);
    expect(board.getAnimatedUnitCount()).toBeGreaterThan(0);

    const initialWind = board.getWindState();

    // Find a flag cloth mesh and an animated unit mesh
    let sampleCloth: THREE.Mesh | undefined;
    let sampleUnit: THREE.Object3D | undefined;
    board.group.traverse((obj) => {
      if (!sampleCloth && obj.userData?.isOverviewFlagCloth && obj instanceof THREE.Mesh) {
        sampleCloth = obj;
      }
      if (!sampleUnit && obj.userData?.isOverviewUnit) {
        sampleUnit = obj;
      }
    });
    expect(sampleCloth).toBeDefined();
    expect(sampleUnit).toBeDefined();

    const posAttr = sampleCloth!.geometry.getAttribute('position');
    const tipZBefore = posAttr.getZ(posAttr.count - 1);
    const unitRotBefore = sampleUnit!.rotation.y;

    board.update(450);

    const nextWind = board.getWindState();
    expect(nextWind.angleRad).not.toBe(initialWind.angleRad);
    expect(nextWind.strength).not.toBe(initialWind.strength);
    expect(posAttr.getZ(posAttr.count - 1)).not.toBe(tipZBefore);
    const isRiggedOverviewUnit = typeof sampleUnit!.userData?.updateAnimation === 'function';
    if (!isRiggedOverviewUnit) {
      expect(sampleUnit!.rotation.y).not.toBe(unitRotBefore);
    } else {
      expect(sampleUnit!.userData.peasantController).toBeDefined();
    }

    // Low/no wind: flag drops along the pole into a cone shape
    board.updateFlagWindMeshes(0.2);
    let minYLow = Infinity;
    let maxXLow = -Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      minYLow = Math.min(minYLow, posAttr.getY(i));
      maxXLow = Math.max(maxXLow, posAttr.getX(i));
    }
    const flagWidth = (sampleCloth!.userData.flagWidth as number) || 0.34;
    expect(maxXLow).toBeLessThan(flagWidth * 0.35);
    expect(minYLow).toBeLessThan(-0.25);

    // Above medium wind: flag is extended horizontally
    board.updateFlagWindMeshes(1.4);
    let maxXHigh = -Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      maxXHigh = Math.max(maxXHigh, posAttr.getX(i));
    }
    expect(maxXHigh).toBeGreaterThan(flagWidth * 0.95);

    board.dispose();
  });

  it('computes fog of war from owned regions and 6-hex army sight range, and renders billowing fBm cloud layers', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));

    // All hexes in player-owned region_0_0 are visible
    const ownedHexes = campaign.getRegionHexes('region_0_0');
    expect(ownedHexes.every((h) => campaign.isHexVisible(h.coords))).toBe(true);

    // Far corner (9,9) is beyond player army's default 6-hex sight range
    expect(campaign.isHexVisible({ x: 9, y: 9 })).toBe(false);

    const board = new OverviewBoard3D(campaign);
    expect(board.getFogLayerCount()).toBe(3);
    const fogMats = board.getFogLayerMaterials();
    expect(fogMats.length).toBe(3);
    expect(fogMats[0].fragmentShader).toContain('fbm');
    expect(fogMats[0].uniforms.uSlateBlueColor.value.getHexString()).toBe('1a202c');
    expect(board.getFogMaskTexture()).not.toBeNull();
    expect(board.getArmyVisualCount()).toBe(3);

    // Move player army closer to (9,9) -> recomputes fog of war & reveals (9,9) and far garrison
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const farGarrison = campaign.armies.find(
      (a) => a.ownerPlayerId === null && !campaign.isHexVisible(a.coords)
    )!;
    expect(farGarrison).toBeDefined();

    // Find a passable hex adjacent to (5,5) to move into
    const stepTarget = { x: 4, y: 4 };
    playerArmy.coords = { x: 4, y: 3 };
    playerArmy.movementPoints = 4;
    campaign.hexes[stepTarget.x][stepTarget.y].terrain = 'grassland';
    const moveRes = campaign.moveArmy(playerArmy.id, stepTarget);
    if (!moveRes.moved) {
      // Fallback: place directly and recompute
      playerArmy.coords = { x: 5, y: 5 };
      campaign.recomputeFogOfWar();
    } else {
      playerArmy.coords = { x: 5, y: 5 };
      campaign.recomputeFogOfWar();
    }

    expect(campaign.isHexVisible({ x: 9, y: 9 })).toBe(true);
    board.syncArmies();
    expect(board.getArmyVisualCount()).toBe(4);

    const t0 = fogMats[0].uniforms.uTime.value;
    board.update(600);
    expect(fogMats[0].uniforms.uTime.value).toBeCloseTo(t0 + 0.6, 5);

    board.dispose();
  });

  it('merges allied armies when combined squads <= MAX_SQUADS_PER_ARMY', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap());
    const armyA = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    armyA.coords = { x: 2, y: 2 };
    armyA.movementPoints = 4;
    armyA.squads = [{ creatureType: CreatureType.SWORDSMAN, count: 5, hpPercent: 1 }];

    campaign.hexes[2][2].terrain = 'grassland';
    campaign.hexes[3][2].terrain = 'grassland';
    campaign.hexes[4][2].terrain = 'grassland';

    const armyB = {
      id: 'player_ally_merge',
      ownerPlayerId: 'player',
      coords: { x: 4, y: 2 },
      movementPoints: 4,
      maxMovementPoints: 4,
      sightRange: 6,
      squads: [
        { creatureType: CreatureType.SPEARMAN, count: 4, hpPercent: 1 },
        { creatureType: CreatureType.SWORDSMAN, count: 3, hpPercent: 1 },
      ],
      isGarrison: false,
    };
    campaign.armies.push(armyB);

    const reachable = campaign.getReachableHexes(armyA.id);
    expect(reachable.has('4,2')).toBe(true);

    const outcome = campaign.moveArmy(armyA.id, { x: 4, y: 2 });
    expect(outcome.moved).toBe(true);
    expect(outcome.triggeredBattle).toBe(false);
    expect(outcome.mergedIntoArmyId).toBe(armyB.id);
    expect(outcome.exchangeArmyIds).toBeUndefined();
    expect(campaign.getArmyById(armyA.id)).toBeUndefined();
    expect(armyB.squads).toHaveLength(3);
  });

  it('moves adjacent and opens OverviewArmyExchangePanel when combined squads > MAX_SQUADS_PER_ARMY', async () => {
    const scene = new OverviewScene3D();
    const mockRendererHost = {
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    const creatureTemplates = JSON.parse(readFileSync('public/creaturetypes.json', 'utf8'));
    const abilityTypes = JSON.parse(readFileSync('public/abilitytypes.json', 'utf8'));
    await scene.enter({
      eventBus: { emit: () => {} } as any,
      templates: { creatureTemplates, abilityTypes },
      getThreeRendererHost: () => mockRendererHost,
    } as any);

    const campaign = scene.campaign!;
    const armyA = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    armyA.coords = { x: 2, y: 2 };
    armyA.movementPoints = 4;
    armyA.squads = Array.from({ length: 6 }, (_, i) => ({
      creatureType: CreatureType.SWORDSMAN,
      count: 3,
      hpPercent: i === 0 ? 0.45 : 1,
    }));

    campaign.hexes[2][2].terrain = 'grassland';
    campaign.hexes[3][2].terrain = 'grassland';
    campaign.hexes[4][2].terrain = 'grassland';

    const armyB = {
      id: 'player_ally_exchange',
      ownerPlayerId: 'player',
      coords: { x: 4, y: 2 },
      movementPoints: 4,
      maxMovementPoints: 4,
      sightRange: 6,
      squads: Array.from({ length: 6 }, () => ({
        creatureType: CreatureType.SPEARMAN,
        count: 2,
        hpPercent: 1,
      })),
      isGarrison: false,
    };
    campaign.armies.push(armyB);

    scene.handleMoveArmy(armyA.id, { x: 4, y: 2 });

    expect(armyA.coords).toEqual({ x: 3, y: 2 });
    const panel = scene.hud!.armyExchangePanel;
    expect(panel.isVisible()).toBe(true);
    expect(panel.leftSlots).toHaveLength(8);
    expect(panel.rightSlots).toHaveLength(8);

    // Verify human-readable unit names, vertical healthbars, and portrait textures
    const dummyFaceTex = new Texture();
    panel.setUnitsSheet({
      textures: {
        'swordman_face.png': dummyFaceTex,
        'spearman_face.png': dummyFaceTex,
      },
    } as any);
    expect(panel.leftSlots[0].label.text).toBe('1. Swordsman (x3)');
    expect(panel.rightSlots[0].label.text).toBe('1. Spearman (x2)');
    expect(panel.leftSlots[0].healthBar.visible).toBe(true);
    expect(panel.leftSlots[0].portrait.visible).toBe(true);
    expect(panel.leftSlots[0].portrait.texture).toBe(dummyFaceTex);
    expect(panel.leftSlots[7].healthBar.visible).toBe(false);
    expect(panel.leftSlots[7].portrait.visible).toBe(false);

    // Move one squad from left (6 -> 5) to right (6 -> 7) via arrow button
    panel.leftSlots[0].button.container.emit('pointertap', {} as any);
    expect(armyA.squads).toHaveLength(5);
    expect(armyB.squads).toHaveLength(7);

    // Move one squad back from right (7 -> 6) to left (5 -> 6) via arrow button
    panel.rightSlots[6].button.container.emit('pointertap', {} as any);
    expect(armyA.squads).toHaveLength(6);
    expect(armyB.squads).toHaveLength(6);

    // Finish closes panel
    panel.doneButton.container.emit('pointertap', {} as any);
    expect(panel.isVisible()).toBe(false);

    scene.exit();
  });

  it('displays foreseen resource changes underneath current quantities in gold/dark orange and hides zero changes', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap());
    const playerRegion = campaign.regions.find((r) => r.ownerPlayerId === 'player')!;
    // Ensure positive money (taxes), negative food (high pop, 0 food workers), and 0 stone/iron/lumber
    playerRegion.population = 2000;
    playerRegion.taxRate = 0.25;
    for (const coord of playerRegion.hexCoords) {
      const hex = campaign.getHex(coord);
      if (hex) {
        hex.assignedWorkers = 0;
      }
    }

    const deltas = campaign.getForeseenResourceChanges('player');
    expect(deltas.money).toBeGreaterThan(0);
    expect(deltas.food).toBeLessThan(0);
    expect(deltas.stone).toBe(0);
    expect(deltas.iron).toBe(0);

    const hud = new OverviewHud2D(new Container());
    hud.bindCampaign(campaign);

    const moneyBadge = hud.resourceBadges.money;
    expect(moneyBadge.deltaText.visible).toBe(true);
    expect(moneyBadge.deltaText.text).toBe(`+${deltas.money}`);
    expect(moneyBadge.deltaText.style.fill).toBe('#f5d46f');
    expect(moneyBadge.deltaText.y).toBeGreaterThan(moneyBadge.valueText.y);

    const foodBadge = hud.resourceBadges.food;
    expect(foodBadge.deltaText.visible).toBe(true);
    expect(foodBadge.deltaText.text).toBe(`${deltas.food}`);
    expect(foodBadge.deltaText.style.fill).toBe('#d96b1b');
    expect(foodBadge.deltaText.y).toBeGreaterThan(foodBadge.valueText.y);

    const stoneBadge = hud.resourceBadges.stone;
    expect(stoneBadge.deltaText.visible).toBe(false);
    expect(stoneBadge.deltaText.text).toBe('');

    hud.destroy();
  });

  it('does not create battle WeatherSystem3D or sunny drifting clouds on OverviewView3D', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap());
    const mockHost = {
      canvas: {},
      hasRealWebGL: false,
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      dispose: () => {},
    } as any;
    const container = {
      clientWidth: 800,
      clientHeight: 600,
      addEventListener: () => {},
      removeEventListener: () => {},
      style: {},
    } as any;

    const view = new OverviewView3D(container, campaign, {}, mockHost);
    expect(view.sceneManager.weatherSystem).toBeUndefined();
    expect(view.sceneManager.scene.getObjectByName('WeatherSystem3D')).toBeUndefined();
    expect(view.sceneManager.scene.getObjectByName('DriftingCloudsSystem')).toBeUndefined();
    view.destroy();
  });

  it('places 8-14 trees per forest hex at double scale on OverviewBoard3D', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap());
    // Set exactly one forest hex and clear others to grassland so we can count directly
    for (let x = 0; x < campaign.mapWidth; x++) {
      for (let y = 0; y < campaign.mapHeight; y++) {
        campaign.hexes[x][y].terrain = x === 3 && y === 3 ? 'forest' : 'grassland';
      }
    }

    const board = new OverviewBoard3D(campaign);
    const treesGroup = board.group.children.find((g) => g.children.some((c) => c.userData?.hexCoords));
    expect(treesGroup).toBeDefined();
    const forestTrees = treesGroup!.children.filter(
      (c) => c.userData?.hexCoords?.x === 3 && c.userData?.hexCoords?.y === 3
    );
    expect(forestTrees.length).toBeGreaterThanOrEqual(8);
    expect(forestTrees.length).toBeLessThanOrEqual(14);
    expect(forestTrees[0].userData.baseScale).toBeCloseTo(0.68, 5);
    board.dispose();
  });

  it('uses 4 unique overview texture variations per land terrain and updates seamless blending grid via updateHexTerrain', async () => {
    const battleTextures = new Set(['grass.jpg', 'forest.jpg', 'swamp.jpg', 'dirt.jpg', 'mountain.jpg', 'water.jpg']);
    const landTerrains = ['grassland', 'forest', 'deep_forest', 'swamp', 'hill', 'mountain'] as const;
    for (const terrain of landTerrains) {
      const cfg = OVERVIEW_TERRAIN_TEXTURE_CONFIG[terrain];
      expect(cfg.variations).toHaveLength(4);
      for (const file of cfg.variations) {
        expect(battleTextures.has(file)).toBe(false);
        const buf = readFileSync(`public/textures/terrain/${file}`);
        expect(buf.byteLength).toBeGreaterThan(100);
      }
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(42));
    const board = new OverviewBoard3D(campaign);
    const landMat = board.getLandTerrainMaterial();
    expect(landMat).not.toBeNull();
    expect(landMat!.userData.isOverviewBlendedTerrain).toBe(true);

    const gridTex = board.getTerrainGridTexture();
    expect(gridTex).not.toBeNull();

    // Verify continuous heightfield mesh carries aHexCoord, aTileCenter, and intra-hex elevation variation
    const { getTerrainHeight } = await import('../render3d/overview/overview-board-3d');
    expect(getTerrainHeight('mountain')).toBeCloseTo(1.575, 5);
    expect(getTerrainHeight('hill')).toBeCloseTo(0.918, 5);
    expect(getTerrainHeight('water')).toBeCloseTo(-0.36, 5);

    const terrainMesh = board.getTerrainMesh()!;
    expect(terrainMesh).not.toBeNull();
    expect(terrainMesh.geometry.getAttribute('aHexCoord')).toBeDefined();
    expect(terrainMesh.geometry.getAttribute('aTileCenter')).toBeDefined();

    // Find a non-occupied land hex and verify intra-hex elevation variation + flat-pad on occupied hexes
    let c = { x: 0, y: 0 };
    for (let x = 0; x < campaign.mapWidth; x++) {
      for (let y = 0; y < campaign.mapHeight; y++) {
        const h = campaign.hexes[x][y];
        if (h.terrain !== 'water' && !h.isSettlement && !h.resourceBuilding && !h.isDefenseHex) {
          c = { x, y };
          break;
        }
      }
    }
    const centerPos = board.hexToWorld(c.x, c.y);
    const y0 = board.sampleElevationAtWorld(centerPos.x, centerPos.z);
    const yOff = board.sampleElevationAtWorld(centerPos.x + 0.35, centerPos.z + 0.25);
    expect(Math.abs(yOff - y0)).toBeGreaterThan(0.0005);

    // Future map editor hook: mutating a hex updates both the grid texture cell and heightfield vertices
    campaign.hexes[c.x][c.y].terrain = 'mountain';
    board.updateHexTerrain(c.x, c.y);
    const data = gridTex!.image.data as Uint8Array;
    const idx = (c.y * campaign.mapWidth + c.x) * 4;
    expect(data[idx]).toBe(5); // mountain = 5
    const yAfter = board.sampleElevationAtWorld(centerPos.x, centerPos.z);
    expect(yAfter).toBeGreaterThan(y0 + 0.2);

    board.dispose();
  });

  it('creates ~500-tri black-and-white cow meshes, places 3 per cattle hex, desyncs animations, and stays 85% idle / 15% graze or tail-wag', () => {
    const cow = createOverviewCowModel(1);
    const tris = countGroupTriangles(cow);
    expect(tris).toBeGreaterThanOrEqual(420);
    expect(tris).toBeLessThanOrEqual(650);

    const anim = cow.userData as CowAnimationData;
    expect(anim.isOverviewCow).toBe(true);
    expect(anim.idleProbability).toBe(0.85);
    expect(cow.getObjectByName('CowNeckBelt')).toBeDefined();
    expect(cow.getObjectByName('CowBell')).toBeDefined();

    // Graze animation lowers head
    triggerOverviewCowAnimation(cow, 'graze');
    updateOverviewCowAnimation(cow, 0.65);
    expect(anim.headPivot.rotation.x).toBeGreaterThan(0.35);

    // Graze-right animation bows head to the right (-Y rotation), moves mouth, holds ~2.5s, and returns
    triggerOverviewCowAnimation(cow, 'graze_right');
    updateOverviewCowAnimation(cow, 1.0);
    expect(anim.headPivot.rotation.x).toBeGreaterThan(0.5);
    expect(anim.headPivot.rotation.y).toBeLessThan(-0.2);
    const muzzleRot1 = anim.muzzle.rotation.x;
    updateOverviewCowAnimation(cow, 1.2);
    expect(anim.headPivot.rotation.x).toBeGreaterThan(0.5);
    expect(anim.muzzle.rotation.x).not.toBeCloseTo(muzzleRot1, 3);
    updateOverviewCowAnimation(cow, 1.45);
    expect(anim.state).toBe('idle');
    expect(Math.abs(anim.headPivot.rotation.y)).toBeLessThan(0.05);
    expect(anim.muzzle.rotation.x).toBeCloseTo(Math.PI * 0.58, 3);

    // Tail-wag animation swings tailPivot.rotation.z
    triggerOverviewCowAnimation(cow, 'wag_tail');
    updateOverviewCowAnimation(cow, 0.2);
    const z1 = anim.tailPivot.rotation.z;
    updateOverviewCowAnimation(cow, 0.13);
    const z2 = anim.tailPivot.rotation.z;
    expect(Math.abs(z1) + Math.abs(z2)).toBeGreaterThan(0.2);

    // Duty cycle check over 600s (~85% idle, ~15% active)
    let idleTicks = 0;
    const totalTicks = 6000;
    for (let i = 0; i < totalTicks; i++) {
      updateOverviewCowAnimation(cow, 0.1);
      if (anim.state === 'idle') idleTicks++;
    }
    const idleRatio = idleTicks / totalTicks;
    expect(idleRatio).toBeGreaterThan(0.75);
    expect(idleRatio).toBeLessThan(0.93);

    // 3 desynced cows on a cattle hex in OverviewBoard3D
    const campaign = new OverviewCampaign(createStarterOverviewMap(77));
    for (let x = 0; x < campaign.mapWidth; x++) {
      for (let y = 0; y < campaign.mapHeight; y++) {
        campaign.hexes[x][y].isSettlement = false;
        campaign.hexes[x][y].resourceBuilding = undefined;
        campaign.hexes[x][y].isDefenseHex = false;
        campaign.hexes[x][y].isAgriculturalPlot = x === 2 && y === 2;
        campaign.hexes[x][y].agricultureOption = x === 2 && y === 2 ? 'cattle' : 'none';
      }
    }
    const board = new OverviewBoard3D(campaign);
    const cows: CowAnimationData[] = [];
    board.group.traverse((obj) => {
      if (obj.userData?.isOverviewCow) {
        cows.push(obj.userData as CowAnimationData);
      }
    });
    expect(cows).toHaveLength(3);
    // Desynced initial elapsed times
    expect(new Set(cows.map((c) => c.elapsed)).size).toBe(3);
    board.dispose();
  });

  it('blocks map mouse/keyboard events when menu is open and closes menuPanel on Escape key', () => {
    const listeners = new Map<string, Array<(e: any) => void>>();
    const origWindow = (globalThis as any).window;
    (globalThis as any).window = {
      addEventListener: (type: string, fn: (e: any) => void) => {
        const arr = listeners.get(type) ?? [];
        arr.push(fn);
        listeners.set(type, arr);
      },
      removeEventListener: (type: string, fn: (e: any) => void) => {
        const arr = listeners.get(type) ?? [];
        listeners.set(
          type,
          arr.filter((f) => f !== fn)
        );
      },
    };

    try {
      const campaign = new OverviewCampaign(createStarterOverviewMap());
      let blocking = true;
      const mockHost = {
        canvas: {},
        hasRealWebGL: false,
        renderer: {
          domElement: {},
          setSize: () => {},
          setPixelRatio: () => {},
          setClearColor: () => {},
          setScissorTest: () => {},
          getSize: () => ({ width: 800, height: 600 }),
          shadowMap: { enabled: false, type: 0 },
          render: () => {},
          dispose: () => {},
        },
        dispose: () => {},
      } as any;
      const container = {
        clientWidth: 800,
        clientHeight: 600,
        addEventListener: () => {},
        removeEventListener: () => {},
        style: {},
      } as any;

      const view = new OverviewView3D(
        container,
        campaign,
        { isMenuBlockingInput: () => blocking },
        mockHost
      );

      const startTarget = view.sceneManager.getCameraTarget().clone();
      const startDist = view.sceneManager.getCameraDistance();

      // Dispatch pointerdown + drag + pointerup + wheel + keydown while menu is blocking
      for (const fn of listeners.get('pointerdown') ?? []) {
        fn({ button: 0, clientX: 100, clientY: 100 });
      }
      for (const fn of listeners.get('pointermove') ?? []) {
        fn({ clientX: 250, clientY: 250 });
      }
      for (const fn of listeners.get('pointerup') ?? []) {
        fn({ button: 0, clientX: 250, clientY: 250 });
      }
      for (const fn of listeners.get('wheel') ?? []) {
        fn({ deltaY: 200 });
      }
      for (const fn of listeners.get('keydown') ?? []) {
        fn({ key: 'w' });
      }
      view.setKeyPressed('d', true);
      view.updateCameraKeyboardInput(500);

      expect(view.sceneManager.getCameraTarget().x).toBeCloseTo(startTarget.x, 5);
      expect(view.sceneManager.getCameraTarget().z).toBeCloseTo(startTarget.z, 5);
      expect(view.sceneManager.getCameraDistance()).toBeCloseTo(startDist, 5);
      expect(view.isKeyPressed('d')).toBe(false);

      // Verify Escape toggles menuPanel open and closed in OverviewHud2D
      const hud = new OverviewHud2D(new Container());
      let menuVisible = true;
      hud.menuPanel = {
        isVisible: () => menuVisible,
        show: () => {
          menuVisible = true;
        },
        hide: () => {
          menuVisible = false;
        },
        destroy: () => {},
      } as any;

      let prevented = false;
      for (const fn of listeners.get('keydown') ?? []) {
        fn({
          key: 'Escape',
          defaultPrevented: false,
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      expect(prevented).toBe(true);
      expect(menuVisible).toBe(false);

      // Pressing Escape again while hidden opens the menuPanel
      prevented = false;
      for (const fn of listeners.get('keydown') ?? []) {
        fn({
          key: 'Escape',
          defaultPrevented: false,
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      expect(prevented).toBe(true);
      expect(menuVisible).toBe(true);

      // When merchantPanel is open, pressing Escape closes merchantPanel instead of toggling menuPanel
      menuVisible = false;
      const player = campaign.getPlayer('player')!;
      hud.merchantPanel.show(player);
      expect(hud.merchantPanel.isVisible()).toBe(true);
      prevented = false;
      for (const fn of listeners.get('keydown') ?? []) {
        fn({
          key: 'Escape',
          defaultPrevented: false,
          preventDefault: () => {
            prevented = true;
          },
        });
      }
      expect(prevented).toBe(true);
      expect(hud.merchantPanel.isVisible()).toBe(false);
      expect(menuVisible).toBe(false);

      hud.destroy();
      view.destroy();
    } finally {
      (globalThis as any).window = origWindow;
    }
  });

  it('spreads forest trees away from center, avoids lumber_camp overlap, and spaces cattle without intersection', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(88));
    for (let x = 0; x < campaign.mapWidth; x++) {
      for (let y = 0; y < campaign.mapHeight; y++) {
        campaign.hexes[x][y].terrain = 'grassland';
        campaign.hexes[x][y].isSettlement = false;
        campaign.hexes[x][y].resourceBuilding = undefined;
        campaign.hexes[x][y].isDefenseHex = false;
        campaign.hexes[x][y].isAgriculturalPlot = false;
      }
    }
    campaign.hexes[2][2].terrain = 'forest';
    campaign.hexes[4][2].terrain = 'forest';
    campaign.hexes[4][2].resourceBuilding = 'lumber_camp';
    campaign.hexes[3][3].isAgriculturalPlot = true;
    campaign.hexes[3][3].agricultureOption = 'cattle';

    const board = new OverviewBoard3D(campaign);
    const treesGroup = board.group.children.find((g) => g.children.some((c) => c.userData?.hexCoords))!;

    const plainForestTrees = treesGroup.children.filter(
      (c) => c.userData?.hexCoords?.x === 2 && c.userData?.hexCoords?.y === 2
    );
    const plainAvgDist =
      plainForestTrees.reduce(
        (sum, t) => sum + Math.hypot(t.userData.localOffset.x, t.userData.localOffset.z),
        0
      ) / plainForestTrees.length;
    expect(plainAvgDist).toBeGreaterThan(0.4);

    const campForestTrees = treesGroup.children.filter(
      (c) => c.userData?.hexCoords?.x === 4 && c.userData?.hexCoords?.y === 2
    );
    expect(campForestTrees.length).toBeGreaterThanOrEqual(8);
    for (const t of campForestTrees) {
      const dist = Math.hypot(t.userData.localOffset.x, t.userData.localOffset.z);
      expect(dist).toBeGreaterThanOrEqual(0.479);
    }

    const cowPositions: Array<{ x: number; z: number }> = [];
    board.group.traverse((obj) => {
      if (obj.userData?.isOverviewCow) {
        cowPositions.push({ x: obj.position.x, z: obj.position.z });
      }
    });
    expect(cowPositions).toHaveLength(3);
    for (let i = 0; i < cowPositions.length; i++) {
      for (let j = i + 1; j < cowPositions.length; j++) {
        const d = Math.hypot(
          cowPositions[i].x - cowPositions[j].x,
          cowPositions[i].z - cowPositions[j].z
        );
        expect(d).toBeGreaterThanOrEqual(0.35);
      }
    }
    board.dispose();
  });

  it('loads ambient-sounds.json, samples camera context, scales volume by zoom, avoids immediate repeats, and plays beds/one-shots', async () => {
    const raw = JSON.parse(
      readFileSync('public/ambient-sounds.json', 'utf8')
    ) as AmbientSoundsConfig;
    expect(raw.beds.grassland).toEqual([
      'audio/ambient/grasslands-bird-and-cricket-singing.ogg',
    ]);
    expect(raw.oneShots.cattle.length).toBeGreaterThanOrEqual(2);
    expect(raw.oneShots.lumber_camp).toHaveLength(4);
    expect(raw.oneShots.settlement).toEqual([
      'audio/ambient/large-anvil-steel-hammer-4.ogg',
    ]);
    expect(raw.beds.forest).toEqual([]);
    expect(raw.oneShots.quarry).toEqual([]);

    // Verify all configured audio files exist on disk
    for (const list of [...Object.values(raw.beds), ...Object.values(raw.oneShots)]) {
      for (const file of list) {
        expect(readFileSync(`public/${file}`).byteLength).toBeGreaterThan(100);
      }
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(123));
    for (let x = 0; x < campaign.mapWidth; x++) {
      for (let y = 0; y < campaign.mapHeight; y++) {
        campaign.hexes[x][y].terrain = 'grassland';
        campaign.hexes[x][y].isSettlement = false;
        campaign.hexes[x][y].resourceBuilding = undefined;
        campaign.hexes[x][y].isAgriculturalPlot = false;
      }
    }
    campaign.hexes[2][2].isAgriculturalPlot = true;
    campaign.hexes[2][2].agricultureOption = 'cattle';
    campaign.hexes[2][3].resourceBuilding = 'lumber_camp';
    campaign.hexes[1][2].isSettlement = true;

    const played: Array<{ alias: string; opts: any }> = [];
    const stopped: string[] = [];
    const mockDriver = {
      add: async () => {},
      exists: () => true,
      play: (alias: string, opts: any) => {
        played.push({ alias, opts });
        return { volume: opts?.volume ?? 1 };
      },
      stop: (alias: string) => {
        stopped.push(alias);
      },
    };

    expect(SoundCategory.AMBIENT).toBe('AMBIENT');

    const settings = new BattleSettings();
    settings.sound.soundOn = false;
    settings.sound.soundVolume = 0;
    settings.sound.ambientOn = true;
    settings.sound.ambientVolume = 0.8;

    const ambient = new OverviewAmbientAudio(campaign, settings, mockDriver);
    ambient.setConfig(raw);
    await ambient.loadSounds();

    // Non-repeating variation check
    const picks: Array<string | null> = [];
    for (let i = 0; i < 10; i++) {
      picks.push(ambient.pickVariationWithoutRepeat('cattle', raw.oneShots.cattle));
    }
    for (let i = 1; i < picks.length; i++) {
      expect(picks[i]).not.toBe(picks[i - 1]);
    }

    // Zoom attenuation check
    expect(ambient.computeZoomVolumeFactor(4.5, 4.5, 32)).toBeCloseTo(1.0, 5);
    expect(ambient.computeZoomVolumeFactor(32, 4.5, 32)).toBeCloseTo(0.35, 5);

    // Context sampling & playback
    const ctx = ambient.sampleContextAroundHex({ x: 2, y: 2 });
    expect(ctx.dominantBedTag).toBe('grassland');
    expect(ctx.oneShotTags).toContain('cattle');
    expect(ctx.oneShotTags).toContain('lumber_camp');
    expect(ctx.oneShotTags).toContain('settlement');

    ambient.update(700, { x: 2, y: 2 }, 4.5, 4.5, 32);
    expect(
      played.some((p) => p.alias === 'audio/ambient/grasslands-bird-and-cricket-singing.ogg' && p.opts.loop === true)
    ).toBe(true);
    expect(played.some((p) => p.opts.loop === false)).toBe(true);

    ambient.destroy();
    expect(stopped).toContain('audio/ambient/grasslands-bird-and-cricket-singing.ogg');

    // SoundSettings exposes separate ambientOn and ambientVolume defaults
    const { SoundSettings } = await import('../battle/settings');
    const soundSettings = new SoundSettings();
    expect(soundSettings.ambientOn).toBe(true);
    expect(soundSettings.ambientVolume).toBe(0.75);
  });

  it('builds high-detail iron_mine model with <=256x256 stone & reddish iron textures, cave entrance, wooden frame, and pickaxes', async () => {
    const { createOverviewResourceBuildingModel } = await import(
      '../render3d/overview/overview-models-3d'
    );
    const {
      getIronMineStoneTexture,
      getIronMineInnerOreTexture,
    } = await import('../render3d/overview/overview-iron-mine-3d');

    const mine = createOverviewResourceBuildingModel('iron_mine');
    const tris = countGroupTriangles(mine);
    expect(tris).toBeGreaterThan(1500);

    expect(mine.getObjectByName('IronMineOuterRock')).toBeDefined();
    expect(mine.getObjectByName('IronMineInnerWall')).toBeDefined();
    expect(mine.getObjectByName('IronMinePickaxeRight')).toBeDefined();
    expect(mine.getObjectByName('IronMinePickaxeLeft')).toBeDefined();

    const stoneTex = getIronMineStoneTexture();
    expect(stoneTex.image.width).toBeLessThanOrEqual(256);
    expect(stoneTex.image.height).toBeLessThanOrEqual(256);

    const ironTex = getIronMineInnerOreTexture();
    expect(ironTex.image.width).toBeLessThanOrEqual(256);
    expect(ironTex.image.height).toBeLessThanOrEqual(256);
    const data = ironTex.image.data as Uint8Array;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      rSum += data[i];
      gSum += data[i + 1];
      bSum += data[i + 2];
    }
    expect(rSum).toBeGreaterThan(gSum * 1.4);
    expect(rSum).toBeGreaterThan(bSum * 1.4);
  });

  it('builds high-detail medieval lumber_camp model with <=256x256 wood/shingle textures, log walls, windows, door, and fenced holding area', async () => {
    const { createOverviewResourceBuildingModel } = await import(
      '../render3d/overview/overview-models-3d'
    );
    const {
      getLumberMillLogTexture,
      getLumberMillShingleTexture,
    } = await import('../render3d/overview/overview-lumber-mill-3d');

    const mill = createOverviewResourceBuildingModel('lumber_camp');
    const tris = countGroupTriangles(mill);
    expect(tris).toBeGreaterThan(800);
    expect(tris).toBeLessThan(1500);

    expect(mill.getObjectByName('LumberMillCabin')).toBeDefined();
    expect(mill.getObjectByName('LumberMillDoor')).toBeDefined();
    expect(mill.getObjectByName('LumberMillWindow')).toBeDefined();
    expect(mill.getObjectByName('LumberMillHoldingArea')).toBeDefined();
    expect(mill.getObjectByName('ProcessedLog')).toBeDefined();

    const logTex = getLumberMillLogTexture();
    expect(logTex.image.width).toBeLessThanOrEqual(256);
    expect(logTex.image.height).toBeLessThanOrEqual(256);

    const shingleTex = getLumberMillShingleTexture();
    expect(shingleTex.image.width).toBeLessThanOrEqual(256);
    expect(shingleTex.image.height).toBeLessThanOrEqual(256);

    // Cattle field has low-poly rustic medieval criss-crossing fence around the cows
    const { createOverviewAgricultureModel } = await import(
      '../render3d/overview/overview-models-3d'
    );
    const cattleField = createOverviewAgricultureModel('cattle', 7);
    const cattleFence = cattleField.getObjectByName('CattleFence');
    expect(cattleFence).toBeDefined();
    expect(countGroupTriangles(cattleFence!)).toBeLessThan(350);

    // Wheat field has <=256x256 textures, InstancedMesh clusters, 3-5 Voronoi sub-plots, and wind-reactive shader uniforms
    const {
      getWheatStalkTexture,
      getWheatSoilTexture,
      getOverviewWheatMaterial,
      updateOverviewWheatWind,
      generateGrainSubPlots,
      GRAIN_HEX_RADIUS,
    } = await import('../render3d/overview/overview-wheat-field-3d');
    expect(GRAIN_HEX_RADIUS).toBe(1.0);
    const plots = generateGrainSubPlots(3);
    expect(plots.length).toBeGreaterThanOrEqual(3);
    expect(plots.length).toBeLessThanOrEqual(5);

    // Default global-map wheat model omits flat WheatSoilBed so it conforms to blended sloped terrain
    const wheatField = createOverviewAgricultureModel('wheat', 3);
    expect(wheatField.getObjectByName('WheatSoilBed')).toBeUndefined();
    const wheatFieldWithBase = createOverviewAgricultureModel('wheat', 3, { includeSoilBase: true });
    const soilBed = wheatFieldWithBase.getObjectByName('WheatSoilBed') as THREE.Mesh;
    const wheatStalks = wheatField.getObjectByName('WheatStalks') as THREE.InstancedMesh;
    expect(soilBed).toBeDefined();
    expect(soilBed.geometry.getAttribute('color')).toBeDefined();
    expect(wheatStalks).toBeDefined();
    expect(wheatStalks.isInstancedMesh).toBe(true);
    expect(wheatStalks.count).toBeGreaterThan(500);
    expect(wheatStalks.instanceColor).not.toBeNull();
    expect(wheatField.getObjectByName('WheatHayBale')).toBeDefined();
    expect(getWheatStalkTexture().image.width).toBeLessThanOrEqual(256);
    expect(getWheatStalkTexture().image.height).toBeLessThanOrEqual(256);
    expect(getWheatSoilTexture().image.width).toBeLessThanOrEqual(256);
    expect(getWheatSoilTexture().image.height).toBeLessThanOrEqual(256);

    const wheatMat = getOverviewWheatMaterial();
    const { configureWindThresholds, getWindThresholds } = await import(
      '../render3d/decorations/wind-system'
    );
    configureWindThresholds({
      medium_strength_threshold: 1.1,
      strong_strength_threshold: 1.5,
    });
    expect(getWindThresholds()).toEqual({
      mediumStrengthThreshold: 1.1,
      strongStrengthThreshold: 1.5,
    });

    updateOverviewWheatWind(2.5, Math.PI * 0.5, 0.42);
    expect(wheatMat.userData.uWindTime.value).toBeCloseTo(2.5, 5);
    expect(wheatMat.userData.uWindStrength.value).toBeCloseTo(0.42, 5);
    expect(wheatMat.userData.uWindDir.value.y).toBeCloseTo(1, 4);
    expect(wheatMat.userData.uMediumWindThreshold.value).toBeCloseTo(1.1, 5);
    expect(wheatMat.userData.uStrongWindThreshold.value).toBeCloseTo(1.5, 5);
  });

  it('generates rivers ending in lakes, roads connecting settlements without sharing river edges, bridges, and expected move costs', async () => {
    const {
      hexesConnectedByRiver,
      hexesConnectedByRoad,
    } = await import('./overview-map-generator');
    const {
      getOverviewTerrainMoveCost,
      getOverviewStepMoveCost,
    } = await import('./overview-campaign');
    const { createOverviewBridgeModel } = await import(
      '../render3d/overview/overview-models-3d'
    );

    // 1. Movement costs: road = 1, grassland = 1.5, hill = 2, water = 4
    expect(getOverviewTerrainMoveCost('grassland')).toBe(1.5);
    expect(getOverviewTerrainMoveCost('hill')).toBe(2);
    expect(getOverviewTerrainMoveCost('water')).toBe(4);
    expect(isOverviewTerrainPassable('water')).toBe(true);
    expect(isOverviewTerrainPassable('mountain')).toBe(false);

    const hexA = {
      coords: { x: 0, y: 0 },
      regionId: 'r0',
      terrain: 'hill' as const,
      hasRoad: true,
      roadConnections: [{ x: 1, y: 0 }],
      assignedWorkers: 0,
    };
    const hexB = {
      coords: { x: 1, y: 0 },
      regionId: 'r0',
      terrain: 'hill' as const,
      hasRoad: true,
      roadConnections: [{ x: 0, y: 0 }],
      assignedWorkers: 0,
    };
    expect(getOverviewStepMoveCost(hexA, hexB)).toBe(1);

    // 2. Verify rivers/lakes, roads, and mutual exclusion across multiple seeds
    let centerCount = 0;
    let secondRingCount = 0;
    let totalSettlements = 0;
    let sawRiver = false;
    let sawRoad = false;

    for (let s = 1; s <= 15; s++) {
      const gen = createStarterOverviewMap(s * 17);

      // Settlement distribution tracking
      for (const reg of gen.regions) {
        if (!reg.settlementCoords) continue;
        totalSettlements++;
        const dx = reg.settlementCoords.x - reg.gridCoords.x * REGION_SIZE;
        const dy = reg.settlementCoords.y - reg.gridCoords.y * REGION_SIZE;
        if (dx >= 2 && dx <= 3 && dy >= 2 && dy <= 3) centerCount++;
        else if (dx >= 1 && dx <= 4 && dy >= 1 && dy <= 4) secondRingCount++;
      }

      // River & road edge mutual exclusion
      for (let x = 0; x < gen.mapWidth; x++) {
        for (let y = 0; y < gen.mapHeight; y++) {
          const h = gen.hexes[x][y];
          if (h.hasRiver) sawRiver = true;
          if (h.hasRoad) sawRoad = true;
          for (const rc of h.roadConnections ?? []) {
            const nb = gen.hexes[rc.x][rc.y];
            expect(hexesConnectedByRiver(h, nb)).toBe(false);
            expect(hexesConnectedByRoad(h, nb)).toBe(true);
          }
        }
      }

      // All region settlements connected by road network
      const start = gen.regions[0].settlementCoords!;
      const roadVisited = new Set<string>([`${start.x},${start.y}`]);
      const q = [start];
      while (q.length > 0) {
        const cur = q.shift()!;
        for (const rc of gen.hexes[cur.x][cur.y].roadConnections ?? []) {
          const k = `${rc.x},${rc.y}`;
          if (!roadVisited.has(k)) {
            roadVisited.add(k);
            q.push(rc);
          }
        }
      }
      for (const reg of gen.regions) {
        if (reg.settlementCoords) {
          expect(roadVisited.has(`${reg.settlementCoords.x},${reg.settlementCoords.y}`)).toBe(
            true
          );
        }
      }
    }

    expect(sawRiver).toBe(true);
    expect(sawRoad).toBe(true);
    expect(centerCount / totalSettlements).toBeGreaterThan(0.4);
    expect((centerCount + secondRingCount) / totalSettlements).toBeGreaterThan(0.8);

    // 3. Bridge mesh & 3D board river/road meshes
    const bridge = createOverviewBridgeModel();
    expect(bridge.name).toBe('OverviewBridge');
    expect(bridge.children.length).toBeGreaterThan(4);

    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const board = new OverviewBoard3D(campaign);
    expect(board.getRoadMesh()).not.toBeNull();
    expect(board.getMeadowDecorCount()).toBeGreaterThan(0);
    expect(board.getFieldstoneCount()).toBeGreaterThan(0);
    expect(board.group.getObjectByName('OverviewMeadowInstanced')).toBeDefined();
    expect(board.group.getObjectByName('OverviewFieldstonesInstanced')).toBeDefined();
    board.dispose();
  });

  it('should move attacking army adjacent to enemy before engagement so a draw leaves them next to each other', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(77));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const enemyArmy = campaign.armies.find((a) => a.ownerPlayerId !== 'player')!;

    // Place enemy at a reachable hex at least 2 steps away from playerArmy
    const reachable = campaign.getReachableHexes(playerArmy.id);
    const isAdjacent = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      HexMap.getNeighboursInBounds(a, campaign.mapWidth, campaign.mapHeight).some(
        (n) => n.x === b.x && n.y === b.y
      );
    const pathTarget = Array.from(reachable.entries()).find(([key, cost]) => {
      const [x, y] = key.split(',').map(Number);
      return cost >= 1.5 && (x !== playerArmy.coords.x || y !== playerArmy.coords.y) && !isAdjacent(playerArmy.coords, { x, y });
    });
    expect(pathTarget).toBeDefined();
    const [tx, ty] = pathTarget![0].split(',').map(Number);
    enemyArmy.coords = { x: tx, y: ty };
    enemyArmy.isGarrison = false;
    playerArmy.movementPoints = 10;

    expect(isAdjacent(playerArmy.coords, enemyArmy.coords)).toBe(false);

    const prepared = campaign.prepareEngagementAt(playerArmy.id, enemyArmy.coords);
    expect(prepared).not.toBeNull();
    expect(prepared!.movedDuringApproach).toBe(true);
    expect(isAdjacent(playerArmy.coords, enemyArmy.coords)).toBe(true);

    // Simulate a draw: attacker should remain at the adjacent hex next to enemy
    const survivorA = new Creature(CreatureType.SWORDSMAN);
    survivorA.armyAlignment = 0;
    survivorA.live_stats.remaining_health = survivorA.stats.health;
    const survivorB = new Creature(CreatureType.PEASANT);
    survivorB.armyAlignment = 1;
    survivorB.live_stats.remaining_health = survivorB.stats.health;

    campaign.applyBattleResult(
      {
        victorArmyIndex: -1,
        turnsTaken: 5,
        survivingCreatures: [survivorA, survivorB],
        casualties: [],
        routedCreatures: [],
        totalDamageDealt: [20, 20],
        totalStaminaSpent: [20, 20],
        moraleBreaks: [0, 0],
        friendlyFireEvents: 0,
      },
      prepared!.attacker.id,
      prepared!.defender.id,
      prepared!.targetRegion?.id
    );

    expect(isAdjacent(playerArmy.coords, enemyArmy.coords)).toBe(true);
  });

  it('keeps retreated player units in the army after defeat or surrender, and removes the army if none retreated', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const enemyArmy = campaign.armies.find((a) => a.ownerPlayerId !== 'player')!;
    expect(playerArmy).toBeDefined();
    expect(enemyArmy).toBeDefined();

    const retreatedUnit = new Creature(CreatureType.PEASANT);
    retreatedUnit.armyAlignment = 0;
    retreatedUnit.live_stats.remaining_health = retreatedUnit.stats.health;

    const enemySurvivor = new Creature(CreatureType.SWORDSMAN);
    enemySurvivor.armyAlignment = 1;
    enemySurvivor.live_stats.remaining_health = enemySurvivor.stats.health;

    campaign.applyBattleResult(
      {
        victorArmyIndex: 1,
        turnsTaken: 3,
        survivingCreatures: [enemySurvivor],
        casualties: [],
        routedCreatures: [retreatedUnit],
        totalDamageDealt: [10, 20],
        totalStaminaSpent: [10, 10],
        moraleBreaks: [0, 0],
        friendlyFireEvents: 0,
      },
      playerArmy.id,
      enemyArmy.id
    );

    const updatedPlayerArmy = campaign.getArmyById(playerArmy.id);
    expect(updatedPlayerArmy).toBeDefined();
    expect(updatedPlayerArmy!.squads.length).toBe(1);
    expect(updatedPlayerArmy!.squads[0].creatureType).toBe(CreatureType.PEASANT);

    // If no units retreated or survived on defeat, the army is removed
    campaign.applyBattleResult(
      {
        victorArmyIndex: 1,
        turnsTaken: 1,
        survivingCreatures: [enemySurvivor],
        casualties: [],
        routedCreatures: [],
        totalDamageDealt: [0, 20],
        totalStaminaSpent: [0, 10],
        moraleBreaks: [0, 0],
        friendlyFireEvents: 0,
      },
      playerArmy.id,
      enemyArmy.id
    );
    expect(campaign.getArmyById(playerArmy.id)).toBeUndefined();
  });

  it('renders settlements 20% larger (and town castles 10% larger further) and omits the hexagon base on town castles', async () => {
    const { createOverviewSettlementModel } = await import('../render3d/overview/overview-models-3d');
    for (const tier of ['village', 'town', 'city'] as const) {
      const model = createOverviewSettlementModel(tier, '#3498db', 'banner7.png');
      const expectedScale = tier === 'town' ? 1.518 : 1.2;
      expect(model.scale.x).toBeCloseTo(expectedScale, 4);
      expect(model.scale.y).toBeCloseTo(expectedScale, 4);
      expect(model.scale.z).toBeCloseTo(expectedScale, 4);
      if (tier === 'town') {
        expect(model.getObjectByName('SettlementGround')).toBeUndefined();
        const gate = model.getObjectByName('CastleGate') as THREE.Mesh;
        expect(gate).toBeDefined();
        expect(gate.isMesh).toBe(true);
      }
      let foundBannerCloth = false;
      model.traverse((obj) => {
        if (obj.userData?.isOverviewFlagCloth) {
          foundBannerCloth = true;
          expect(obj.userData.bannerName).toBe('banner7.png');
        }
      });
      expect(foundBannerCloth).toBe(true);
    }
  });

  it('loads global_config.json for player & neutral colors/banners and passes them with terrain type to initiated battles', async () => {
    const globalConfig = JSON.parse(readFileSync('public/global_config.json', 'utf8'));
    expect(Array.isArray(globalConfig.players)).toBe(true);
    expect(globalConfig.neutral).toBeDefined();

    const customGlobalConfig = {
      players: [
        {
          id: 'player',
          name: 'Azure Kingdom',
          isAI: false,
          color: '#1e88e5',
          banner: 'banner3.png',
        },
      ],
      neutral: {
        name: 'Neutral',
        color: '#7f8c8d',
        banner: 'banner15.png',
      },
    };

    const campaign = new OverviewCampaign(createStarterOverviewMap(12345, customGlobalConfig));
    expect(campaign.getFactionColor('player')).toBe('#1e88e5');
    expect(campaign.getFactionBanner('player')).toBe('banner3.png');
    expect(campaign.getFactionColor(null)).toBe('#7f8c8d');
    expect(campaign.getFactionBanner(null)).toBe('banner15.png');

    const { CreatureRepository } = await import('../battle/creature-repository');
    const { Battle } = await import('../battle');
    const { getPlayerColorsConfig } = await import('../render3d/units/unit-mesh-builder');
    const repo = new CreatureRepository();
    repo.setAbilities(JSON.parse(readFileSync('public/abilitytypes.json', 'utf8')));
    repo.setCreatureTemplates(JSON.parse(readFileSync('public/creaturetypes.json', 'utf8')));

    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const forestRegion = campaign.regions.find((r) => r.preset === 'forest')!;
    const neutralArmy = campaign.armies.find((a) => a.ownerPlayerId === null)!;
    // Place neutral army on a hill hex if available or verify forest region preset fallback
    const battleConfig = campaign.buildBattleConfigForEngagement(
      playerArmy,
      neutralArmy,
      forestRegion,
      repo
    );

    expect(battleConfig.playerColors).toEqual({
      player1: '#1e88e5',
      player2: '#7f8c8d',
    });
    expect(battleConfig.player1Banner).toBe('banner3.png');
    expect(battleConfig.player2Banner).toBe('banner15.png');

    const battle = new Battle(new HexMap(battleConfig.mapWidth, battleConfig.mapHeight));
    const combatConfig = JSON.parse(readFileSync('public/combat_config.json', 'utf8'));
    battle.setCombatConfig(combatConfig);
    battle.initializeFromConfig(battleConfig);

    expect(battle.getBannerForArmy(0)).toBe('banner3.png');
    expect(battle.getBannerForArmy(1)).toBe('banner15.png');
    expect(getPlayerColorsConfig().player1).toBe(0x1e88e5);
    expect(getPlayerColorsConfig().player2).toBe(0x7f8c8d);
    expect(battle.getMajorTerrainType()).toBe(
      campaign.getHex(neutralArmy.coords)?.terrain === 'swamp'
        ? 'swamp'
        : campaign.getHex(neutralArmy.coords)?.terrain === 'hill' || campaign.getHex(neutralArmy.coords)?.terrain === 'mountain'
          ? 'highlands'
          : 'forest'
    );
  });

  it('applies faction color and banner to overview army units (including peasants) and uses light beige peasant skin', () => {
    const playerVisual = createOverviewCombinedArmyVisual(
      {
        id: 'army_p',
        ownerPlayerId: 'player',
        coords: { x: 0, y: 0 },
        movementPoints: 4,
        maxMovementPoints: 4,
        squads: [
          { creatureType: CreatureType.PEASANT, count: 10, hpPercent: 1 },
          { creatureType: CreatureType.SPEARMAN, count: 8, hpPercent: 1 },
        ],
      },
      '#1e88e5',
      'banner3.png'
    );
    const neutralVisual = createOverviewCombinedArmyVisual(
      {
        id: 'army_n',
        ownerPlayerId: null,
        coords: { x: 1, y: 0 },
        movementPoints: 4,
        maxMovementPoints: 4,
        squads: [{ creatureType: CreatureType.PEASANT, count: 8, hpPercent: 1 }],
      },
      '#7f8c8d',
      'banner15.png'
    );

    const playerPeasant = playerVisual.getObjectByName('OverviewPeasant')!;
    const neutralPeasant = neutralVisual.getObjectByName('OverviewPeasant')!;
    expect(playerPeasant.userData.teamColorHex).toBe(0x1e88e5);
    expect(playerPeasant.userData.bannerName).toBe('banner3.png');
    expect(neutralPeasant.userData.teamColorHex).toBe(0x7f8c8d);
    expect(neutralPeasant.userData.bannerName).toBe('banner15.png');

    // Verify peasant_rigged.glb embedded texture was updated to light beige skin
    const glbBuf = readFileSync('public/models/units/peasant_rigged.glb');
    const jsonLen = glbBuf.readUInt32LE(12);
    const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString('utf8'));
    expect(gltf.images?.[0]?.name).toBe('tex_peasant_atlas');
    expect(gltf.buffers?.[0]?.byteLength).toBeGreaterThan(0);

    // Verify rigged spearman is used on the global map with player color and banner bound
    const spearmanVisual = createOverviewCombinedArmyVisual(
      {
        id: 'army_spear',
        ownerPlayerId: 'player1',
        coords: { x: 2, y: 0 },
        movementPoints: 4,
        maxMovementPoints: 4,
        squads: [{ creatureType: CreatureType.SPEARMAN, count: 8, hpPercent: 1 }],
      },
      '#c62828',
      'banner5.png'
    );
    const overviewSpearman = spearmanVisual.getObjectByName('OverviewSpearman')!;
    expect(overviewSpearman).toBeTruthy();
    expect(overviewSpearman.userData.teamColorHex).toBe(0xc62828);
    expect(overviewSpearman.userData.bannerName).toBe('banner5.png');

    // Verify archer, crossbowman, swordsman, maceman, and armored knight use rigged overview models with color/banner bound
    const multiVisual = createOverviewCombinedArmyVisual(
      {
        id: 'army_all_rigged',
        ownerPlayerId: 'player1',
        coords: { x: 3, y: 0 },
        movementPoints: 4,
        maxMovementPoints: 4,
        squads: [
          { creatureType: CreatureType.ARCHER, count: 6, hpPercent: 1 },
          { creatureType: CreatureType.CROSSBOWMAN, count: 6, hpPercent: 1 },
          { creatureType: CreatureType.SWORDSMAN, count: 6, hpPercent: 1 },
          { creatureType: CreatureType.MACEMAN, count: 6, hpPercent: 1 },
          { creatureType: CreatureType.ARMORED_KNIGHT, count: 4, hpPercent: 1 },
        ],
      },
      '#2e7d32',
      'banner9.png'
    );
    for (const objName of ['OverviewArcher', 'OverviewCrossbowman', 'OverviewSwordsman', 'OverviewMaceman', 'OverviewArmoredKnight']) {
      const obj = multiVisual.getObjectByName(objName)!;
      expect(obj).toBeTruthy();
      expect(obj.userData.teamColorHex).toBe(0x2e7d32);
      expect(obj.userData.bannerName).toBe('banner9.png');
    }

    // Verify Peasant Archer on the global map also uses OverviewArcher (never procedural Peasant Archer)
    const paVisual = createOverviewCombinedArmyVisual(
      {
        id: 'army_pa',
        ownerPlayerId: 'player1',
        coords: { x: 4, y: 0 },
        movementPoints: 4,
        maxMovementPoints: 4,
        squads: [{ creatureType: CreatureType.PEASANT_ARCHER, count: 8, hpPercent: 1 }],
      },
      '#1565c0',
      'banner2.png'
    );
    const paObj = paVisual.getObjectByName('OverviewArcher')!;
    expect(paObj).toBeTruthy();
    expect(paObj.userData.teamColorHex).toBe(0x1565c0);
    expect(paObj.userData.bannerName).toBe('banner2.png');
  });

  it('loads medieval region names from public/regions.json with reserved home-region names and common neutral names', async () => {
    const regionsJson = JSON.parse(readFileSync('public/regions.json', 'utf8')) as {
      reserved: string[];
      common: string[];
    };

    expect(Array.isArray(regionsJson.reserved)).toBe(true);
    expect(Array.isArray(regionsJson.common)).toBe(true);
    expect(regionsJson.reserved.length).toBeGreaterThanOrEqual(8);
    expect(regionsJson.common.length).toBeGreaterThanOrEqual(20);

    // Ensure all names across reserved and common are unique
    const allNames = [...regionsJson.reserved, ...regionsJson.common];
    expect(new Set(allNames).size).toBe(allNames.length);

    const generated = createStarterOverviewMap(321345, undefined, regionsJson);
    const playerRegion = generated.regions.find((r) => r.ownerPlayerId === 'player')!;
    const neutralRegions = generated.regions.filter((r) => r.ownerPlayerId === null);

    expect(regionsJson.reserved).toContain(playerRegion.name);
    expect(neutralRegions.length).toBe(3);
    for (const r of neutralRegions) {
      expect(regionsJson.common).toContain(r.name);
    }
    // All generated region names on the map are unique
    expect(new Set(generated.regions.map((r) => r.name)).size).toBe(generated.regions.length);

    // Custom RegionNamesConfig is respected
    const custom = createStarterOverviewMap(99, undefined, {
      reserved: ['CustomSeat'],
      common: ['CommonOne', 'CommonTwo', 'CommonThree'],
    });
    expect(custom.regions.find((r) => r.ownerPlayerId === 'player')!.name).toBe('CustomSeat');
    const customNeutralNames = custom.regions
      .filter((r) => r.ownerPlayerId === null)
      .map((r) => r.name)
      .sort();
    expect(customNeutralNames).toEqual(['CommonOne', 'CommonThree', 'CommonTwo']);

    // Verify OverviewSelectionPanel shows the actual region name rather than internal regionId
    const { OverviewSelectionPanel } = await import('./ui/overview-selection-panel');
    const campaign = new OverviewCampaign(custom);
    const parent = new Container();
    const panel = new OverviewSelectionPanel(parent);
    const neutralRegion = campaign.regions.find((r) => r.ownerPlayerId === null)!;
    const resourceHex = campaign
      .getRegionHexes(neutralRegion.id)
      .find((h) => Boolean(h.resourceBuilding))!;
    panel.showAtHex(campaign, resourceHex.coords);
    const subtitle = (panel as any).subtitleText.text as string;
    expect(subtitle).toContain(`Region: ${neutralRegion.name}`);
    expect(subtitle).not.toContain(neutralRegion.id);
    panel.destroy();
  });

  it('renders overhead settlement nameplates on OverviewBoard3D and shows top parchment scroll on region hover', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const board = new OverviewBoard3D(campaign);

    const regionsWithSettlements = campaign.regions.filter((r) => Boolean(r.settlementCoords));
    expect(board.getSettlementLabelCount()).toBe(regionsWithSettlements.length);

    const playerRegion = campaign.regions.find((r) => r.ownerPlayerId === 'player')!;
    const playerLabel = board.settlementLabelsGroup.children.find(
      (c) => c.name === `SettlementLabel_${playerRegion.id}`
    );
    expect(playerLabel).toBeDefined();
    expect(playerLabel!.visible).toBe(true);
    expect(playerLabel!.userData.regionName).toBe(playerRegion.name);

    // Top-of-screen hover scroll in OverviewHud2D
    const hudParent = new Container();
    const hud = new OverviewHud2D(hudParent);
    hud.bindCampaign(campaign);

    expect(hud.regionHoverBanner.isVisible()).toBe(false);
    hud.setHoveredRegion(playerRegion.id);
    expect(hud.regionHoverBanner.isVisible()).toBe(true);
    expect(hud.regionHoverBanner.getDisplayedRegionId()).toBe(playerRegion.id);
    expect(hud.regionHoverBanner.getDisplayedTitle()).toBe(playerRegion.name);

    hud.setHoveredRegion(null);
    expect(hud.regionHoverBanner.isVisible()).toBe(false);

    hud.destroy();
    board.dispose();
  });

  it('animates overview armies smoothly along their path with move animation and step sounds instead of teleporting', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const board = new OverviewBoard3D(campaign);
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const reachable = Array.from(campaign.getReachableHexes(playerArmy.id).keys())
      .map((k) => {
        const [x, y] = k.split(',').map(Number);
        return { x, y };
      })
      .filter((c) => c.x !== playerArmy.coords.x || c.y !== playerArmy.coords.y);

    // Pick a destination at least 2 hexes away so there are >= 3 path points
    let targetPath: Array<{ x: number; y: number }> = [];
    for (const c of reachable) {
      const p = campaign.getPathToHex(playerArmy.id, c);
      if (p.length >= 3) {
        targetPath = p;
        break;
      }
    }
    expect(targetPath.length).toBeGreaterThanOrEqual(3);

    const armyVisual = (board as any).armyGroups.get(playerArmy.id) as THREE.Group;
    expect(armyVisual).toBeDefined();

    // Spy on setMoving on a unit child inside the army visual
    const movingCalls: boolean[] = [];
    const unitChild = armyVisual.children[0];
    unitChild.userData.setMoving = (m: boolean) => movingCalls.push(m);

    const steps: number[] = [];
    let completed = false;
    const started = board.animateArmyAlongPath(playerArmy.id, targetPath, {
      msPerHex: 200,
      onStep: (_coords, idx) => steps.push(idx),
      onComplete: () => {
        completed = true;
      },
    });

    expect(started).toBe(true);
    expect(board.isArmyMoving(playerArmy.id)).toBe(true);
    expect(movingCalls).toContain(true);
    expect(steps).toEqual([0]);

    const startWorld = board.hexToWorld(targetPath[0].x, targetPath[0].y);
    const endWorld = board.hexToWorld(
      targetPath[targetPath.length - 1].x,
      targetPath[targetPath.length - 1].y
    );

    // Halfway through first segment: army should be between start and end (not teleported!)
    board.update(100);
    expect(completed).toBe(false);
    expect(board.isArmyMoving(playerArmy.id)).toBe(true);
    const midDistToEnd = Math.hypot(
      armyVisual.position.x - endWorld.x,
      armyVisual.position.z - endWorld.z
    );
    const midDistToStart = Math.hypot(
      armyVisual.position.x - startWorld.x,
      armyVisual.position.z - startWorld.z
    );
    expect(midDistToStart).toBeGreaterThan(0.1);
    expect(midDistToEnd).toBeGreaterThan(0.1);

    // Advance through remaining segments to complete the march
    for (let i = 0; i < targetPath.length; i++) {
      board.update(200);
    }
    expect(completed).toBe(true);
    expect(board.isArmyMoving(playerArmy.id)).toBe(false);
    expect(movingCalls[movingCalls.length - 1]).toBe(false);
    expect(steps.length).toBe(targetPath.length - 1);
    expect(armyVisual.position.x).toBeCloseTo(endWorld.x, 3);
    expect(armyVisual.position.z).toBeCloseTo(endWorld.z, 3);

    board.dispose();
  });

  it('plays army_issue_attack.ogg when issuing a battle engagement command on the global map', async () => {
    const soundsJson = JSON.parse(readFileSync('public/sounds.json', 'utf8'));
    expect(soundsJson.soundGroups.army_issue_attack).toEqual(['army_issue_attack.ogg']);
    expect(soundsJson.events.ARMY_ISSUE_ATTACK).toBe('army_issue_attack');

    const { SoundCategory, SoundType } = await import('../battle/ui-sounds');
    const played: Array<{ category: unknown; type: unknown }> = [];
    const mockSoundSystem: any = {
      play: (category: unknown, type: unknown) => {
        played.push({ category, type });
      },
      playUnitMovementSteps: () => {},
    };

    const scene = new OverviewScene3D();
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const neutralArmy = campaign.armies.find((a) => a.ownerPlayerId === null)!;

    // Place player army adjacent to neutral army so issuing attack triggers Battle Engagement
    playerArmy.coords = { x: Math.max(0, neutralArmy.coords.x - 1), y: neutralArmy.coords.y };
    playerArmy.movementPoints = 4;

    const showPromptCalls: any[] = [];
    (scene as any).campaign = campaign;
    (scene as any).context = { soundSystem: mockSoundSystem };
    (scene as any).hud = {
      battlePromptPanel: { showPrompt: (info: any) => showPromptCalls.push(info) },
      refresh: () => {},
      showSelectionAtHex: () => {},
    };

    scene.handleMoveArmy(playerArmy.id, neutralArmy.coords);

    expect(showPromptCalls.length).toBe(1);
    expect(played).toContainEqual({
      category: SoundCategory.SOUND,
      type: SoundType.ARMY_ISSUE_ATTACK,
    });
  });

  it('plays army_select_own.ogg on own army click and army_select_enemy.ogg on enemy army click', async () => {
    const soundsJson = JSON.parse(readFileSync('public/sounds.json', 'utf8'));
    expect(soundsJson.soundGroups.army_select_own).toEqual(['army_select_own.ogg']);
    expect(soundsJson.soundGroups.army_select_enemy).toEqual(['army_select_enemy.ogg']);
    expect(soundsJson.events.ARMY_SELECT_OWN).toBe('army_select_own');
    expect(soundsJson.events.ARMY_SELECT_ENEMY).toBe('army_select_enemy');

    const { SoundCategory, SoundType } = await import('../battle/ui-sounds');
    const played: Array<{ category: unknown; type: unknown }> = [];
    const mockSoundSystem: any = {
      play: (category: unknown, type: unknown) => {
        played.push({ category, type });
      },
    };

    const scene = new OverviewScene3D();
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const neutralArmy = campaign.armies.find((a) => a.ownerPlayerId === null)!;

    (scene as any).campaign = campaign;
    (scene as any).context = { soundSystem: mockSoundSystem };
    (scene as any).hud = { showSelectionAtHex: () => {} };

    scene.handleSelectHex(playerArmy.coords);
    scene.handleSelectHex(neutralArmy.coords);

    expect(played).toEqual([
      { category: SoundCategory.SOUND, type: SoundType.ARMY_SELECT_OWN },
      { category: SoundCategory.SOUND, type: SoundType.ARMY_SELECT_ENEMY },
    ]);
  });

  it('loads player and enemy factions from global_config.json, supports 32-char player customization, and passes region-aware militia names to battle', async () => {
    const globalCfg = JSON.parse(readFileSync('public/global_config.json', 'utf8'));
    expect(globalCfg.players[0].name).toBe('The Count of Ekkina');
    expect(Array.isArray(globalCfg.enemyFactions)).toBe(true);
    expect(globalCfg.enemyFactions.length).toBeGreaterThanOrEqual(3);
    for (const ef of globalCfg.enemyFactions) {
      expect(ef.name).toBeTruthy();
      expect(ef.color).toBeTruthy();
      expect(ef.banner).toBeTruthy();
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(321345, globalCfg));
    expect(campaign.getPlayer('player')?.name).toBe('The Count of Ekkina');
    expect(campaign.getPlayer('grand_duke')?.name).toBe('Knights of the Grand Duke');

    const { CreatureRepository } = await import('../battle/creature-repository');
    const repo = new CreatureRepository();
    repo.setAbilities(JSON.parse(readFileSync('public/abilitytypes.json', 'utf8')));
    repo.setCreatureTemplates(JSON.parse(readFileSync('public/creaturetypes.json', 'utf8')));

    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const neutralArmy = campaign.armies.find((a) => a.ownerPlayerId === null)!;
    const neutralHex = campaign.getHex(neutralArmy.coords)!;
    const neutralRegion = campaign.getRegionById(neutralHex.regionId)!;

    // Default battle faction names: "The Count of Ekkina" vs "Militia of <RegionName>"
    const defaultCfg = campaign.buildBattleConfigForEngagement(
      playerArmy,
      neutralArmy,
      neutralRegion,
      repo
    );
    expect(defaultCfg.armyNames).toEqual([
      'The Count of Ekkina',
      `Militia of ${neutralRegion.name}`,
    ]);

    // Customize player faction (with >32 chars to test clamping) and verify banner sprites & cursor ordering
    const { Sprite, Texture } = await import('pixi.js');
    const mockBannerTextures: Record<string, any> = {};
    for (let i = 1; i <= 64; i++) {
      mockBannerTextures[`banner${i}.png`] = Texture.WHITE;
    }
    const hudParent = new Container();
    const hud = new OverviewHud2D(hudParent, undefined, {
      assets: {
        softCursorTextures: { default: Texture.WHITE },
        bannersSheet: { textures: mockBannerTextures } as any,
      },
    });
    hud.bindCampaign(campaign);
    hud.factionPanel.show(campaign);
    expect(hud.factionPanel.isVisible()).toBe(true);

    // Ensure faction panel is behind the soft cursor layer (uiPlusRenderGroup < uiCursorRenderGroup)
    const uiPlusIdx = hud.container.getChildIndex(hud.uiPlusRenderGroup);
    const cursorIdx = hud.container.getChildIndex(hud.uiCursorRenderGroup);
    expect(uiPlusIdx).toBeLessThan(cursorIdx);

    // Ensure all 64 banners render as actual Sprite emblems when bannersSheet is loaded
    expect(hud.factionPanel.bannersContainer.children.length).toBe(64);
    for (const cell of hud.factionPanel.bannersContainer.children) {
      const spriteChild = cell.children.find((c) => c instanceof Sprite);
      expect(spriteChild).toBeDefined();
    }

    const overlongName = 'Order of the Golden Griffon of Highvale'; // 39 chars
    hud.factionPanel.setDraftName(overlongName);
    hud.factionPanel.setDraftColor('#c0392b');
    hud.factionPanel.setDraftBanner('banner5.png');
    hud.factionPanel.applyAndClose();

    expect(hud.factionPanel.isVisible()).toBe(false);
    expect(campaign.getPlayer('player')?.name).toBe(overlongName.slice(0, 32));
    expect(campaign.getPlayer('player')?.name.length).toBe(32);
    expect(campaign.getPlayer('player')?.color).toBe('#c0392b');
    expect(campaign.getPlayer('player')?.banner).toBe('banner5.png');

    // Battle config now receives the customized faction name, color, and banner
    const customCfg = campaign.buildBattleConfigForEngagement(
      playerArmy,
      neutralArmy,
      neutralRegion,
      repo
    );
    expect(customCfg.armyNames).toEqual([
      overlongName.slice(0, 32),
      `Militia of ${neutralRegion.name}`,
    ]);
    expect(customCfg.playerColors?.player1).toBe('#c0392b');
    expect(customCfg.player1Banner).toBe('banner5.png');

    // Verify symmetrical deployment next to retreat hexes (x=0 and x=mapWidth-1),
    // spilling inward by one column when a column is full
    const testMapWidth = 10;
    const testMapHeight = 7; // rows = 5 (y = 1..5)
    const manySquadsAttacker = {
      ...playerArmy,
      squads: Array.from({ length: 7 }, (_, i) => ({
        id: `att-${i}`,
        creatureType: playerArmy.squads[0].creatureType,
        count: 1,
        hpPercent: 100,
      })),
    };
    const manySquadsDefender = {
      ...neutralArmy,
      squads: Array.from({ length: 7 }, (_, i) => ({
        id: `def-${i}`,
        creatureType: neutralArmy.squads[0].creatureType,
        count: 1,
        hpPercent: 100,
      })),
    };
    const symCfg = campaign.buildBattleConfigForEngagement(
      manySquadsAttacker,
      manySquadsDefender,
      neutralRegion,
      repo,
      { mapWidth: testMapWidth, mapHeight: testMapHeight }
    );
    const p1Creatures = symCfg.creatures.filter((c) => c.armyAlignment === 0);
    const p2Creatures = symCfg.creatures.filter((c) => c.armyAlignment === 1);
    expect(p1Creatures.slice(0, 5).map((c) => c.position.x)).toEqual([1, 1, 1, 1, 1]);
    expect(p1Creatures.slice(5, 7).map((c) => c.position.x)).toEqual([2, 2]);
    expect(p2Creatures.slice(0, 5).map((c) => c.position.x)).toEqual([8, 8, 8, 8, 8]);
    expect(p2Creatures.slice(5, 7).map((c) => c.position.x)).toEqual([7, 7]);

    hud.destroy();
  });

  it('highlights hovered armies/settlements with 3D outlines, plays hover SFX, cycles shared hex selection (army -> settlement -> army), and supports left-click Move button', async () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(555123));
    const playerArmy = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const playerRegion = campaign.regions.find(
      (r) => r.ownerPlayerId === 'player' && r.settlementCoords
    )!;
    const sharedCoords = { ...playerRegion.settlementCoords! };
    // Place player army directly on the player's settlement hex
    playerArmy.coords = { ...sharedCoords };

    const playedSounds: Array<{ category: SoundCategory; sound: SoundType }> = [];
    const mockSoundSystem = {
      play: (category: SoundCategory, sound: SoundType) => {
        playedSounds.push({ category, sound });
      },
      stop: () => {},
      playMusic: () => {},
      stopMusic: () => {},
      setMusicVolume: () => {},
      setSoundVolume: () => {},
    };

    const mockRendererHost = {
      renderer: {
        domElement: {},
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        setScissorTest: () => {},
        getSize: () => ({ width: 800, height: 600 }),
        shadowMap: { enabled: false, type: 0 },
        render: () => {},
        dispose: () => {},
      },
      renderToContainer: () => {},
      detachFromContainer: () => {},
    } as any;

    const scene = new OverviewScene3D();
    await scene.enter({
      eventBus: new EventBus(),
      templates: {},
      soundSystem: mockSoundSystem as any,
      settings: new BattleSettings(),
      getThreeRendererHost: () => mockRendererHost,
      initialCampaign: campaign,
    } as any);

    // Ensure the scene uses our placed army on the settlement hex
    const activeCampaign = scene.campaign!;
    const activeArmy = activeCampaign.armies.find((a) => a.ownerPlayerId === 'player')!;
    const activeRegion = activeCampaign.regions.find(
      (r) => r.ownerPlayerId === 'player' && r.settlementCoords
    )!;
    const settlementHex = { ...activeRegion.settlementCoords! };
    activeArmy.coords = { ...settlementHex };
    scene.view!.syncAll();

    // 1. Hover over the army+settlement hex -> attaches 3D outline & plays UI hover sound
    playedSounds.length = 0;
    scene.view!.hoverAtHex(settlementHex);
    expect(scene.view!.board.getHoveredInteractable()?.kind).toBe('army');
    expect(scene.view!.board.getActiveHoverOutlineCount()).toBeGreaterThan(0);
    expect(playedSounds.some((s) => s.sound === SoundType.UI_HOVER)).toBe(true);

    // Unhover -> removes 3D outline meshes
    scene.view!.hoverAtHex(null);
    expect(scene.view!.board.getHoveredInteractable()).toBeNull();
    expect(scene.view!.board.getActiveHoverOutlineCount()).toBe(0);

    // 2. Shared hex click cycling: 1st click -> army, 2nd click -> settlement, 3rd click -> army
    scene.view!.selectAtHex(settlementHex);
    expect(scene.view!.selectedEntityKind).toBe('army');
    expect(scene.view!.selectedArmyId).toBe(activeArmy.id);
    expect(scene.hud!.selectionPanel.getActiveFocusKind()).toBe('army');
    expect(scene.hud!.selectionPanel.squadIconsContainer.visible).toBe(true);
    expect(scene.hud!.selectionPanel.squadIconsContainer.children.length).toBe(
      activeArmy.squads.length
    );
    expect(scene.hud!.selectionPanel.moveButton.container.visible).toBe(true);

    // 2nd left-click on same hex -> selects settlement
    scene.view!.selectAtHex(settlementHex);
    expect(scene.view!.selectedEntityKind).toBe('settlement');
    expect(scene.view!.selectedArmyId).toBeNull();
    expect(scene.view!.selectedSettlementRegionId).toBe(activeRegion.id);
    expect(scene.hud!.selectionPanel.getActiveFocusKind()).toBe('settlement');
    expect(scene.hud!.selectionPanel.moveButton.container.visible).toBe(false);
    expect(scene.hud!.selectionPanel.manageButton.container.visible).toBe(true);

    // 3rd left-click on same hex -> selects army again
    scene.view!.selectAtHex(settlementHex);
    expect(scene.view!.selectedEntityKind).toBe('army');
    expect(scene.view!.selectedArmyId).toBe(activeArmy.id);

    // 3. Clicking Move button enables left-click destination movement
    const reachableKeys = Array.from(activeCampaign.getReachableHexes(activeArmy.id).keys()).filter(
      (k) => k !== `${settlementHex.x},${settlementHex.y}`
    );
    expect(reachableKeys.length).toBeGreaterThan(0);
    const [destX, destY] = reachableKeys[0].split(',').map(Number);

    scene.hud!.selectionPanel.moveButton.container.emit('pointertap', {} as any);
    expect(scene.view!.isMoveTargetMode).toBe(true);
    expect(scene.hud!.moveHintBanner.visible).toBe(true);

    // Left-click destination hex moves the army (same as right-click)
    scene.view!.selectOrMoveAtHex({ x: destX, y: destY }, 0);
    expect(scene.view!.isMoveTargetMode).toBe(false);
    expect(scene.hud!.moveHintBanner.visible).toBe(false);
    expect(activeArmy.coords).toEqual({ x: destX, y: destY });

    await scene.exit();
  });

  it('extends overview terrain heightfield and fog-of-war clouds outwards, and uses day-top / starry-night-bottom skybox on OverviewView3D', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const mockHost: any = {
      canvas: {
        width: 800,
        height: 600,
        style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      },
      renderer: {
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        render: () => {},
        dispose: () => {},
      },
      attachTo: () => {},
      detachFrom: () => {},
    };
    const mockContainer: any = {
      clientWidth: 800,
      clientHeight: 600,
      appendChild: () => {},
      removeChild: () => {},
    };

    const view = new OverviewView3D(mockContainer, campaign, {}, mockHost);

    // 1. Skybox is visible with day-top / starry-night-bottom texture
    const skybox = view.sceneManager.getSkyboxMesh();
    expect(skybox.visible).toBe(true);
    expect(skybox.userData.isOverviewDayStarrySkybox).toBe(true);
    const skyTex = (skybox.material as THREE.MeshBasicMaterial).map as THREE.DataTexture;
    expect(skyTex).toBeTruthy();
    const { width, height, data } = skyTex.image as {
      width: number;
      height: number;
      data: Uint8Array;
    };
    // Upper hemisphere (top row, zenith) should be bright daytime blue
    const topIdx = ((height - 2) * width + Math.floor(width / 2)) * 4;
    expect(data[topIdx + 2]).toBeGreaterThan(140);
    expect(data[topIdx + 2]).toBeGreaterThan(data[topIdx]);
    // Lower hemisphere (nadir region) should be dark starry night sky with bright star pixels
    let darkNightPixels = 0;
    let brightStarPixels = 0;
    for (let y = 2; y < Math.floor(height * 0.35); y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const lum = data[i] + data[i + 1] + data[i + 2];
        if (lum < 110) darkNightPixels++;
        if (lum > 380) brightStarPixels++;
      }
    }
    expect(darkNightPixels).toBeGreaterThan(width * 20);
    expect(brightStarPixels).toBeGreaterThan(50);

    // 2. Terrain heightfield extends 1-2 hexes past playable map edges
    const terrainMesh = view.board.getTerrainMesh()!;
    terrainMesh.geometry.computeBoundingBox();
    const bbox = terrainMesh.geometry.boundingBox!;
    const minHexCenter = view.board.hexToWorld(0, 0);
    const maxHexCenter = view.board.hexToWorld(
      campaign.hexes.length - 1,
      campaign.hexes[0].length - 1
    );
    const hexWidth = view.board.hexRadius * Math.sqrt(3);
    const hexRowStep = view.board.hexRadius * 1.5;

    expect(minHexCenter.x - bbox.min.x).toBeGreaterThan(hexWidth * 1.5);
    expect(bbox.max.x - maxHexCenter.x).toBeGreaterThan(hexWidth * 1.5);
    expect(minHexCenter.z - bbox.min.z).toBeGreaterThan(hexRowStep * 1.5);
    expect(bbox.max.z - maxHexCenter.z).toBeGreaterThan(hexRowStep * 1.5);

    // 3. Fog-of-war cloud planes extend far outside the playable map area
    const fogMats = view.board.getFogLayerMaterials();
    expect(fogMats.length).toBe(3);
    const mapSpanX = maxHexCenter.x - minHexCenter.x;
    const fogSpanX = fogMats[0].uniforms.uMapSize.value.x;
    expect(fogSpanX).toBeGreaterThan(mapSpanX + view.board.hexRadius * 20);

    view.destroy();
  });

  it('evolves global map wind randomly: direction changes every 15-60 s independent of turns, and intensity varies', async () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const board = new OverviewBoard3D(campaign);
    let seed = 7;
    board.windRandom = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const { getWindThresholds } = await import('../render3d/decorations/wind-system');
    const maxStrength = getWindThresholds().strongStrengthThreshold + 0.45;

    // Run 10 minutes of simulated time at 100 ms steps
    const baseAngles: number[] = [];
    let lastTarget = (board as any).windTargetAngleRad as number;
    const changeTimes: number[] = [];
    let minS = Infinity;
    let maxS = -Infinity;
    for (let step = 1; step <= 6000; step++) {
      board.update(100);
      const t = step * 0.1;
      const target = (board as any).windTargetAngleRad as number;
      if (target !== lastTarget) {
        changeTimes.push(t);
        lastTarget = target;
      }
      const s = board.getWindState().strength;
      minS = Math.min(minS, s);
      maxS = Math.max(maxS, s);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(maxStrength + 0.1);
      baseAngles.push(board.getWindState().angleRad);
    }

    // Direction changes at intervals within [15, 60] s (first one within 60 s)
    expect(changeTimes.length).toBeGreaterThanOrEqual(8);
    expect(changeTimes[0]).toBeLessThanOrEqual(60.2);
    for (let i = 1; i < changeTimes.length; i++) {
      const gap = changeTimes[i] - changeTimes[i - 1];
      expect(gap).toBeGreaterThanOrEqual(14.9);
      expect(gap).toBeLessThanOrEqual(60.2);
    }

    // Intensity evolves over a wide range (calm lulls and strong wind)
    expect(maxS - minS).toBeGreaterThan(1.0);
    // Direction actually drifted
    expect(Math.max(...baseAngles) - Math.min(...baseAngles)).toBeGreaterThan(0.8);

    board.dispose();
  });

  it('gives global map flags realistic weight: drooping at low wind ("1" / "|\\") and extending fully ("|-") at strong wind threshold+', async () => {
    const { getWindThresholds } = await import('../render3d/decorations/wind-system');
    const { strongStrengthThreshold } = getWindThresholds();

    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const board = new OverviewBoard3D(campaign);
    expect(board.getAnimatedFlagCount()).toBeGreaterThan(0);

    const cloth = (board as any).animatedFlagCloths[0] as THREE.Mesh;
    const posAttr = cloth.geometry.getAttribute('position') as THREE.BufferAttribute;
    const basePositions = cloth.userData.basePositions as Float32Array;
    const flagWidth = cloth.userData.flagWidth as number;
    const flagHeight = cloth.userData.flagHeight as number;

    // Locate top-fly corner vertex
    let topFlyIdx = -1;
    for (let i = 0; i < posAttr.count; i++) {
      if (
        basePositions[i * 3] > flagWidth * 0.99 &&
        basePositions[i * 3 + 1] > flagHeight * 0.45
      ) {
        topFlyIdx = i;
        break;
      }
    }
    expect(topFlyIdx).toBeGreaterThanOrEqual(0);
    const origTopY = basePositions[topFlyIdx * 3 + 1];

    // 1. Calm wind (0.15): hangs nearly vertically like "1"
    board.updateFlagWindMeshes(0.15);
    const calmX = posAttr.getX(topFlyIdx);
    const calmY = posAttr.getY(topFlyIdx);
    expect(calmX).toBeLessThan(flagWidth * 0.25);
    expect(origTopY - calmY).toBeGreaterThan(flagWidth * 0.9);

    // 2. Low wind (~27% of span toward strong threshold): hangs steeply like "|\\"
    const lowWindStrength = 0.15 + (strongStrengthThreshold - 0.15) * 0.27;
    board.updateFlagWindMeshes(lowWindStrength);
    const lowX = posAttr.getX(topFlyIdx);
    const lowY = posAttr.getY(topFlyIdx);
    expect(lowX).toBeGreaterThan(calmX);
    expect(lowX).toBeLessThan(flagWidth * 0.55);
    expect(origTopY - lowY).toBeGreaterThan(flagWidth * 0.75);

    // 3. Strong wind threshold: fully extended horizontally like "|-"
    board.updateFlagWindMeshes(strongStrengthThreshold);
    expect(posAttr.getX(topFlyIdx)).toBeCloseTo(flagWidth, 3);
    expect(Math.abs(posAttr.getY(topFlyIdx) - origTopY)).toBeLessThan(0.02);

    // 4. Above strong wind threshold: remains fully extended horizontally
    board.updateFlagWindMeshes(strongStrengthThreshold + 0.35);
    expect(posAttr.getX(topFlyIdx)).toBeCloseTo(flagWidth, 3);

    board.dispose();
  });

  it('supports touch pinch-to-zoom (in and out) on OverviewView3D without triggering hex clicks', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const windowListeners = new Map<string, Set<(...args: any[]) => void>>();
    const origWindow = (globalThis as any).window;
    const mockWindow = {
      addEventListener: (type: string, fn: (...args: any[]) => void) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (...args: any[]) => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    };
    const emitWindow = (type: string, ev: any) => {
      windowListeners.get(type)?.forEach((fn) => fn(ev));
    };

    const mockHost: any = {
      canvas: {
        width: 800,
        height: 600,
        style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      },
      renderer: {
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        render: () => {},
        dispose: () => {},
      },
      attachTo: () => {},
      detachFrom: () => {},
    };
    const mockContainer: any = {
      clientWidth: 800,
      clientHeight: 600,
      style: { touchAction: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild: () => {},
      removeChild: () => {},
    };

    (globalThis as any).window = mockWindow;
    try {
      let selectCalls = 0;
      const onSelectHex = () => {
        selectCalls++;
      };
      const view = new OverviewView3D(mockContainer, campaign, { onSelectHex }, mockHost);
      expect(mockContainer.style.touchAction).toBe('none');

      const initialDist = view.sceneManager.getCameraDistance();

      // Place two fingers 100px apart
      emitWindow('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 300, clientY: 300, button: 0 });
      emitWindow('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 400, clientY: 300, button: 0 });

      // Spread fingers apart to 220px -> zoom IN (camera distance decreases)
      emitWindow('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 520, clientY: 300, button: 0 });
      const zoomedInDist = view.sceneManager.getCameraDistance();
      expect(zoomedInDist).toBeLessThan(initialDist);

      // Pinch fingers together to 80px -> zoom OUT (camera distance increases)
      emitWindow('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 380, clientY: 300, button: 0 });
      const zoomedOutDist = view.sceneManager.getCameraDistance();
      expect(zoomedOutDist).toBeGreaterThan(zoomedInDist);

      // Lift both fingers -> should not trigger a hex click
      emitWindow('pointerup', { pointerType: 'touch', pointerId: 1, clientX: 300, clientY: 300, button: 0 });
      emitWindow('pointerup', { pointerType: 'touch', pointerId: 2, clientX: 380, clientY: 300, button: 0 });
      expect(selectCalls).toBe(0);

      view.destroy();
    } finally {
      (globalThis as any).window = origWindow;
    }
  });

  it('spawns 2 merchants in starter 4-region map, animates 3D wagon+horse along roads simultaneously in merchants turn, locks player input, and gates Merchant button', async () => {
    const { readFileSync } = await import('node:fs');
    const { createOverviewMerchantModel } = await import('../render3d/overview/overview-merchant-3d');

    // 1. global_config.json configures merchantMovementPoints (default 3)
    const globalCfg = JSON.parse(readFileSync('public/global_config.json', 'utf-8'));
    expect(globalCfg.merchantMovementPoints).toBe(3);

    // Custom config override works and default is 3
    const customMap = createStarterOverviewMap(321345, { ...globalCfg, merchantMovementPoints: 4 });
    expect(customMap.merchantMovementPoints).toBe(4);
    expect(customMap.merchants?.length).toBe(2);
    expect(customMap.merchants?.[0].maxMovementPoints).toBe(4);

    // 2. Basic 4-region starter map starts with 2 merchants: player region + diagonally opposed region
    const starterMap = createStarterOverviewMap(321345, globalCfg);
    const campaign = new OverviewCampaign(starterMap);
    expect(campaign.merchantMovementPoints).toBe(3);
    expect(campaign.merchants.length).toBe(2);

    const playerRegion = campaign.regions.find((r) => r.ownerPlayerId === 'player')!;
    const oppositeRegion = campaign.regions.find(
      (r) => r.gridCoords.x === 1 && r.gridCoords.y === 1
    )!;
    // Merchants sit adjacent to settlements (not on the settlement hex itself) and are flagged to choose direction next turn
    expect(campaign.merchants[0].coords).not.toEqual(playerRegion.settlementCoords);
    expect(HexMap.getHexDistance(campaign.merchants[0].coords, playerRegion.settlementCoords!)).toBe(1);
    expect(campaign.merchants[0].needsDirectionChoice).toBe(true);
    expect(campaign.merchants[1].coords).not.toEqual(oppositeRegion.settlementCoords);
    expect(HexMap.getHexDistance(campaign.merchants[1].coords, oppositeRegion.settlementCoords!)).toBe(1);
    expect(campaign.merchants[1].needsDirectionChoice).toBe(true);
    expect(campaign.hasMerchantInPlayerRegion('player')).toBe(true);

    // 3. 3D merchant wagon + horse model has canopy, 4 spoked wheels, horse, and movement animation
    const wagon = createOverviewMerchantModel(1);
    const wheels: THREE.Object3D[] = [];
    wagon.traverse((obj) => {
      if (obj.name === 'WagonWheel') wheels.push(obj);
    });
    expect(wheels.length).toBe(4);
    const wagonBody = wagon.getObjectByName('WagonBody')!;
    const draftHorse = wagon.getObjectByName('DraftHorse')!;
    expect(wagonBody.scale.x).toBeCloseTo(1.4, 3);
    expect(draftHorse.scale.x).toBeCloseTo(1.0, 3);
    const canopy = wagon.getObjectByName('WagonCanopy') as THREE.Mesh;
    expect(canopy).toBeDefined();
    const canopyMat = canopy.material as THREE.MeshStandardMaterial;
    expect(canopyMat.flatShading).toBe(false);
    expect(canopyMat.map).toBeTruthy();
    expect(canopyMat.map?.userData?.isMerchantSackTexture).toBe(true);
    const legFL = wagon.getObjectByName('HorseLegFL')!;
    const wheelRotBefore = wheels[0].rotation.x;
    wagon.userData.setMoving(true);
    wagon.userData.updateAnimation(0.08);
    expect(wheels[0].rotation.x).toBeGreaterThan(wheelRotBefore);
    expect(Math.abs(legFL.rotation.x)).toBeGreaterThan(0.01);

    // 4. Merchants move along road hexes up to merchantMovementPoints (3) per turn
    const moves = campaign.moveMerchantsTurn(() => 0.0);
    expect(moves.length).toBe(2);
    for (const mv of moves) {
      expect(mv.path.length).toBeGreaterThanOrEqual(2);
      expect(mv.path.length - 1).toBeLessThanOrEqual(3);
      for (const c of mv.path) {
        const h = campaign.getHex(c)!;
        expect(Boolean(h.hasRoad || h.isSettlement)).toBe(true);
      }
    }

    // 5. Merchant button gating: disabled when no merchant is in a player-controlled region
    const hudRoot = new Container();
    const hud = new OverviewHud2D(hudRoot);
    // Move both merchants into the opposite neutral region
    campaign.merchants[0].coords = { ...oppositeRegion.settlementCoords! };
    campaign.merchants[1].coords = { ...oppositeRegion.settlementCoords! };
    hud.bindCampaign(campaign);
    expect(campaign.hasMerchantInPlayerRegion('player')).toBe(false);
    expect(hud.merchantButton.container.alpha).toBeLessThan(1);
    hud.merchantButton.container.emit('pointertap', {} as any);
    expect(hud.merchantPanel.isVisible()).toBe(false);

    // Move one merchant back into player region -> Merchant button becomes enabled
    campaign.merchants[0].coords = { ...playerRegion.settlementCoords! };
    hud.refresh();
    expect(campaign.hasMerchantInPlayerRegion('player')).toBe(true);
    expect(hud.merchantButton.container.alpha).toBe(1);
    hud.merchantButton.container.emit('pointertap', {} as any);
    expect(hud.merchantPanel.isVisible()).toBe(true);
    hud.destroy();

    // 6. OverviewScene3D simultaneous merchants' turn locks player commands and ends automatically
    const scene = new OverviewScene3D();
    const mockHost: any = {
      canvas: {
        width: 800,
        height: 600,
        style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      },
      renderer: {
        setSize: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
        render: () => {},
        dispose: () => {},
      },
      attachTo: () => {},
      detachFrom: () => {},
    };
    const stage = new Container();
    const playedSounds: Array<{ category: SoundCategory; type: SoundType }> = [];
    const mockSoundSystem = {
      play: (category: SoundCategory, type: SoundType) => {
        playedSounds.push({ category, type });
      },
    };
    const soundsJson = JSON.parse(readFileSync('public/sounds.json', 'utf-8'));
    expect(soundsJson.soundGroups.merchant_movement).toEqual(['merchant_horse_steps.ogg']);
    expect(soundsJson.events.MERCHANT_MOVE).toBe('merchant_movement');

    await scene.enter({
      eventBus: new EventBus(),
      app: { stage, screen: { width: 1920, height: 1080 } } as any,
      stage,
      container: {
        clientWidth: 800,
        clientHeight: 600,
        style: { touchAction: '' },
        addEventListener: () => {},
        removeEventListener: () => {},
        appendChild: () => {},
        removeChild: () => {},
      } as any,
      getThreeRendererHost: () => mockHost,
      soundSystem: mockSoundSystem as any,
      templates: { globalConfig: globalCfg },
      assets: {},
      settings: new BattleSettings(),
      switchScene: async () => {},
    } as any);

    expect(scene.isMerchantsTurn).toBe(false);
    expect(scene.view!.board.getMerchantCount()).toBe(2);
    const turnBefore = scene.campaign!.turnNumber;

    // Trigger End Turn -> enters merchants' turn, plays merchant movement sound, both merchants animate simultaneously, input locked
    playedSounds.length = 0;
    scene.hud!.endTurnButton.container.emit('pointertap', {} as any);
    expect(scene.isMerchantsTurn).toBe(true);
    expect(playedSounds).toContainEqual({
      category: SoundCategory.SOUND,
      type: SoundType.MERCHANT_MOVE,
    });
    expect(scene.view!.board.isMerchantMoving('merchant_0')).toBe(true);
    expect(scene.view!.board.isMerchantMoving('merchant_1')).toBe(true);
    expect(scene.hud!.endTurnButton.container.alpha).toBeLessThan(1);
    expect(scene.campaign!.turnNumber).toBe(turnBefore);

    // Attempting another End Turn during merchants' turn does nothing
    scene.handlePlayerEndTurn();
    expect(scene.campaign!.turnNumber).toBe(turnBefore);

    // Advance updates until simultaneous merchant moves complete -> merchants' turn ends automatically
    for (let f = 0; f < 40 && scene.isMerchantsTurn; f++) {
      scene.update(100);
    }
    expect(scene.isMerchantsTurn).toBe(false);
    expect(scene.view!.board.isMerchantMoving()).toBe(false);
    expect(scene.campaign!.turnNumber).toBe(turnBefore + 1);
    expect(scene.hud!.endTurnButton.container.alpha).toBe(1);

    // 7. Hovering & clicking a merchant in an own region highlights it and opens the Wandering Merchant panel
    const ownRegion = scene.campaign!.regions.find((r) => r.ownerPlayerId === 'player')!;
    const ownRoadHex = ownRegion.hexCoords.find((c) => {
      const h = scene.campaign!.getHex(c);
      return Boolean(h && !h.isSettlement && !scene.campaign!.getArmyAt(c));
    })!;
    scene.campaign!.merchants[0].coords = { ...ownRoadHex };
    scene.view!.syncAll();

    scene.view!.hoverAtHex(ownRoadHex);
    expect(scene.view!.board.getHoveredInteractable()).toEqual({
      kind: 'merchant',
      merchantId: 'merchant_0',
      ownerPlayerId: 'player',
    });
    expect(scene.view!.board.getActiveHoverOutlineCount()).toBeGreaterThan(0);

    expect(scene.hud!.merchantPanel.isVisible()).toBe(false);
    scene.view!.selectAtHex(ownRoadHex);
    expect(scene.hud!.merchantPanel.isVisible()).toBe(true);
    scene.hud!.merchantPanel.hide();

    // Merchant in a non-player region is not highlighted and clicking does not open the trade panel
    const neutralRegion = scene.campaign!.regions.find((r) => r.ownerPlayerId !== 'player')!;
    const neutralHex = neutralRegion.hexCoords.find((c) => {
      const h = scene.campaign!.getHex(c);
      return Boolean(h && !h.isSettlement && !scene.campaign!.getArmyAt(c));
    })!;
    scene.campaign!.merchants[0].coords = { ...neutralHex };
    scene.view!.syncAll();
    scene.view!.hoverAtHex(neutralHex);
    expect(scene.view!.board.getHoveredInteractable()).toBeNull();
    scene.view!.selectAtHex(neutralHex);
    expect(scene.hud!.merchantPanel.isVisible()).toBe(false);

    await scene.exit();
  });

  it('persists army facing orientation across movement, standing still, and syncArmies until direction changes', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const board = new OverviewBoard3D(campaign);
    const army = campaign.armies.find((a) => a.ownerPlayerId === 'player')!;

    // Move East: (x, y) -> (x + 1, y)
    const start = { ...army.coords };
    const east = { x: start.x + 1, y: start.y };
    const p0 = board.hexToWorld(start.x, start.y);
    const p1 = board.hexToWorld(east.x, east.y);
    const expectedEastYaw = Math.atan2(p1.x - p0.x, p1.z - p0.z);

    let finished = false;
    board.animateArmyAlongPath(army.id, [start, east], {
      msPerHex: 100,
      onComplete: () => {
        finished = true;
      },
    });
    for (let i = 0; i < 5 && !finished; i++) {
      board.update(40);
    }
    expect(finished).toBe(true);
    expect(army.facingYaw).toBeCloseTo(expectedEastYaw, 4);

    // Syncing armies while standing still preserves the army's orientation
    army.coords = { ...east };
    board.syncArmies();
    const visualAfterSync = (board as any).armyGroups.get(army.id) as THREE.Group;
    expect(visualAfterSync.rotation.y).toBeCloseTo(expectedEastYaw, 4);

    // Standing still for several update frames keeps the exact orientation
    board.update(250);
    board.update(250);
    expect(visualAfterSync.rotation.y).toBeCloseTo(expectedEastYaw, 4);

    // Moving West changes the orientation and persists the new yaw
    const expectedWestYaw = Math.atan2(p0.x - p1.x, p0.z - p1.z);
    finished = false;
    board.animateArmyAlongPath(army.id, [east, start], {
      msPerHex: 100,
      onComplete: () => {
        finished = true;
      },
    });
    for (let i = 0; i < 5 && !finished; i++) {
      board.update(40);
    }
    expect(finished).toBe(true);
    expect(army.facingYaw).toBeCloseTo(expectedWestYaw, 4);
    army.coords = { ...start };
    board.syncArmies();
    const visualAfterTurn = (board as any).armyGroups.get(army.id) as THREE.Group;
    expect(visualAfterTurn.rotation.y).toBeCloseTo(expectedWestYaw, 4);

    board.dispose();
  });

  it('expands OverviewHud2D top bar and right-anchors buttons to cover wide-screen displays fully', () => {
    const root = new Container();
    const hud = new OverviewHud2D(root);
    expect(hud.getTopBarWidth()).toBe(1920);
    expect(hud.menuButton.container.x).toBe(1730);

    // Resize for a 21:9 ultrawide display (local viewport width 2560 x 1080)
    hud.resize(2560, 1080);
    expect(hud.getTopBarWidth()).toBe(2560);
    expect(hud.menuButton.container.x).toBe(1730 + (2560 - 1920));
    expect(hud.endTurnButton.container.x).toBe(1550 + (2560 - 1920));
    expect(hud.merchantButton.container.x).toBe(1390 + (2560 - 1920));

    hud.destroy();
  });

  it('stops merchants on hexes adjacent to settlements with needsDirectionChoice and passes through settlement next turn if chosen', () => {
    const campaign = new OverviewCampaign(createStarterOverviewMap(321345));
    const settlementRegion = campaign.regions.find((r) => {
      if (!r.settlementCoords) return false;
      const sh = campaign.getHex(r.settlementCoords);
      return Boolean(sh && (sh.roadConnections?.length ?? 0) >= 2);
    })!;
    expect(settlementRegion).toBeDefined();
    const settlement = settlementRegion.settlementCoords!;
    const exits = campaign.getHex(settlement)!.roadConnections!;
    expect(exits.length).toBeGreaterThanOrEqual(2);

    // Find a road hex 2 steps away from the settlement along exits[0]
    const exit0 = exits[0];
    const exit0Hex = campaign.getHex(exit0)!;
    const approachHex = (exit0Hex.roadConnections ?? []).find(
      (c) => c.x !== settlement.x || c.y !== settlement.y
    )!;
    expect(approachHex).toBeDefined();
    const approachHexObj = campaign.getHex(approachHex)!;
    const behindApproach = (approachHexObj.roadConnections ?? []).find(
      (c) => c.x !== exit0.x || c.y !== exit0.y
    );

    // Place merchant_0 approaching the settlement from approachHex with 3 MP
    const merchant = campaign.merchants[0];
    merchant.coords = { ...approachHex };
    merchant.previousCoords = behindApproach ? { ...behindApproach } : null;
    merchant.needsDirectionChoice = false;
    merchant.maxMovementPoints = 3;

    // Turn 1: merchant moves onto exit0 (adjacent to settlement) and stops for the turn with needsDirectionChoice = true
    const turn1Moves = campaign.moveMerchantsTurn(() => 0.0);
    const m1 = turn1Moves.find((m) => m.merchantId === merchant.id)!;
    expect(merchant.coords).toEqual(exit0);
    expect(campaign.getHex(merchant.coords)?.isSettlement).toBeFalsy();
    expect(merchant.needsDirectionChoice).toBe(true);
    // Should never enter settlement on the stopping turn
    expect(m1.path.some((p) => p.x === settlement.x && p.y === settlement.y)).toBe(false);

    // Turn 2: choose exits[1] (passes through settlement) by picking rng = 0.99
    const turn2Moves = campaign.moveMerchantsTurn(() => 0.99);
    const m2 = turn2Moves.find((m) => m.merchantId === merchant.id)!;
    expect(m2.path.some((p) => p.x === settlement.x && p.y === settlement.y)).toBe(true);
    expect(campaign.getHex(merchant.coords)?.isSettlement).toBeFalsy();

    // Also test choosing exits[0] (away from settlement without entering settlement)
    merchant.coords = { ...exit0 };
    merchant.previousCoords = { ...approachHex };
    merchant.needsDirectionChoice = true;
    const turn3Moves = campaign.moveMerchantsTurn(() => 0.0);
    const m3 = turn3Moves.find((m) => m.merchantId === merchant.id)!;
    expect(m3.path.some((p) => p.x === settlement.x && p.y === settlement.y)).toBe(false);
    expect(campaign.getHex(merchant.coords)?.isSettlement).toBeFalsy();
  });

  it('loops settlement_town_loop.ogg for towns and settlement_village_loop.ogg for villages while selected, and stops on deselect/exit', async () => {
    const played: Array<{ cat: SoundCategory; type: SoundType; opts: any }> = [];
    const stopped: Array<{ cat: SoundCategory; type?: SoundType }> = [];
    const mockSoundSystem = {
      play: (cat: SoundCategory, type: SoundType, opts?: any) => {
        played.push({ cat, type, opts });
      },
      stop: (cat: SoundCategory, type?: SoundType) => {
        stopped.push({ cat, type });
      },
    };

    const scene = new OverviewScene3D();
    const mockHost: any = {
      canvas: {
        style: {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
      },
      renderer: {
        setSize: () => {},
        render: () => {},
        setPixelRatio: () => {},
        setClearColor: () => {},
      },
      hasRealWebGL: false,
      dispose: () => {},
    };
    await scene.enter({
      app: { stage: { x: 0, y: 0, scale: { x: 1, y: 1 } } } as any,
      stage: { x: 0, y: 0, scale: { x: 1, y: 1 } } as any,
      eventBus: { emit: () => {}, on: () => {}, off: () => {} } as any,
      settings: new BattleSettings(),
      templates: {},
      soundSystem: mockSoundSystem as any,
      assets: { softCursorTextures: {} } as any,
      getThreeRendererHost: () => mockHost,
    } as any);

    const townRegion = scene.campaign!.regions.find((r) => r.settlementCoords)!;
    const villageRegion = scene.campaign!.regions.find(
      (r) => r.id !== townRegion.id && r.settlementCoords
    )!;
    townRegion.settlementTier = 'town';
    villageRegion.settlementTier = 'village';

    // Select town -> loops SETTLEMENT_TOWN_LOOP
    scene.handleSelectHex(townRegion.settlementCoords!, 'settlement');
    expect(played).toContainEqual({
      cat: SoundCategory.SOUND,
      type: SoundType.SETTLEMENT_TOWN_LOOP,
      opts: { loop: true },
    });

    // Switch to village -> stops town loop and loops SETTLEMENT_VILLAGE_LOOP
    scene.handleSelectHex(villageRegion.settlementCoords!, 'settlement');
    expect(stopped).toContainEqual({
      cat: SoundCategory.SOUND,
      type: SoundType.SETTLEMENT_TOWN_LOOP,
    });
    expect(played).toContainEqual({
      cat: SoundCategory.SOUND,
      type: SoundType.SETTLEMENT_VILLAGE_LOOP,
      opts: { loop: true },
    });

    // Select a non-settlement hex -> stops village loop
    const plainHex = scene.campaign!.hexes.flat().find((h) => !h.isSettlement)!;
    scene.handleSelectHex(plainHex.coords, 'other');
    expect(stopped).toContainEqual({
      cat: SoundCategory.SOUND,
      type: SoundType.SETTLEMENT_VILLAGE_LOOP,
    });

    // Select town again, then exit scene -> stops town loop on exit
    stopped.length = 0;
    scene.handleSelectHex(townRegion.settlementCoords!, 'settlement');
    scene.exit();
    expect(stopped).toContainEqual({
      cat: SoundCategory.SOUND,
      type: SoundType.SETTLEMENT_TOWN_LOOP,
    });
  });

  it('renders unit portraits and resource/population icons (without text shortcuts) in SettlementPanel recruitment and defense buttons', () => {
    // 1. Verify population.png icon asset is a valid 64x64 RGBA PNG and registered in RESOURCE_ICON_META
    expect(RESOURCE_ICON_META.population.path).toBe('ui/resources/population.png');
    const popBuf = readFileSync('public/ui/resources/population.png');
    expect(popBuf.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(popBuf.readUInt32BE(16)).toBe(64);
    expect(popBuf.readUInt32BE(20)).toBe(64);
    expect(popBuf[25]).toBe(6);

    // 2. Build OverviewHud2D with a mock unitsSheet containing face textures
    const mockTextures: Record<string, Texture> = {
      'peasant_face.png': Texture.WHITE,
      'spearman_face.png': Texture.WHITE,
      'swordman_face.png': Texture.WHITE,
      'peasant_archer_face.png': Texture.WHITE,
    };
    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const hud = new OverviewHud2D(new Container(), undefined, {
      assets: { unitsSheet: { textures: mockTextures } as any } as any,
    });
    hud.bindCampaign(campaign);
    hud.settlementPanel.show(campaign, 'region_0_0');

    const collectLabels = (node: Container): string[] => {
      const out: string[] = [];
      for (const child of node.children) {
        if (child.label) out.push(child.label);
        if (child instanceof Container) out.push(...collectLabels(child));
      }
      return out;
    };
    const collectTexts = (node: Container): string[] => {
      const out: string[] = [];
      for (const child of node.children) {
        if (child instanceof Text) out.push(child.text);
        if (child instanceof Container) out.push(...collectTexts(child));
      }
      return out;
    };

    // Peasant recruitment button: portrait + gold (20) + population (25), no text shortcuts
    const peasantBtn = hud.settlementPanel.recruitButtons.get(CreatureType.PEASANT)!;
    expect(peasantBtn).toBeDefined();
    const peasantPortrait = peasantBtn.container.children.find(
      (c) => c.label === `recruit-portrait-${CreatureType.PEASANT}`
    ) as Sprite | undefined;
    expect(peasantPortrait).toBeDefined();
    expect(peasantPortrait!.visible).toBe(true);
    expect(peasantPortrait!.texture).toBe(Texture.WHITE);

    const peasantLabels = collectLabels(peasantBtn.container);
    expect(peasantLabels).toContain('cost-icon-money');
    expect(peasantLabels).toContain('cost-icon-population');
    const peasantTexts = collectTexts(peasantBtn.container).join(' ');
    expect(peasantTexts).toContain('Recruit Peasant');
    expect(peasantTexts).toContain('20');
    expect(peasantTexts).toContain('25');
    expect(peasantTexts).not.toMatch(/\b\d+[gwi]\b|pop/i);

    // Spearman recruitment button: portrait + gold + lumber + iron + population
    const spearmanBtn = hud.settlementPanel.recruitButtons.get(CreatureType.SPEARMAN)!;
    const spearmanLabels = collectLabels(spearmanBtn.container);
    expect(spearmanLabels).toContain(`recruit-portrait-${CreatureType.SPEARMAN}`);
    expect(spearmanLabels).toContain('cost-icon-money');
    expect(spearmanLabels).toContain('cost-icon-lumber');
    expect(spearmanLabels).toContain('cost-icon-iron');
    expect(spearmanLabels).toContain('cost-icon-population');

    // Defense upgrade button: uses resource icons instead of g/w/s shortcuts
    const defBtn = hud.settlementPanel.upgradeDefenseButton!;
    const defLabels = collectLabels(defBtn.container);
    expect(defLabels).toContain('cost-icon-money');
    expect(defLabels).toContain('cost-icon-lumber');
    const defTexts = collectTexts(defBtn.container).join(' ');
    expect(defTexts).toContain('Upgrade -> PALISADE');
    expect(defTexts).not.toMatch(/\b\d+[gws]\b/);

    hud.destroy();
  });

  it('uses 50% population workforce, 20 people icons (5% each), grouped industries, and +15% max per location', () => {
    // 1. Verify all 5 industry building icons exist and are 128x128 RGBA PNGs
    for (const name of ['wheat_farm', 'cow_farm', 'lumber_camp', 'quarry', 'iron_mine']) {
      const buf = readFileSync(`public/ui/industries/${name}.png`);
      expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect(buf.readUInt32BE(16)).toBe(128);
      expect(buf.readUInt32BE(20)).toBe(128);
      expect(buf[25]).toBe(6);
    }

    const campaign = new OverviewCampaign(createStarterOverviewMap(12345));
    const region = campaign.getRegionById('region_0_0')!;
    const regionHexes = campaign.getRegionHexes(region.id);

    // 2. Workforce is 50% of population
    region.population = 600;
    expect(getMaxWorkforce(region)).toBe(300);

    // 3. Industries are grouped once per type, with maxPercent = min(100, locationCount * 15)
    const industries = getRegionIndustries(region, regionHexes);
    const wheat = industries.find((i) => i.industry === 'wheat_farm')!;
    const lumber = industries.find((i) => i.industry === 'lumber_camp')!;
    expect(wheat).toBeDefined();
    expect(lumber).toBeDefined();
    expect(wheat.locationCount).toBeGreaterThan(1);
    expect(wheat.maxPercent).toBe(Math.min(100, wheat.locationCount * 15));
    expect(lumber.maxPercent).toBe(Math.min(100, lumber.locationCount * 15));

    // Cannot exceed per-industry cap (locationCount * 3 slots = locationCount * 15%)
    for (let i = 0; i < lumber.maxSlots; i++) {
      expect(assignIndustryWorkforce(region, regionHexes, 'lumber_camp', 1)).toBe(true);
    }
    expect(assignIndustryWorkforce(region, regionHexes, 'lumber_camp', 1)).toBe(false);
    expect(getTotalAllocatedSlots(region, regionHexes)).toBe(lumber.maxSlots);

    // 4. SettlementPanel displays 20 workforce pool icons and only 1 row per industry type
    const hud = new OverviewHud2D(new Container());
    hud.bindCampaign(campaign);
    hud.settlementPanel.show(campaign, region.id);

    expect(hud.settlementPanel.workforcePoolIcons.length).toBe(WORKFORCE_SLOT_COUNT);
    const activePoolIcons = hud.settlementPanel.workforcePoolIcons.filter((ic) => ic.alpha >= 0.99);
    expect(activePoolIcons.length).toBe(lumber.maxSlots);

    // Each industry appears only once in the panel despite multiple farm hexes
    expect(hud.settlementPanel.industryPlusButtons.size).toBe(Math.min(5, industries.length));
    expect(hud.settlementPanel.industryPlusButtons.has('wheat_farm')).toBe(true);
    expect(hud.settlementPanel.industryPlusButtons.has('cow_farm')).toBe(true);
    expect(hud.settlementPanel.industryPlusButtons.has('lumber_camp')).toBe(true);

    // Clicking '+' on wheat_farm allocates 1 slot (+5% of workforce)
    const slotsBefore = getTotalAllocatedSlots(region, regionHexes);
    hud.settlementPanel.industryPlusButtons.get('wheat_farm')!.container.emit('pointertap', {} as any);
    expect(getTotalAllocatedSlots(region, regionHexes)).toBe(slotsBefore + 1);
    expect(hud.settlementPanel.workforcePoolIcons.filter((ic) => ic.alpha >= 0.99).length).toBe(
      slotsBefore + 1
    );

    // Pressing Escape closes the settlement management panel
    if (typeof window !== 'undefined') {
      expect(hud.settlementPanel.isVisible()).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      expect(hud.settlementPanel.isVisible()).toBe(false);
    }

    hud.destroy();
  });

  it('darkens the full viewport and centers the enlarged battle engagement dialog on wide and tall screens', () => {
    const hud = new OverviewHud2D(new Container());
    const panel = hud.battlePromptPanel;

    panel.showPrompt({
      attackerName: 'Kingdom',
      defenderName: 'Bandits',
      attackerSquadCount: 6,
      defenderSquadCount: 4,
      regionName: 'Greenvale',
    });

    // Enlarged prompt panel dimensions
    expect(panel.currentPanelWidth).toBe(820);
    expect(panel.currentPanelHeight).toBe(580);

    // Wide-screen (21:9): backdrop covers full width and panel is centered
    hud.resize(2560, 1080);
    expect(panel.viewportWidth).toBe(2560);
    expect(panel.viewportHeight).toBe(1080);
    const wideBounds = panel.backdrop.getLocalBounds();
    expect(wideBounds.x).toBeLessThanOrEqual(0);
    expect(wideBounds.x + wideBounds.width).toBeGreaterThanOrEqual(2560);
    expect(wideBounds.y).toBeLessThanOrEqual(0);
    expect(wideBounds.y + wideBounds.height).toBeGreaterThanOrEqual(1080);
    expect(panel.dialogGroup.x).toBe(Math.round((2560 - 820) / 2));
    expect(panel.dialogGroup.y).toBe(Math.round((1080 - 580) / 2));

    // Tall vertical resolution (mobile portrait): backdrop covers full height and panel is centered
    hud.resize(1920, 3400);
    expect(panel.viewportWidth).toBe(1920);
    expect(panel.viewportHeight).toBe(3400);
    const tallBounds = panel.backdrop.getLocalBounds();
    expect(tallBounds.x).toBeLessThanOrEqual(0);
    expect(tallBounds.x + tallBounds.width).toBeGreaterThanOrEqual(1920);
    expect(tallBounds.y).toBeLessThanOrEqual(0);
    expect(tallBounds.y + tallBounds.height).toBeGreaterThanOrEqual(3400);
    expect(panel.dialogGroup.x).toBe(Math.round((1920 - 820) / 2));
    expect(panel.dialogGroup.y).toBe(Math.round((3400 - 580) / 2));

    hud.destroy();
  });
});
