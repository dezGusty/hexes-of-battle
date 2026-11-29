import { CreatureType } from '../battle/creature';
import {
  AgricultureOption,
  createEmptyResourcePool,
  DefenseStructureTier,
  OverviewArmy,
  OverviewHex,
  OverviewIndustryType,
  OverviewPlayer,
  OverviewResourceType,
  RegionState,
  ResourcePool,
  SettlementTier,
} from './overview-types';

export const POPULATION_SOFT_CAP = 2500;
export const POPULATION_HARD_CAP = 4999;
export const MAX_SQUADS_PER_ARMY = 8;

/** 50% of population is available as active workforce (children & elderly excluded/lower productivity). */
export const WORKFORCE_POPULATION_RATIO = 0.5;
/** Total people-icon slots across all industries in a region (20 icons × 5% = 100%). */
export const WORKFORCE_SLOT_COUNT = 20;
/** Percentage of available workforce represented by each people icon. */
export const WORKFORCE_SLOT_PERCENT = 5;
/** Each industry location in a region adds 15% (3 slots) to that industry's max allocation. */
export const INDUSTRY_MAX_SLOTS_PER_LOCATION = 3;
export const INDUSTRY_MAX_PERCENT_PER_LOCATION =
  INDUSTRY_MAX_SLOTS_PER_LOCATION * WORKFORCE_SLOT_PERCENT;

export const OVERVIEW_INDUSTRY_ORDER: OverviewIndustryType[] = [
  'wheat_farm',
  'cow_farm',
  'sheep_farm',
  'horse_farm',
  'lumber_camp',
  'quarry',
  'iron_mine',
  'gold_mine',
];

export interface OverviewIndustryMeta {
  type: OverviewIndustryType;
  label: string;
  iconPath: string;
}

export const OVERVIEW_INDUSTRY_META: Record<OverviewIndustryType, OverviewIndustryMeta> = {
  wheat_farm: {
    type: 'wheat_farm',
    label: 'Wheat Farm',
    iconPath: 'ui/industries/wheat_farm.png',
  },
  cow_farm: {
    type: 'cow_farm',
    label: 'Cow Farm',
    iconPath: 'ui/industries/cow_farm.png',
  },
  sheep_farm: {
    type: 'sheep_farm',
    label: 'Sheep Farm',
    iconPath: 'ui/industries/cow_farm.png',
  },
  horse_farm: {
    type: 'horse_farm',
    label: 'Horse Farm',
    iconPath: 'ui/industries/cow_farm.png',
  },
  lumber_camp: {
    type: 'lumber_camp',
    label: 'Lumber Camp',
    iconPath: 'ui/industries/lumber_camp.png',
  },
  quarry: {
    type: 'quarry',
    label: 'Quarry',
    iconPath: 'ui/industries/quarry.png',
  },
  iron_mine: {
    type: 'iron_mine',
    label: 'Iron Mine',
    iconPath: 'ui/industries/iron_mine.png',
  },
  gold_mine: {
    type: 'gold_mine',
    label: 'Gold Mine',
    iconPath: 'ui/industries/iron_mine.png',
  },
};

export interface RegionIndustrySummary {
  industry: OverviewIndustryType;
  label: string;
  iconPath: string;
  locationCount: number;
  allocatedSlots: number;
  allocatedPercent: number;
  maxSlots: number;
  maxPercent: number;
  assignedPeople: number;
}

const DEFENSE_TAX_MULTIPLIER: Record<DefenseStructureTier, number> = {
  none: 1.0,
  palisade: 1.15,
  keep: 1.35,
  castle: 1.6,
};

const SETTLEMENT_BASE_TAX: Record<SettlementTier, number> = {
  village: 25,
  town: 50,
  city: 85,
};

export interface RecruitUnitCost {
  creatureType: CreatureType;
  label: string;
  money: number;
  lumber: number;
  iron: number;
  horses: number;
  populationCost: number;
  defaultCount: number;
}

