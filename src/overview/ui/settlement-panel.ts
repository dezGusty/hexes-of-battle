import { Assets, Container, Graphics, Sprite, Spritesheet, Text, Texture } from 'pixi.js';
import { CreatureType } from '../../battle/creature';
import { OverviewCampaign } from '../overview-campaign';
import {
  assignIndustryWorkforce,
  DEFENSE_UPGRADE_COSTS,
  getMaxWorkforce,
  getRegionIndustries,
  getTotalAllocatedSlots,
  MAX_SQUADS_PER_ARMY,
  RECRUITABLE_UNITS,
  recruitSquad,
  setIndustryWorkforceSlots,
  upgradeDefenseStructure,
  WORKFORCE_SLOT_COUNT,
  WORKFORCE_SLOT_PERCENT,
} from '../overview-economy';
import { OverviewArmy, OverviewIndustryType, RegionState } from '../overview-types';
import { getExchangeFaceKey } from './overview-army-exchange-panel';
import { bindResourceIconTexture, ResourceIconKey } from './overview-resource-icons';
import { createOverviewButton, OverviewUiButton } from './overview-ui-helpers';

const industryTextureCache = new Map<string, Texture>();

function bindIndustryIconTexture(sprite: Sprite, iconPath: string): void {
  const cached = industryTextureCache.get(iconPath);
  if (cached) {
    sprite.texture = cached;
    return;
  }
  if (
    typeof window !== 'undefined' &&
    typeof Assets !== 'undefined' &&
    typeof Assets.load === 'function'
  ) {
    Assets.load<Texture>(iconPath)
      .then((tex) => {
        if (tex) {
          industryTextureCache.set(iconPath, tex);
          if (!sprite.destroyed) {
            sprite.texture = tex;
          }
        }
      })
      .catch(() => {
        // Ignore missing texture in non-browser/test environments
      });
  }
}

export class SettlementPanel {
  public readonly container = new Container();
  private readonly panelWidth = 940;
  private readonly panelHeight = 760;
  private readonly bg = new Graphics();
  private readonly contentContainer = new Container();
  private readonly titleText: Text;
  private readonly populationHeaderIcon: Sprite;
  private readonly statsText: Text;

  private campaign?: OverviewCampaign;
  private regionId?: string;
  private onUpdated?: () => void;
  private unitsSheet?: Spritesheet;

  public upgradeDefenseButton?: OverviewUiButton;
  public readonly recruitButtons: Map<number, OverviewUiButton> = new Map();
  public readonly workerPlusButtons: OverviewUiButton[] = [];
  public readonly workerMinusButtons: OverviewUiButton[] = [];
  public readonly industryPlusButtons: Map<OverviewIndustryType, OverviewUiButton> = new Map();
  public readonly industryMinusButtons: Map<OverviewIndustryType, OverviewUiButton> = new Map();
  public readonly workforcePoolIcons: Sprite[] = [];
  public readonly agriCycleButtons: OverviewUiButton[] = [];

