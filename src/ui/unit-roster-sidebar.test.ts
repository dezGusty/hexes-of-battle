import { describe, it, expect, beforeEach } from 'vitest';
import { Container, Texture } from 'pixi.js';
import { BattleSettings } from '../battle/settings';
import { CreatureType } from '../battle/creature';
import {
  resolveUnitRosterVisibility,
  UnitRosterSidebar,
} from './unit-roster-sidebar';

function createMockCreature(opts: {
  id: string;
  armyAlignment: number;
  creatureType?: CreatureType;
  portrait?: string;
  aliveModelCount?: number;
  maxModels?: number;
  isAlive?: boolean;
  hasRetreated?: boolean;
}): any {
  return {
    GUID: { equals: (other: any) => other?.id === opts.id, toString: () => opts.id, id: opts.id },
    name: opts.id,
    armyAlignment: opts.armyAlignment,
    creatureType: opts.creatureType ?? CreatureType.PEASANT,
    portrait: opts.portrait ?? 'peasant_face.png',
    aliveModelCount: opts.aliveModelCount ?? 8,
    maxModels: opts.maxModels ?? 8,
    isAlive: opts.isAlive ?? true,
    hasRetreated: opts.hasRetreated ?? false,
  };
}

describe('UnitRosterSidebar', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  it('defaults BattleSettings.unitRosterMode to auto and persists all 3 states', () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      clear: () => store.clear(),
    };
    try {
      const s1 = new BattleSettings();
      expect(s1.unitRosterMode).toBe('auto');

      s1.setUnitRosterMode('hide');
      s1.save();

      const s2 = new BattleSettings();
      s2.load();
      expect(s2.unitRosterMode).toBe('hide');

      s2.setUnitRosterMode('show');
      s2.save();

      const s3 = new BattleSettings();
      s3.load();
      expect(s3.unitRosterMode).toBe('show');
    } finally {
      (globalThis as any).localStorage = prevStorage;
    }
  });

  it('resolves visibility correctly for auto (wide vs tall), show, and hide', () => {
    expect(resolveUnitRosterVisibility('auto', 1920, 1080)).toBe(true);
    expect(resolveUnitRosterVisibility('auto', 2560, 1080)).toBe(true);
    expect(resolveUnitRosterVisibility('auto', 390, 844)).toBe(false);
    expect(resolveUnitRosterVisibility('auto', 720, 1280)).toBe(false);

    expect(resolveUnitRosterVisibility('show', 390, 844)).toBe(true);
    expect(resolveUnitRosterVisibility('show', 1920, 1080)).toBe(true);

    expect(resolveUnitRosterVisibility('hide', 1920, 1080)).toBe(false);
    expect(resolveUnitRosterVisibility('hide', 390, 844)).toBe(false);
  });

  it('renders alive, killed (grayed + skull), and fled (grayed + white flag) squad portraits on left & right edges', () => {
    const p1Alive = createMockCreature({ id: 'p1_alive', armyAlignment: 0, portrait: 'peasant_face.png' });
    const p1Killed = createMockCreature({
      id: 'p1_killed',
      armyAlignment: 0,
      portrait: 'spearman_face.png',
      isAlive: false,
      aliveModelCount: 0,
    });
    const p2Fled = createMockCreature({
      id: 'p2_fled',
      armyAlignment: 1,
      portrait: 'swordman_face.png',
      isAlive: true,
      hasRetreated: true,
    });

    const mockBattle: any = {
      getInitialCreatures: (armyIdx: number) => (armyIdx === 0 ? [p1Alive, p1Killed] : [p2Fled]),
      getActiveCreature: () => p1Alive,
      casualties: [p1Killed],
      routedCreatures: [p2Fled],
    };

    const mockUnitsSheet: any = {
      textures: {
        'peasant_face.png': Texture.WHITE,
        'spearman_face.png': Texture.WHITE,
        'swordman_face.png': Texture.WHITE,
      },
    };

    const root = new Container();
    const sidebar = new UnitRosterSidebar(root, mockBattle, mockUnitsSheet, 'show');

    expect(sidebar.leftSlots.length).toBe(2);
    expect(sidebar.rightSlots.length).toBe(1);

    // Alive squad: full alpha, no skull/flag
    expect(sidebar.leftSlots[0].status).toBe('alive');
    expect(sidebar.leftSlots[0].portrait.alpha).toBe(1);
    expect(sidebar.leftSlots[0].statusIcon).toBeUndefined();

    // Killed squad: grayed portrait + skull icon
    expect(sidebar.leftSlots[1].status).toBe('killed');
    expect(sidebar.leftSlots[1].portrait.alpha).toBeLessThan(0.7);
    expect(sidebar.leftSlots[1].statusIcon?.label).toBe('roster-skull-icon');

    // Fled squad: grayed portrait + white flag icon
    expect(sidebar.rightSlots[0].status).toBe('fled');
    expect(sidebar.rightSlots[0].portrait.alpha).toBeLessThan(0.7);
    expect(sidebar.rightSlots[0].statusIcon?.label).toBe('roster-flag-icon');

    sidebar.destroy();
  });

  it('slides in from left/right edges over 250ms when shown and slides out in reverse over 250ms when hidden', () => {
    const p1 = createMockCreature({ id: 'p1', armyAlignment: 0 });
    const p2 = createMockCreature({ id: 'p2', armyAlignment: 1 });
    const mockBattle: any = {
      getInitialCreatures: (armyIdx: number) => (armyIdx === 0 ? [p1] : [p2]),
      getActiveCreature: () => p1,
      casualties: [],
      routedCreatures: [],
    };

    const root = new Container();
    const sidebar = new UnitRosterSidebar(root, mockBattle, undefined, 'auto');
    // Start in tall mobile viewport (auto -> hidden immediately on initial layout)
    sidebar.layoutForViewport(390, 844, 1920, 4155, 3900, true);
    expect(sidebar.isTargetVisible()).toBe(false);
    expect(sidebar.getSlideProgress()).toBe(0);
    expect(sidebar.container.visible).toBe(false);
    expect(sidebar.leftSidebar.x).toBe(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.rightSidebar.x).toBe(1920);

    // Switch to 'show' -> slides in over 250ms
    sidebar.setMode('show');
    expect(sidebar.isTargetVisible()).toBe(true);
    expect(sidebar.container.visible).toBe(true);

    sidebar.update(125); // halfway (50% of 250ms)
    expect(sidebar.getSlideProgress()).toBeCloseTo(0.5, 4);
    expect(sidebar.leftSidebar.x).toBeGreaterThan(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.leftSidebar.x).toBeLessThan(0);
    expect(sidebar.rightSidebar.x).toBeLessThan(1920);
    expect(sidebar.rightSidebar.x).toBeGreaterThan(1920 - UnitRosterSidebar.SIDEBAR_WIDTH);

    sidebar.update(125); // complete 250ms
    expect(sidebar.getSlideProgress()).toBe(1);
    expect(sidebar.leftSidebar.x).toBe(0);
    expect(sidebar.rightSidebar.x).toBe(1920 - UnitRosterSidebar.SIDEBAR_WIDTH);

    // Switch to 'hide' -> slides out in reverse over 250ms
    sidebar.setMode('hide');
    expect(sidebar.isTargetVisible()).toBe(false);

    sidebar.update(125); // halfway out
    expect(sidebar.getSlideProgress()).toBeCloseTo(0.5, 4);
    expect(sidebar.leftSidebar.x).toBeGreaterThan(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.leftSidebar.x).toBeLessThan(0);

    sidebar.update(125); // complete 250ms
    expect(sidebar.getSlideProgress()).toBe(0);
    expect(sidebar.container.visible).toBe(false);
    expect(sidebar.leftSidebar.x).toBe(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.rightSidebar.x).toBe(1920);

    sidebar.destroy();
  });

  it('begins hidden on battle start and slides into view over 250ms when setting allows', () => {
    const p1 = createMockCreature({ id: 'p1', armyAlignment: 0 });
    const p2 = createMockCreature({ id: 'p2', armyAlignment: 1 });
    const mockBattle: any = {
      getInitialCreatures: (armyIdx: number) => (armyIdx === 0 ? [p1] : [p2]),
      getActiveCreature: () => p1,
      casualties: [],
      routedCreatures: [],
    };

    const root = new Container();
    const sidebar = new UnitRosterSidebar(root, mockBattle, undefined, 'auto');
    sidebar.layoutForViewport(1920, 1080, 1920, 1080, 900);

    // Starts off-screen (hidden state) with targetVisible = true on wide screen
    expect(sidebar.isTargetVisible()).toBe(true);
    expect(sidebar.getSlideProgress()).toBe(0);
    expect(sidebar.leftSidebar.x).toBe(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.rightSidebar.x).toBe(1920);

    // Slides into view over 250ms
    sidebar.update(125);
    expect(sidebar.getSlideProgress()).toBeCloseTo(0.5, 4);
    expect(sidebar.leftSidebar.x).toBeGreaterThan(-UnitRosterSidebar.SIDEBAR_WIDTH);
    expect(sidebar.leftSidebar.x).toBeLessThan(0);

    sidebar.update(125);
    expect(sidebar.getSlideProgress()).toBe(1);
    expect(sidebar.leftSidebar.x).toBe(0);
    expect(sidebar.rightSidebar.x).toBe(1920 - UnitRosterSidebar.SIDEBAR_WIDTH);

    sidebar.destroy();
  });
});