export const RECRUITABLE_UNITS: RecruitUnitCost[] = [
  {
    creatureType: CreatureType.PEASANT,
    label: 'Peasant',
    money: 20,
    lumber: 0,
    iron: 0,
    horses: 0,
    populationCost: 25,
    defaultCount: 12,
  },
  {
    creatureType: CreatureType.SPEARMAN,
    label: 'Spearman',
    money: 45,
    lumber: 4,
    iron: 4,
    horses: 0,
    populationCost: 25,
    defaultCount: 8,
  },
  {
    creatureType: CreatureType.SWORDSMAN,
    label: 'Swordsman',
    money: 65,
    lumber: 0,
    iron: 8,
    horses: 0,
    populationCost: 25,
    defaultCount: 8,
  },
  {
    creatureType: CreatureType.PEASANT_ARCHER,
    label: 'Archer',
    money: 40,
    lumber: 8,
    iron: 2,
    horses: 0,
    populationCost: 25,
    defaultCount: 8,
  },
];

export const MERCHANT_PRICES: Record<Exclude<OverviewResourceType, 'money'>, { buy: number; sell: number }> = {
  food: { buy: 3, sell: 2 },
  lumber: { buy: 6, sell: 4 },
  stone: { buy: 7, sell: 5 },
  iron: { buy: 10, sell: 7 },
  grain: { buy: 3, sell: 2 },
  sheep: { buy: 5, sell: 3 },
  cattle: { buy: 7, sell: 5 },
  horses: { buy: 14, sell: 9 },
};

export function getDefenseTaxMultiplier(tier: DefenseStructureTier): number {
  return DEFENSE_TAX_MULTIPLIER[tier] ?? 1.0;
}

export function getMaxWorkforce(region: RegionState): number {
  return Math.max(1, Math.floor(region.population * WORKFORCE_POPULATION_RATIO));
}

export function getIndustryForHex(hex: OverviewHex): OverviewIndustryType | null {
  if (hex.resourceBuilding) {
    return hex.resourceBuilding;
  }
  if (hex.isAgriculturalPlot) {
    switch (hex.agricultureOption) {
      case 'wheat':
        return 'wheat_farm';
      case 'cattle':
        return 'cow_farm';
      case 'sheep':
        return 'sheep_farm';
      case 'horses':
        return 'horse_farm';
      default:
        return null;
    }
  }
  return null;
}

export function getIndustryMaxSlots(locationCount: number): number {
  return Math.min(
    WORKFORCE_SLOT_COUNT,
    Math.max(0, Math.floor(locationCount)) * INDUSTRY_MAX_SLOTS_PER_LOCATION
  );
}

export function getIndustryMaxPercent(locationCount: number): number {
  return getIndustryMaxSlots(locationCount) * WORKFORCE_SLOT_PERCENT;
}

export function getRegionIndustryCounts(
  regionHexes: OverviewHex[]
): Partial<Record<OverviewIndustryType, number>> {
  const counts: Partial<Record<OverviewIndustryType, number>> = {};
  for (const hex of regionHexes) {
    const ind = getIndustryForHex(hex);
    if (!ind) continue;
    counts[ind] = (counts[ind] ?? 0) + 1;
  }
  return counts;
}

export function getAllocatedSlotsForIndustry(
  region: RegionState,
  industry: OverviewIndustryType,
  locationCount?: number
): number {
  const raw = Math.max(0, Math.floor(region.industryAllocations?.[industry] ?? 0));
  if (locationCount !== undefined) {
    return Math.min(raw, getIndustryMaxSlots(locationCount));
  }
  return Math.min(raw, WORKFORCE_SLOT_COUNT);
}

export function getRegionIndustries(
  region: RegionState,
  regionHexes: OverviewHex[]
): RegionIndustrySummary[] {
  const counts = getRegionIndustryCounts(regionHexes);
  const workforce = getMaxWorkforce(region);
  const summaries: RegionIndustrySummary[] = [];

  for (const industry of OVERVIEW_INDUSTRY_ORDER) {
    const locationCount = counts[industry] ?? 0;
    if (locationCount <= 0) continue;

    const meta = OVERVIEW_INDUSTRY_META[industry];
    const maxSlots = getIndustryMaxSlots(locationCount);
    const allocatedSlots = getAllocatedSlotsForIndustry(region, industry, locationCount);
    const allocatedPercent = allocatedSlots * WORKFORCE_SLOT_PERCENT;
    const assignedPeople = Math.round(workforce * (allocatedSlots / WORKFORCE_SLOT_COUNT));

    summaries.push({
      industry,
      label: meta.label,
      iconPath: meta.iconPath,
      locationCount,
      allocatedSlots,
      allocatedPercent,
      maxSlots,
      maxPercent: maxSlots * WORKFORCE_SLOT_PERCENT,
      assignedPeople,
    });
  }

  return summaries;
}