  constructor(parent: Container, onUpdated?: () => void, unitsSheet?: Spritesheet) {
    this.onUpdated = onUpdated;
    this.unitsSheet = unitsSheet;
    this.container.label = 'SettlementPanel';
    this.container.visible = false;
    this.container.position.set(
      (1920 - this.panelWidth) / 2,
      (1080 - this.panelHeight) / 2
    );

    this.bg
      .roundRect(0, 0, this.panelWidth, this.panelHeight, 10)
      .fill({ color: 0x121821, alpha: 0.96 })
      .stroke({ width: 2.5, color: 0xd4af37, alpha: 0.95 });
    this.container.addChild(this.bg);

    this.titleText = new Text({
      text: 'SETTLEMENT',
      style: { fill: '#f4d03f', fontSize: 26, fontWeight: 'bold' },
    });
    this.titleText.anchor.set(0.5, 0);
    this.titleText.position.set(this.panelWidth / 2, 18);
    this.container.addChild(this.titleText);

    this.populationHeaderIcon = new Sprite(Texture.EMPTY);
    this.populationHeaderIcon.label = 'settlement-header-population-icon';
    this.populationHeaderIcon.width = 20;
    this.populationHeaderIcon.height = 20;
    this.populationHeaderIcon.position.set(30, 56);
    bindResourceIconTexture(this.populationHeaderIcon, 'population');
    this.container.addChild(this.populationHeaderIcon);

    this.statsText = new Text({
      text: '',
      style: { fill: '#d7e3f0', fontSize: 18 },
    });
    this.statsText.position.set(56, 56);
    this.container.addChild(this.statsText);

    const closeBtn = createOverviewButton(
      'Close',
      150,
      44,
      () => this.hide(),
      { fillColor: 0x3b2a2a, fontSize: 18 }
    );
    closeBtn.container.position.set((this.panelWidth - 150) / 2, this.panelHeight - 58);
    this.container.addChild(closeBtn.container);

    this.container.addChild(this.contentContainer);
    parent.addChild(this.container);
  }

  public show(campaign: OverviewCampaign, regionId: string): void {
    this.campaign = campaign;
    this.regionId = regionId;
    this.refresh();
    this.container.visible = true;
  }

  public hide(): void {
    this.container.visible = false;
  }

  public isVisible(): boolean {
    return this.container.visible;
  }

  private getPortraitTexture(creatureType: CreatureType): Texture {
    const faceKey = getExchangeFaceKey(creatureType);
    const fromSheet = this.unitsSheet?.textures?.[faceKey];
    if (fromSheet) return fromSheet;
    try {
      const cached = Assets.cache.get(faceKey) as Texture | undefined;
      if (cached) return cached;
    } catch {
      // Ignore cache miss in headless tests
    }
    return Texture.EMPTY;
  }

  private buildResourceCostRow(
    items: Array<{ key: ResourceIconKey; amount: number }>,
    iconSize: number = 20,
    fontSize: number = 14
  ): { container: Container; width: number } {
    const row = new Container();
    row.label = 'resource-cost-row';
    let cursorX = 0;
    const itemGap = 12;
    const iconGap = 3;

    for (const item of items) {
      const textStr = String(item.amount);
      const amountText = new Text({
        text: textStr,
        style: {
          fill: item.key === 'money' ? '#f4d03f' : '#e8eef5',
          fontSize,
          fontWeight: 'bold',
        },
      });
      amountText.anchor.set(0, 0.5);
      amountText.position.set(cursorX, iconSize / 2);

      const estimatedW = Math.ceil(textStr.length * (fontSize * 0.62));
      const measuredW =
        typeof document !== 'undefined' && amountText.width > 0
          ? Math.ceil(amountText.width)
          : estimatedW;
      const textW = Math.max(estimatedW, measuredW);

      const icon = new Sprite(Texture.EMPTY);
      icon.label = `cost-icon-${item.key}`;
      icon.width = iconSize;
      icon.height = iconSize;
      icon.anchor.set(0, 0.5);
      icon.position.set(cursorX + textW + iconGap, iconSize / 2);
      bindResourceIconTexture(icon, item.key);

      row.addChild(amountText, icon);
      cursorX += textW + iconGap + iconSize + itemGap;
    }

    return {
      container: row,
      width: Math.max(0, cursorX - itemGap),
    };
  }

  private getOrCreateSettlementArmy(region: RegionState): OverviewArmy | null {
    if (!this.campaign || !region.settlementCoords || !region.ownerPlayerId) return null;
    const existing = this.campaign.armies.find(
      (a) =>
        a.ownerPlayerId === region.ownerPlayerId &&
        a.coords.x === region.settlementCoords!.x &&
        a.coords.y === region.settlementCoords!.y
    );
    if (existing) return existing;

    const created: OverviewArmy = {
      id: `army_${region.id}_${Date.now()}`,
      ownerPlayerId: region.ownerPlayerId,
      coords: { ...region.settlementCoords },
      movementPoints: 4,
      maxMovementPoints: 4,
      squads: [],
      isGarrison: true,
    };
    this.campaign.armies.push(created);
    return created;
  }

