import { ColorMatrixFilter, Container, Graphics, Sprite, Spritesheet, Text, Texture } from 'pixi.js';
import { Battle } from '../battle';
import { Creature } from '../battle/creature';
import { DEFAULT_UNIT_ROSTER_MODE, normalizeUnitRosterMode, UnitRosterMode } from '../battle/settings';
import { resolveUnitIconTexture } from './post-battle-panel';

export type RosterSquadStatus = 'alive' | 'killed' | 'fled';

export interface RosterSlotEntry {
  creature: Creature;
  armyIndex: number;
  status: RosterSquadStatus;
  cardContainer: Container;
  portrait: Sprite;
  statusIcon?: Graphics;
}

export function getSquadRosterStatus(creature: Creature, battle: Battle): RosterSquadStatus {
  const casualties = battle.casualties || [];
  const isKilled =
    !creature.isAlive ||
    creature.aliveModelCount === 0 ||
    casualties.some((c) => c === creature || (c.GUID && creature.GUID && c.GUID.equals(creature.GUID)));
  if (isKilled) {
    return 'killed';
  }

  const routed = battle.routedCreatures || [];
  const isFled =
    (creature as any).hasRetreated === true ||
    (creature as any).isRoutedFromBattle === true ||
    routed.some((c) => c === creature || (c.GUID && creature.GUID && c.GUID.equals(creature.GUID)));
  if (isFled) {
    return 'fled';
  }

  return 'alive';
}

export function resolveUnitRosterVisibility(
  mode: UnitRosterMode,
  screenWidth: number,
  screenHeight: number
): boolean {
  if (mode === 'show') return true;
  if (mode === 'hide') return false;
  return screenWidth >= screenHeight;
}

function drawSkullIcon(g: Graphics, cx: number, cy: number): void {
  // Cranium (bone white with dark outline)
  g.circle(cx, cy - 2, 8.5)
    .fill({ color: 0xebe6d8, alpha: 0.98 })
    .stroke({ width: 1.4, color: 0x1a1d24, alpha: 0.95 });
  // Jaw
  g.roundRect(cx - 5.2, cy + 4.5, 10.4, 5.2, 2)
    .fill({ color: 0xded7c5, alpha: 0.98 })
    .stroke({ width: 1.2, color: 0x1a1d24, alpha: 0.95 });
  // Eye sockets
  g.circle(cx - 3.2, cy - 2.2, 2.2).fill({ color: 0x14171f, alpha: 1 });
  g.circle(cx + 3.2, cy - 2.2, 2.2).fill({ color: 0x14171f, alpha: 1 });
  // Nasal cavity
  g.poly([cx, cy + 0.5, cx - 1.5, cy + 3.2, cx + 1.5, cy + 3.2]).fill({ color: 0x14171f, alpha: 1 });
  // Teeth lines
  g.moveTo(cx - 2, cy + 5.5)
    .lineTo(cx - 2, cy + 9.2)
    .moveTo(cx, cy + 5.5)
    .lineTo(cx, cy + 9.2)
    .moveTo(cx + 2, cy + 5.5)
    .lineTo(cx + 2, cy + 9.2)
    .stroke({ width: 1, color: 0x1a1d24, alpha: 0.9 });
}

function drawWhiteFlagIcon(g: Graphics, cx: number, cy: number): void {
  const poleX = cx - 7;
  const topY = cy - 10;
  const bottomY = cy + 10;

  // Wooden pole
  g.moveTo(poleX, topY)
    .lineTo(poleX, bottomY)
    .stroke({ width: 2.2, color: 0xc29b61, alpha: 1 });
  // Pole finial
  g.circle(poleX, topY, 1.8).fill({ color: 0xf0d28c, alpha: 1 });

  // Waving white flag cloth
  g.poly([
    poleX + 1,
    topY + 1,
    cx + 2,
    topY - 0.5,
    cx + 9,
    topY + 2,
    cx + 7.5,
    topY + 11.5,
    cx + 1,
    topY + 9.5,
    poleX + 1,
    topY + 11,
  ])
    .fill({ color: 0xffffff, alpha: 0.98 })
    .stroke({ width: 1.3, color: 0x26303d, alpha: 0.9 });

  // Subtle cloth fold shading
  g.moveTo(cx + 1.5, topY + 0.5)
    .lineTo(cx + 1, topY + 9.5)
    .stroke({ width: 1.2, color: 0xc8d2de, alpha: 0.85 });
}