export function getTotalAllocatedSlots(
  region: RegionState,
  regionHexes: OverviewHex[]
): number {
  return getRegionIndustries(region, regionHexes).reduce(
    (sum, item) => sum + item.allocatedSlots,
    0
  );
}

export function getTotalAllocatedPercent(
  region: RegionState,
  regionHexes: OverviewHex[]
): number {
  return getTotalAllocatedSlots(region, regionHexes) * WORKFORCE_SLOT_PERCENT;
}

export function getTotalAssignedWorkers(regionHexes: OverviewHex[]): number {
  return regionHexes.reduce((sum, hex) => sum + (hex.assignedWorkers || 0), 0);
}

function syncHexAssignedWorkersForIndustry(
  region: RegionState,
  regionHexes: OverviewHex[],
  industry: OverviewIndustryType,
  allocatedSlots: number
): void {
  const matching = regionHexes.filter((h) => getIndustryForHex(h) === industry);
  if (matching.length === 0) return;

  const workforce = getMaxWorkforce(region);
  const totalPeople = Math.round(workforce * (allocatedSlots / WORKFORCE_SLOT_COUNT));
  const perHex = Math.floor(totalPeople / matching.length);
  let remainder = totalPeople - perHex * matching.length;
  for (const hex of matching) {
    hex.assignedWorkers = perHex + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
  }
}

/**
 * Computes next-turn population for a region:
 * - Fast percentage growth at low populations (up to ~18% per turn).
 * - Severely damped around POPULATION_SOFT_CAP (2500).
 * - Strictly capped below 5000 (POPULATION_HARD_CAP = 4999) regardless of buffs.
 */
export function calculateNextPopulation(
  currentPop: number,
  foodAvailable: number,
  taxRate: number = 1.0,
  settlementTier: SettlementTier = 'village',
  buffMultiplier: number = 1.0
): number {
  const clampedCurrent = Math.max(50, Math.min(POPULATION_HARD_CAP, Math.floor(currentPop)));
  const foodRequired = Math.max(5, Math.ceil(clampedCurrent / 100));

  if (foodAvailable < foodRequired) {
    const deficitRatio = (foodRequired - foodAvailable) / foodRequired;
    const loss = Math.max(5, Math.floor(clampedCurrent * (0.04 + 0.1 * deficitRatio)));
    return Math.max(50, clampedCurrent - loss);
  }

  const tierBonus = settlementTier === 'city' ? 1.15 : settlementTier === 'town' ? 1.05 : 1.0;
  const taxFactor = Math.max(0.4, 1.2 - taxRate * 0.25);

  let growthRate: number;
  if (clampedCurrent < POPULATION_SOFT_CAP) {
    // High % growth at low pop, tapering sharply as pop approaches 2500
    const roomToSoftCap = Math.max(0, 1 - clampedCurrent / POPULATION_SOFT_CAP);
    growthRate = 0.18 * Math.pow(roomToSoftCap, 1.75) + 0.002;
  } else {
    // Extremely nerfed above 2500, asymptotically approaching 4999
    const roomToHardCap = Math.max(0, 1 - clampedCurrent / POPULATION_HARD_CAP);
    growthRate = 0.004 * Math.pow(roomToHardCap, 2.0);
  }

  const delta = Math.max(
    clampedCurrent >= POPULATION_HARD_CAP ? 0 : 1,
    Math.floor(clampedCurrent * growthRate * tierBonus * taxFactor * Math.max(0.5, buffMultiplier))
  );

  return Math.min(POPULATION_HARD_CAP, clampedCurrent + delta);
}