  public refresh(): void {
    if (!this.campaign || !this.regionId) return;
    const region = this.campaign.getRegionById(this.regionId);
    if (!region) return;

    const player = this.campaign.getPlayer(region.ownerPlayerId);
    const regionHexes = this.campaign.getRegionHexes(region.id);
    const maxWorkforce = getMaxWorkforce(region);
    const industries = getRegionIndustries(region, regionHexes);
    const totalAllocatedSlots = getTotalAllocatedSlots(region, regionHexes);
    const totalAllocatedPercent = totalAllocatedSlots * WORKFORCE_SLOT_PERCENT;
    const totalAllocatedPeople = Math.round(
      maxWorkforce * (totalAllocatedSlots / WORKFORCE_SLOT_COUNT)
    );

    this.titleText.text = `${region.name.toUpperCase()} (${(region.settlementTier ?? 'village').toUpperCase()})`;
    this.statsText.text = `Population: ${region.population} / 4999   |   Workforce: ${maxWorkforce} (50%)   |   Defense: ${region.defenseTier.toUpperCase()}`;

    this.contentContainer.removeChildren();
    this.recruitButtons.clear();
    this.workerPlusButtons.length = 0;
    this.workerMinusButtons.length = 0;
    this.industryPlusButtons.clear();
    this.industryMinusButtons.clear();
    this.workforcePoolIcons.length = 0;
    this.agriCycleButtons.length = 0;

    // Left column: Workforce Pool (20 people icons = 5% each) & Grouped Industries
    const leftX = 28;
    const leftW = 510;

    const workHeader = new Text({
      text: 'WORKFORCE ALLOCATION',
      style: { fill: '#9fd0ff', fontSize: 18, fontWeight: 'bold' },
    });
    workHeader.position.set(leftX + 2, 98);
    this.contentContainer.addChild(workHeader);

    const poolSummary = new Text({
      text: `${totalAllocatedPercent}% / 100%  (${totalAllocatedPeople} / ${maxWorkforce})`,
      style: { fill: '#e8eef5', fontSize: 14, fontWeight: 'bold' },
    });
    poolSummary.anchor.set(1, 0);
    poolSummary.position.set(leftX + leftW - 2, 101);
    this.contentContainer.addChild(poolSummary);

    // 20 people icons bar (each icon = 5% of available workforce)
    const poolBarY = 124;
    const poolBarH = 36;
    const poolBar = new Container();
    poolBar.label = 'workforce-pool-bar';
    poolBar.position.set(leftX, poolBarY);

    const poolBarBg = new Graphics()
      .roundRect(0, 0, leftW, poolBarH, 6)
      .fill({ color: 0x161f2b, alpha: 0.95 })
      .stroke({ width: 1, color: 0x3b4d63, alpha: 0.85 });
    poolBar.addChild(poolBarBg);

    const poolIconSize = 20;
    const poolStep = 24;
    const poolStartX = Math.round((leftW - ((WORKFORCE_SLOT_COUNT - 1) * poolStep + poolIconSize)) / 2);

    for (let i = 0; i < WORKFORCE_SLOT_COUNT; i++) {
      const assigned = i < totalAllocatedSlots;
      const ix = poolStartX + i * poolStep;
      const icon = new Sprite(Texture.EMPTY);
      icon.label = `workforce-pool-icon-${i}`;
      icon.width = poolIconSize;
      icon.height = poolIconSize;
      icon.position.set(ix, 5);
      icon.alpha = assigned ? 1.0 : 0.25;
      icon.tint = assigned ? 0xffffff : 0x8ca0b8;
      bindResourceIconTexture(icon, 'population');
      this.workforcePoolIcons.push(icon);
      poolBar.addChild(icon);

      const pip = new Graphics()
        .roundRect(ix + 3, 28, poolIconSize - 6, 3, 1.5)
        .fill({ color: assigned ? 0xf4d03f : 0x314054, alpha: assigned ? 0.95 : 0.6 });
      poolBar.addChild(pip);
    }
    this.contentContainer.addChild(poolBar);

    const rowHeight = 84;
    const rowGap = 10;
    const maxRows = 5;
    const iconBoxSize = 66;

    industries.slice(0, maxRows).forEach((item, idx) => {
      const y = 170 + idx * (rowHeight + rowGap);
      const rowContainer = new Container();
      rowContainer.label = `industry-row-${item.industry}`;
      rowContainer.position.set(leftX, y);

      const rowBg = new Graphics()
        .roundRect(0, 0, leftW, rowHeight, 7)
        .fill({ color: 0x1b2430, alpha: 0.92 })
        .stroke({ width: 1.2, color: 0x33465c, alpha: 0.85 });
      rowContainer.addChild(rowBg);

      // Large building/industry icon
      const iconFrame = new Graphics()
        .roundRect(9, 9, iconBoxSize, iconBoxSize, 6)
        .fill({ color: 0x101722, alpha: 0.95 })
        .stroke({ width: 1.5, color: 0xd4af37, alpha: 0.7 });
      rowContainer.addChild(iconFrame);

      const indIcon = new Sprite(Texture.EMPTY);
      indIcon.label = `industry-icon-${item.industry}`;
      indIcon.width = iconBoxSize - 6;
      indIcon.height = iconBoxSize - 6;
      indIcon.position.set(12, 12);
      bindIndustryIconTexture(indIcon, item.iconPath);
      rowContainer.addChild(indIcon);

      // Industry title + location/cap readout
      const title = new Text({
        text: item.label,
        style: { fill: '#f5f8fc', fontSize: 17, fontWeight: 'bold' },
      });
      title.label = `industry-title-${item.industry}`;
      title.position.set(86, 8);
      rowContainer.addChild(title);

      const locWord = item.locationCount === 1 ? 'location' : 'locations';
      const subtitle = new Text({
        text: `${item.locationCount} ${locWord} • Max ${item.maxPercent}%   |   ${item.allocatedPercent}% (${item.assignedPeople})`,
        style: { fill: '#9fd0ff', fontSize: 13 },
      });
      subtitle.label = `industry-subtitle-${item.industry}`;
      subtitle.position.set(86, 30);
      rowContainer.addChild(subtitle);

      // Per-industry clickable people icons (each = 5% of workforce, up to maxSlots)
      const slotIconSize = item.maxSlots > 15 ? 14 : 16;
      const slotStep = item.maxSlots > 15 ? 15 : 18;
      for (let s = 0; s < item.maxSlots; s++) {
        const isActive = s < item.allocatedSlots;
        const slotIcon = new Sprite(Texture.EMPTY);
        slotIcon.label = `industry-slot-${item.industry}-${s}`;
        slotIcon.width = slotIconSize;
        slotIcon.height = slotIconSize;
        slotIcon.position.set(86 + s * slotStep, 54);
        slotIcon.alpha = isActive ? 1.0 : 0.25;
        slotIcon.tint = isActive ? 0xffffff : 0x8ca0b8;
        bindResourceIconTexture(slotIcon, 'population');

        if (player) {
          slotIcon.eventMode = 'static';
          slotIcon.cursor = 'pointer';
          slotIcon.on('pointertap', () => {
            const targetSlots = s + 1 === item.allocatedSlots ? s : s + 1;
            if (setIndustryWorkforceSlots(region, regionHexes, item.industry, targetSlots)) {
              this.refresh();
              this.onUpdated?.();
            }
          });
        }
        rowContainer.addChild(slotIcon);
      }

      const minusBtn = createOverviewButton(
        '-',
        40,
        34,
        () => {
          if (assignIndustryWorkforce(region, regionHexes, item.industry, -1)) {
            this.refresh();
            this.onUpdated?.();
          }
        },
        { fillColor: 0x452d2d, fontSize: 18 }
      );
      minusBtn.container.position.set(416, 25);
      minusBtn.setEnabled(Boolean(player) && item.allocatedSlots > 0);
      this.workerMinusButtons.push(minusBtn);
      this.industryMinusButtons.set(item.industry, minusBtn);

      const plusBtn = createOverviewButton(
        '+',
        40,
        34,
        () => {
          if (assignIndustryWorkforce(region, regionHexes, item.industry, 1)) {
            this.refresh();
            this.onUpdated?.();
          }
        },
        { fillColor: 0x244532, fontSize: 18 }
      );
      plusBtn.container.position.set(462, 25);
      plusBtn.setEnabled(
        Boolean(player) &&
          item.allocatedSlots < item.maxSlots &&
          totalAllocatedSlots < WORKFORCE_SLOT_COUNT
      );
      this.workerPlusButtons.push(plusBtn);
      this.industryPlusButtons.set(item.industry, plusBtn);

      rowContainer.addChild(minusBtn.container, plusBtn.container);
      this.contentContainer.addChild(rowContainer);
    });

    // Right column: Defense Upgrade + Army Recruitment
    const rightX = 568;
    const defHeader = new Text({
      text: 'DEFENSES & RECRUITMENT',
      style: { fill: '#9fd0ff', fontSize: 19, fontWeight: 'bold' },
    });
    defHeader.position.set(rightX, 98);
    this.contentContainer.addChild(defHeader);

    const nextDefense = DEFENSE_UPGRADE_COSTS[region.defenseTier];
    const defBtnW = 344;
    const defBtnH = 54;

    this.upgradeDefenseButton = createOverviewButton(
      nextDefense ? '' : 'Defense Maxed (CASTLE)',
      defBtnW,
      defBtnH,
      () => {
        if (player && upgradeDefenseStructure(player, region)) {
          this.refresh();
          this.onUpdated?.();
        }
      },
      { fillColor: 0x2c3b4d, fontSize: 14 }
    );
    if (nextDefense) {
      const defTitle = new Text({
        text: `Upgrade -> ${nextDefense.nextTier.toUpperCase()}`,
        style: { fill: '#ffffff', fontSize: 14, fontWeight: 'bold' },
      });
      defTitle.anchor.set(0.5, 0);
      defTitle.position.set(defBtnW / 2, 6);
      this.upgradeDefenseButton.container.addChild(defTitle);

      const defCosts: Array<{ key: ResourceIconKey; amount: number }> = [];
      if (nextDefense.money > 0) defCosts.push({ key: 'money', amount: nextDefense.money });
      if (nextDefense.lumber > 0) defCosts.push({ key: 'lumber', amount: nextDefense.lumber });
      if (nextDefense.stone > 0) defCosts.push({ key: 'stone', amount: nextDefense.stone });
      if (nextDefense.iron > 0) defCosts.push({ key: 'iron', amount: nextDefense.iron });

      const defCostRow = this.buildResourceCostRow(defCosts, 18, 13);
      defCostRow.container.position.set(Math.round((defBtnW - defCostRow.width) / 2), 29);
      this.upgradeDefenseButton.container.addChild(defCostRow.container);
    }
    this.upgradeDefenseButton.container.position.set(rightX, 132);
    this.upgradeDefenseButton.setEnabled(
      Boolean(
        player &&
          nextDefense &&
          player.resources.money >= nextDefense.money &&
          player.resources.lumber >= nextDefense.lumber &&
          player.resources.stone >= nextDefense.stone &&
          player.resources.iron >= nextDefense.iron
      )
    );
    this.contentContainer.addChild(this.upgradeDefenseButton.container);

    const garrisonArmy = region.settlementCoords
      ? this.campaign.armies.find(
          (a) =>
            a.ownerPlayerId === region.ownerPlayerId &&
            a.coords.x === region.settlementCoords!.x &&
            a.coords.y === region.settlementCoords!.y
        )
      : undefined;

    const armyHeader = new Text({
      text: `Garrison Squads: ${garrisonArmy?.squads.length ?? 0} / ${MAX_SQUADS_PER_ARMY}`,
      style: { fill: '#e8eef5', fontSize: 17, fontWeight: 'bold' },
    });
    armyHeader.position.set(rightX, 200);
    this.contentContainer.addChild(armyHeader);

    const recruitBtnW = 344;
    const recruitBtnH = 64;
    const portraitBoxSize = 46;

    RECRUITABLE_UNITS.forEach((unit, idx) => {
      const y = 236 + idx * 74;
      const canAfford = Boolean(
        player &&
          (!garrisonArmy || garrisonArmy.squads.length < MAX_SQUADS_PER_ARMY) &&
          player.resources.money >= unit.money &&
          player.resources.lumber >= unit.lumber &&
          player.resources.iron >= unit.iron &&
          player.resources.horses >= unit.horses &&
          region.population - unit.populationCost >= 50
      );

      const btn = createOverviewButton(
        '',
        recruitBtnW,
        recruitBtnH,
        () => {
          if (!player) return;
          const army = this.getOrCreateSettlementArmy(region);
          if (army && recruitSquad(player, region, unit.creatureType, army)) {
            this.refresh();
            this.onUpdated?.();
          }
        },
        { fillColor: 0x22382b, fontSize: 15 }
      );

      const portraitFrame = new Graphics()
        .roundRect(10, 9, portraitBoxSize, portraitBoxSize, 5)
        .fill({ color: 0x0f1722, alpha: 0.95 })
        .stroke({ width: 1.5, color: 0xd4af37, alpha: 0.75 });
      portraitFrame.label = `recruit-portrait-frame-${unit.creatureType}`;
      btn.container.addChild(portraitFrame);

      const portraitTex = this.getPortraitTexture(unit.creatureType);
      const portrait = new Sprite(portraitTex);
      portrait.label = `recruit-portrait-${unit.creatureType}`;
      portrait.width = portraitBoxSize - 4;
      portrait.height = portraitBoxSize - 4;
      portrait.position.set(12, 11);
      portrait.visible = portraitTex !== Texture.EMPTY;
      btn.container.addChild(portrait);

      const unitTitle = new Text({
        text: `Recruit ${unit.label}`,
        style: { fill: '#ffffff', fontSize: 15, fontWeight: 'bold' },
      });
      unitTitle.label = `recruit-title-${unit.creatureType}`;
      unitTitle.position.set(66, 9);
      btn.container.addChild(unitTitle);

      const costItems: Array<{ key: ResourceIconKey; amount: number }> = [];
      if (unit.money > 0) costItems.push({ key: 'money', amount: unit.money });
      if (unit.lumber > 0) costItems.push({ key: 'lumber', amount: unit.lumber });
      if (unit.iron > 0) costItems.push({ key: 'iron', amount: unit.iron });
      if (unit.populationCost > 0) {
        costItems.push({ key: 'population', amount: unit.populationCost });
      }

      const costRow = this.buildResourceCostRow(costItems, 20, 14);
      costRow.container.position.set(66, 36);
      btn.container.addChild(costRow.container);

      btn.container.position.set(rightX, y);
      btn.setEnabled(canAfford);
      this.recruitButtons.set(unit.creatureType, btn);
      this.contentContainer.addChild(btn.container);
    });
  }

  public destroy(): void {
    this.container.removeFromParent();
    this.container.destroy({ children: true });
  }
}