/**
 * Unit Roster Sidebar displayed along the left (Army 0) and right (Army 1) edges
 * of the battle screen. Shows squad portraits and at-a-glance status (alive,
 * killed with skull icon, fled with white flag icon), sliding smoothly over 250ms.
 */
export class UnitRosterSidebar {
  public static readonly SLIDE_DURATION_MS = 250;
  public static readonly SIDEBAR_WIDTH = 96;
  public static readonly CARD_WIDTH = 86;
  public static readonly CARD_HEIGHT = 58;
  public static readonly CARD_GAP = 6;
  public static readonly PANEL_PADDING_Y = 8;
  public static readonly TOP_SAFE_Y = 136;

  public readonly container = new Container();
  public readonly leftSidebar = new Container();
  public readonly rightSidebar = new Container();

  public leftSlots: RosterSlotEntry[] = [];
  public rightSlots: RosterSlotEntry[] = [];

  public onSquadClick?: (creature: Creature) => void;

  private readonly battle: Battle;
  private unitsSheet?: Spritesheet;
  private mode: UnitRosterMode = DEFAULT_UNIT_ROSTER_MODE;
  private screenWidth: number = 1920;
  private screenHeight: number = 1080;
  private stageWidth: number = 1920;
  private stageHeight: number = 1080;
  private bottomLimitY: number = 900;

  private targetVisible: boolean = false;
  private slideProgress: number = 0;
  private leftHeight: number = 0;
  private rightHeight: number = 0;
  private grayscaleFilter?: ColorMatrixFilter;

  constructor(
    parent: Container,
    battle: Battle,
    unitsSheet?: Spritesheet,
    initialMode: UnitRosterMode = DEFAULT_UNIT_ROSTER_MODE
  ) {
    this.battle = battle;
    this.unitsSheet = unitsSheet;
    this.mode = normalizeUnitRosterMode(initialMode);

    this.container.label = 'UnitRosterSidebar';
    this.leftSidebar.label = 'UnitRosterLeftSidebar';
    this.rightSidebar.label = 'UnitRosterRightSidebar';

    try {
      const f = new ColorMatrixFilter();
      f.desaturate();
      this.grayscaleFilter = f;
    } catch {
      // Headless/non-WebGL fallback: tint + alpha graying still applies
    }

    this.container.addChild(this.leftSidebar, this.rightSidebar);
    parent.addChild(this.container);

    this.targetVisible = resolveUnitRosterVisibility(this.mode, this.screenWidth, this.screenHeight);
    // Always begin in the hidden state (off-screen) and slide into view if deemed necessary by the setting
    this.slideProgress = 0;
    this.container.visible = this.targetVisible;
    this.refresh();
    this.applySidebarPositions();
  }

  public getMode(): UnitRosterMode {
    return this.mode;
  }

  public isTargetVisible(): boolean {
    return this.targetVisible;
  }

  public getSlideProgress(): number {
    return this.slideProgress;
  }

  public setMode(mode: UnitRosterMode, immediate: boolean = false): void {
    this.mode = normalizeUnitRosterMode(mode);
    this.updateTargetVisibility(immediate);
  }

  public layoutForViewport(
    screenWidth: number,
    screenHeight: number,
    stageWidth: number,
    stageHeight: number,
    unitStatsTopY?: number,
    immediate: boolean = false
  ): void {
    if (screenWidth > 0) this.screenWidth = screenWidth;
    if (screenHeight > 0) this.screenHeight = screenHeight;
    if (stageWidth > 0) this.stageWidth = stageWidth;
    if (stageHeight > 0) this.stageHeight = stageHeight;
    this.bottomLimitY =
      unitStatsTopY !== undefined
        ? Math.max(UnitRosterSidebar.TOP_SAFE_Y + 120, unitStatsTopY - 14)
        : Math.max(UnitRosterSidebar.TOP_SAFE_Y + 120, this.stageHeight - 170);

    this.updateTargetVisibility(immediate);
    this.applySidebarVerticalLayout();
    this.applySidebarPositions();
  }

  private updateTargetVisibility(immediate: boolean): void {
    this.targetVisible = resolveUnitRosterVisibility(this.mode, this.screenWidth, this.screenHeight);
    if (immediate) {
      this.slideProgress = this.targetVisible ? 1 : 0;
    }
    this.container.visible = this.slideProgress > 0 || this.targetVisible;
    this.applySidebarPositions();
  }

