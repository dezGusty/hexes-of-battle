import { Coords } from '../shared';
import { CreatureType } from '../battle/creature';

export type OverviewTerrainType =
  | 'grassland'
  | 'forest'
  | 'swamp'
  | 'hill'
  | 'mountain'
  | 'deep_forest'
  | 'water';

export function isOverviewTerrainPassable(terrain: OverviewTerrainType): boolean {
  return terrain !== 'mountain' && terrain !== 'deep_forest';
}

export type SettlementTier = 'village' | 'town' | 'city';

export type ResourceBuildingType = 'lumber_camp' | 'quarry' | 'iron_mine' | 'gold_mine';

export type AgricultureOption = 'none' | 'wheat' | 'cattle' | 'sheep' | 'horses';

export type OverviewIndustryType =
  | 'wheat_farm'
  | 'cow_farm'
  | 'sheep_farm'
  | 'horse_farm'
  | 'lumber_camp'
  | 'quarry'
  | 'iron_mine'
  | 'gold_mine';

export type DefenseStructureTier = 'none' | 'palisade' | 'keep' | 'castle';

export type OverviewResourceType =
  | 'money'
  | 'food'
  | 'lumber'
  | 'stone'
  | 'iron'
  | 'grain'
  | 'sheep'
  | 'cattle'
  | 'horses';

export type ResourcePool = Record<OverviewResourceType, number>;

export function createEmptyResourcePool(overrides?: Partial<ResourcePool>): ResourcePool {
  return {
    money: 0,
    food: 0,
    lumber: 0,
    stone: 0,
    iron: 0,
    grain: 0,
    sheep: 0,
    cattle: 0,
    horses: 0,
    ...overrides,
  };
}

export type RegionPreset = 'grassland' | 'forest' | 'swamp' | 'water' | 'mountains';

export type OverviewVictoryCondition = 'conquer_all' | 'conquer_80_percent' | 'eliminate_rivals';

export interface OverviewHex {
  coords: Coords;
  regionId: string;
  terrain: OverviewTerrainType;
  elevation?: number;
  isSettlement?: boolean;
  resourceBuilding?: ResourceBuildingType;
  isAgriculturalPlot?: boolean;
  agricultureOption?: AgricultureOption;
  isDefenseHex?: boolean;
  hasRiver?: boolean;
  riverConnections?: Coords[];
  isLake?: boolean;
  hasRoad?: boolean;
  roadConnections?: Coords[];
  hasBridge?: boolean;
  assignedWorkers: number;
}

export interface RegionState {
  id: string;
  name: string;
  gridCoords: Coords;
  preset: RegionPreset;
  ownerPlayerId: string | null;
  settlementTier?: SettlementTier;
  settlementCoords?: Coords;
  population: number;
  maxPopulation: number;
  defenseTier: DefenseStructureTier;
  defenseCoords?: Coords;
  taxRate: number;
  hexCoords: Coords[];
  /** Number of 5% workforce slots (0..20 total across region) assigned to each industry */
  industryAllocations?: Partial<Record<OverviewIndustryType, number>>;
}

export interface ArmySquad {
  creatureType: CreatureType;
  count: number;
  hpPercent: number;
}

export const DEFAULT_ARMY_SIGHT_RANGE = 6;
export const DEFAULT_MERCHANT_MOVEMENT_POINTS = 3;

export interface OverviewMerchant {
  id: string;
  coords: Coords;
  previousCoords?: Coords | null;
  movementPoints: number;
  maxMovementPoints: number;
  /** Set when a merchant stops adjacent to a settlement so it chooses a direction next turn */
  needsDirectionChoice?: boolean;
}

export interface OverviewArmy {
  id: string;
  ownerPlayerId: string | null;
  coords: Coords;
  movementPoints: number;
  maxMovementPoints: number;
  sightRange?: number;
  squads: ArmySquad[];
  isGarrison?: boolean;
  /** Last facing yaw angle (radians, Three.js rotation.y) on the global map */
  facingYaw?: number;
}

export interface OverviewPlayer {
  id: string;
  name: string;
  isAI: boolean;
  color: string;
  banner?: string;
  resources: ResourcePool;
  eliminated: boolean;
}

export interface GlobalPlayerConfig {
  id: string;
  name?: string;
  isAI?: boolean;
  color?: string;
  banner?: string;
}

export interface NeutralFactionConfig {
  name: string;
  color: string;
  banner: string;
}

export interface GlobalConfig {
  players?: GlobalPlayerConfig[] | Record<string, Partial<GlobalPlayerConfig>>;
  enemyFactions?: GlobalPlayerConfig[];
  neutral?: Partial<NeutralFactionConfig>;
  neutralFaction?: Partial<NeutralFactionConfig>;
  playerColors?: Record<string, string>;
  playerBanners?: Record<string, string>;
  merchantMovementPoints?: number;
  merchant_movement_points?: number;
}

export const DEFAULT_NEUTRAL_FACTION: NeutralFactionConfig = {
  name: 'Neutral',
  color: '#8c929a',
  banner: 'banner17.png',
};

export interface RegionNamesConfig {
  reserved: string[];
  common: string[];
}

export interface OverviewCampaignConfig {
  mapRegionWidth: number;
  mapRegionHeight: number;
  victoryCondition: OverviewVictoryCondition;
  seed?: number;
}