export interface RegionTurnEconomyResult {
  produced: ResourcePool;
  foodConsumed: number;
  netFood: number;
}

export function calculateRegionTurnEconomy(
  region: RegionState,
  regionHexes: OverviewHex[]
): RegionTurnEconomyResult {
  const produced = createEmptyResourcePool();
  if (!region.settlementTier) {
    return { produced, foodConsumed: 0, netFood: 0 };
  }

  const popTaxFactor = Math.max(0.5, region.population / 500);
  const baseTax = SETTLEMENT_BASE_TAX[region.settlementTier] ?? 25;
  const taxMoney = Math.round(
    baseTax * popTaxFactor * region.taxRate * getDefenseTaxMultiplier(region.defenseTier)
  );
  produced.money += taxMoney;

  const workforce = getMaxWorkforce(region);
  const industries = getRegionIndustries(region, regionHexes);

  for (const item of industries) {
    if (item.allocatedSlots <= 0) continue;
    const assignedPeople = workforce * (item.allocatedSlots / WORKFORCE_SLOT_COUNT);
    const effectiveUnits = assignedPeople / 25;

    switch (item.industry) {
      case 'lumber_camp':
        produced.lumber += Math.max(1, Math.round(effectiveUnits * 4));
        break;
      case 'quarry':
        produced.stone += Math.max(1, Math.round(effectiveUnits * 3));
        break;
      case 'iron_mine':
        produced.iron += Math.max(1, Math.round(effectiveUnits * 3));
        break;
      case 'gold_mine':
        produced.money += Math.max(1, Math.round(effectiveUnits * 15));
        break;
      case 'wheat_farm': {
        const amt = Math.max(1, Math.round(effectiveUnits * 6));
        produced.grain += amt;
        produced.food += amt;
        break;
      }
      case 'cow_farm':
        produced.cattle += Math.max(1, Math.round(effectiveUnits * 3));
        produced.food += Math.max(1, Math.round(effectiveUnits * 7));
        break;
      case 'sheep_farm':
        produced.sheep += Math.max(1, Math.round(effectiveUnits * 3));
        produced.food += Math.max(1, Math.round(effectiveUnits * 5));
        break;
      case 'horse_farm':
        produced.horses += Math.max(1, Math.round(effectiveUnits * 2));
        break;
    }
  }

  const foodConsumed = Math.max(5, Math.ceil(region.population / 100));
  return {
    produced,
    foodConsumed,
    netFood: produced.food - foodConsumed,
  };
}

export function assignIndustryWorkforce(
  region: RegionState,
  regionHexes: OverviewHex[],
  industry: OverviewIndustryType,
  deltaSlots: number
): boolean {
  if (!Number.isFinite(deltaSlots) || deltaSlots === 0) return false;
  const counts = getRegionIndustryCounts(regionHexes);
  const locationCount = counts[industry] ?? 0;
  if (locationCount <= 0) return false;

  const maxSlots = getIndustryMaxSlots(locationCount);
  const currentSlots = getAllocatedSlotsForIndustry(region, industry, locationCount);
  const nextSlots = currentSlots + Math.trunc(deltaSlots);

  if (nextSlots < 0 || nextSlots > maxSlots) return false;

  const currentTotal = getTotalAllocatedSlots(region, regionHexes);
  const nextTotal = currentTotal - currentSlots + nextSlots;
  if (nextTotal > WORKFORCE_SLOT_COUNT) return false;

  if (!region.industryAllocations) {
    region.industryAllocations = {};
  }
  region.industryAllocations[industry] = nextSlots;
  syncHexAssignedWorkersForIndustry(region, regionHexes, industry, nextSlots);
  return true;
}

export function setIndustryWorkforceSlots(
  region: RegionState,
  regionHexes: OverviewHex[],
  industry: OverviewIndustryType,
  targetSlots: number
): boolean {
  const counts = getRegionIndustryCounts(regionHexes);
  const locationCount = counts[industry] ?? 0;
  if (locationCount <= 0) return false;
  const currentSlots = getAllocatedSlotsForIndustry(region, industry, locationCount);
  const clampedTarget = Math.max(0, Math.min(getIndustryMaxSlots(locationCount), Math.trunc(targetSlots)));
  if (clampedTarget === currentSlots) return false;
  return assignIndustryWorkforce(region, regionHexes, industry, clampedTarget - currentSlots);
}