  public update(deltaMS: number): void {
    const target = this.targetVisible ? 1 : 0;
    if (this.slideProgress === target) {
      this.container.visible = this.slideProgress > 0;
      return;
    }

    const step = Math.max(0, deltaMS) / UnitRosterSidebar.SLIDE_DURATION_MS;
    if (this.slideProgress < target) {
      this.slideProgress = Math.min(1, this.slideProgress + step);
    } else {
      this.slideProgress = Math.max(0, this.slideProgress - step);
    }

    this.container.visible = this.slideProgress > 0 || this.targetVisible;
    this.applySidebarPositions();
  }

  public refresh(): void {
    const activeCreature = this.battle.getActiveCreature();
    this.leftSlots = this.rebuildArmyColumn(this.leftSidebar, 0, activeCreature);
    this.rightSlots = this.rebuildArmyColumn(this.rightSidebar, 1, activeCreature);
    this.applySidebarVerticalLayout();
    this.applySidebarPositions();
  }

  private rebuildArmyColumn(
    target: Container,
    armyIndex: number,
    activeCreature?: Creature | null
  ): RosterSlotEntry[] {
    target.removeChildren().forEach((c) => c.destroy({ children: true }));
    const squads = this.battle.getInitialCreatures(armyIndex);
    const entries: RosterSlotEntry[] = [];

    const padY = UnitRosterSidebar.PANEL_PADDING_Y;
    const cardW = UnitRosterSidebar.CARD_WIDTH;
    const cardH = UnitRosterSidebar.CARD_HEIGHT;
    const gap = UnitRosterSidebar.CARD_GAP;
    const sidebarW = UnitRosterSidebar.SIDEBAR_WIDTH;
    const totalH =
      squads.length > 0 ? padY * 2 + squads.length * cardH + (squads.length - 1) * gap : 0;

    if (armyIndex === 0) {
      this.leftHeight = totalH;
    } else {
      this.rightHeight = totalH;
    }

    if (squads.length === 0) {
      return entries;
    }

    const panelBg = new Graphics();
    panelBg
      .roundRect(0, 0, sidebarW, totalH, 8)
      .fill({ color: 0x0d131d, alpha: 0.82 })
      .stroke({ width: 1.5, color: armyIndex === 0 ? 0x4f7db8 : 0xb8554f, alpha: 0.75 });
    target.addChild(panelBg);

    const cardX = Math.round((sidebarW - cardW) / 2);

    squads.forEach((creature, idx) => {
      const status = getSquadRosterStatus(creature, this.battle);
      const isActive = status === 'alive' && activeCreature === creature;
      const cardY = padY + idx * (cardH + gap);

      const card = new Container();
      card.label = `roster-slot-${armyIndex}-${idx}`;
      card.position.set(cardX, cardY);

      const cardBg = new Graphics();
      const fillCol =
        status === 'alive'
          ? isActive
            ? 0x26364d
            : 0x182230
          : status === 'killed'
            ? 0x14161c
            : 0x171d26;
      const borderCol = isActive
        ? 0xf5d46f
        : status === 'alive'
          ? 0x485d78
          : 0x2f3742;
      const borderW = isActive ? 2.2 : 1.2;

      cardBg
        .roundRect(0, 0, cardW, cardH, 6)
        .fill({ color: fillCol, alpha: status === 'alive' ? 0.95 : 0.78 })
        .stroke({ width: borderW, color: borderCol, alpha: 0.95 });
      card.addChild(cardBg);

      const portraitBoxSize = 48;
      const portraitX = armyIndex === 0 ? 5 : cardW - portraitBoxSize - 5;
      const portraitY = 5;
      const statusCenterX = armyIndex === 0 ? 70 : 17;
      const statusCenterY = Math.round(cardH / 2);

      const portraitFrame = new Graphics()
        .roundRect(portraitX, portraitY, portraitBoxSize, portraitBoxSize, 4)
        .fill({ color: 0x0b1018, alpha: 0.95 })
        .stroke({ width: 1, color: isActive ? 0xf5d46f : 0x6b7f99, alpha: 0.85 });
      card.addChild(portraitFrame);

      const tex = resolveUnitIconTexture(creature, this.unitsSheet);
      const portrait = new Sprite(tex);
      portrait.label = `roster-portrait-${armyIndex}-${idx}`;
      portrait.width = portraitBoxSize - 4;
      portrait.height = portraitBoxSize - 4;
      portrait.position.set(portraitX + 2, portraitY + 2);
      portrait.visible = tex !== Texture.EMPTY;

      if (status !== 'alive') {
        portrait.tint = status === 'killed' ? 0x626a75 : 0x76808f;
        portrait.alpha = 0.52;
        if (this.grayscaleFilter) {
          portrait.filters = [this.grayscaleFilter];
        }
      }
      card.addChild(portrait);

      let statusIcon: Graphics | undefined;

      if (status === 'alive') {
        // Mini HP bar along bottom of portrait
        const hpRatio = Math.max(
          0,
          Math.min(1, creature.aliveModelCount / Math.max(1, creature.maxModels))
        );
        const barW = portraitBoxSize - 4;
        const barH = 4;
        const hpColor = hpRatio >= 0.65 ? 0x46d160 : hpRatio >= 0.35 ? 0xf0b432 : 0xe24a4a;
        const hpBar = new Graphics();
        hpBar
          .rect(portraitX + 2, portraitY + portraitBoxSize - barH - 1, barW, barH)
          .fill({ color: 0x090d14, alpha: 0.85 });
        hpBar
          .rect(
            portraitX + 2,
            portraitY + portraitBoxSize - barH - 1,
            Math.max(2, Math.round(barW * hpRatio)),
            barH
          )
          .fill({ color: hpColor, alpha: 0.95 });
        card.addChild(hpBar);

        const countText = new Text({
          text: `${creature.aliveModelCount}`,
          style: {
            fill: isActive ? '#ffe680' : '#dce6f2',
            fontSize: 15,
            fontWeight: 'bold',
            align: 'center',
          },
        });
        countText.anchor.set(0.5);
        countText.position.set(statusCenterX, statusCenterY);
        card.addChild(countText);
      } else if (status === 'killed') {
        statusIcon = new Graphics();
        statusIcon.label = 'roster-skull-icon';
        drawSkullIcon(statusIcon, statusCenterX, statusCenterY);
        card.addChild(statusIcon);
      } else {
        statusIcon = new Graphics();
        statusIcon.label = 'roster-flag-icon';
        drawWhiteFlagIcon(statusIcon, statusCenterX, statusCenterY);
        card.addChild(statusIcon);
      }

      card.eventMode = 'static';
      card.cursor = 'pointer';
      card.on('pointertap', () => {
        this.onSquadClick?.(creature);
      });

      target.addChild(card);
      entries.push({
        creature,
        armyIndex,
        status,
        cardContainer: card,
        portrait,
        statusIcon,
      });
    });

    return entries;
  }

  private applySidebarVerticalLayout(): void {
    const availableH = Math.max(120, this.bottomLimitY - UnitRosterSidebar.TOP_SAFE_Y);

    const layoutOne = (col: Container, rawH: number) => {
      if (rawH <= 0) {
        col.scale.set(1);
        col.y = UnitRosterSidebar.TOP_SAFE_Y;
        return;
      }
      const scale = rawH > availableH ? availableH / rawH : 1;
      col.scale.set(scale);
      const effH = rawH * scale;
      col.y = Math.round(UnitRosterSidebar.TOP_SAFE_Y + (availableH - effH) / 2);
    };

    layoutOne(this.leftSidebar, this.leftHeight);
    layoutOne(this.rightSidebar, this.rightHeight);
  }

  private applySidebarPositions(): void {
    const t = Math.max(0, Math.min(1, this.slideProgress));
    // Smooth ease-out when sliding in, ease-in when sliding out
    const eased = this.targetVisible
      ? 1 - Math.pow(1 - t, 3)
      : Math.pow(t, 3);

    const leftW = UnitRosterSidebar.SIDEBAR_WIDTH * (this.leftSidebar.scale?.x || 1);
    const rightW = UnitRosterSidebar.SIDEBAR_WIDTH * (this.rightSidebar.scale?.x || 1);

    this.leftSidebar.x = Math.round(-leftW * (1 - eased)) || 0;
    this.rightSidebar.x = Math.round(this.stageWidth - rightW * eased) || 0;
  }

  public containsPoint(stageX: number, stageY: number): boolean {
    if (!this.container.visible || this.slideProgress <= 0.05) return false;

    const hitColumn = (col: Container, rawH: number): boolean => {
      if (rawH <= 0) return false;
      const sx = col.scale?.x || 1;
      const sy = col.scale?.y || 1;
      const w = UnitRosterSidebar.SIDEBAR_WIDTH * sx;
      const h = rawH * sy;
      return stageX >= col.x && stageX <= col.x + w && stageY >= col.y && stageY <= col.y + h;
    };

    return (
      hitColumn(this.leftSidebar, this.leftHeight) ||
      hitColumn(this.rightSidebar, this.rightHeight)
    );
  }

  public destroy(): void {
    this.container.destroy({ children: true });
  }
}