export function assignWorkersToHex(
  region: RegionState,
  regionHexes: OverviewHex[],
  targetHex: OverviewHex,
  delta: number
): boolean {
  const industry = getIndustryForHex(targetHex);
  if (!industry) return false;
  return assignIndustryWorkforce(region, regionHexes, industry, delta);
}

export function setHexAgricultureOption(
  targetHex: OverviewHex,
  option: AgricultureOption
): boolean {
  if (!targetHex.isAgriculturalPlot) return false;
  targetHex.agricultureOption = option;
  return true;
}

export function tradeWithMerchant(
  player: OverviewPlayer,
  resource: Exclude<OverviewResourceType, 'money'>,
  amount: number,
  action: 'buy' | 'sell'
): boolean {
  if (amount <= 0 || !Number.isFinite(amount)) return false;
  const qty = Math.floor(amount);
  const price = MERCHANT_PRICES[resource];
  if (!price) return false;

  if (action === 'buy') {
    const totalCost = qty * price.buy;
    if (player.resources.money < totalCost) return false;
    player.resources.money -= totalCost;
    player.resources[resource] += qty;
    return true;
  }

  if (player.resources[resource] < qty) return false;
  player.resources[resource] -= qty;
  player.resources.money += qty * price.sell;
  return true;
}

export function recruitSquad(
  player: OverviewPlayer,
  region: RegionState,
  creatureType: CreatureType,
  army: OverviewArmy
): boolean {
  if (region.ownerPlayerId !== player.id) return false;
  if (army.ownerPlayerId !== player.id) return false;
  if (army.squads.length >= MAX_SQUADS_PER_ARMY) return false;

  const unitDef = RECRUITABLE_UNITS.find((u) => u.creatureType === creatureType);
  if (!unitDef) return false;

  if (
    player.resources.money < unitDef.money ||
    player.resources.lumber < unitDef.lumber ||
    player.resources.iron < unitDef.iron ||
    player.resources.horses < unitDef.horses ||
    region.population - unitDef.populationCost < 50
  ) {
    return false;
  }

  player.resources.money -= unitDef.money;
  player.resources.lumber -= unitDef.lumber;
  player.resources.iron -= unitDef.iron;
  player.resources.horses -= unitDef.horses;
  region.population -= unitDef.populationCost;

  army.squads.push({
    creatureType: unitDef.creatureType,
    count: unitDef.defaultCount,
    hpPercent: 1.0,
  });
  return true;
}

export interface DefenseUpgradeCost {
  nextTier: DefenseStructureTier;
  money: number;
  lumber: number;
  stone: number;
  iron: number;
}

export const DEFENSE_UPGRADE_COSTS: Partial<Record<DefenseStructureTier, DefenseUpgradeCost>> = {
  none: { nextTier: 'palisade', money: 80, lumber: 20, stone: 0, iron: 0 },
  palisade: { nextTier: 'keep', money: 160, lumber: 15, stone: 25, iron: 5 },
  keep: { nextTier: 'castle', money: 300, lumber: 20, stone: 50, iron: 15 },
};

export function upgradeDefenseStructure(
  player: OverviewPlayer,
  region: RegionState
): boolean {
  if (region.ownerPlayerId !== player.id) return false;
  const cost = DEFENSE_UPGRADE_COSTS[region.defenseTier];
  if (!cost) return false;

  if (
    player.resources.money < cost.money ||
    player.resources.lumber < cost.lumber ||
    player.resources.stone < cost.stone ||
    player.resources.iron < cost.iron
  ) {
    return false;
  }

  player.resources.money -= cost.money;
  player.resources.lumber -= cost.lumber;
  player.resources.stone -= cost.stone;
  player.resources.iron -= cost.iron;
  region.defenseTier = cost.nextTier;
  return true;
}
