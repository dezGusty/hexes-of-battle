import { Coords } from '../shared';

export type BattleLogCategory =
  | 'turn'
  | 'move'
  | 'attack'
  | 'skill'
  | 'morale'
  | 'retreat'
  | 'rest'
  | 'death'
  | 'system';

export interface BattleLogEntry {
  id: number;
  timestamp: number;
  turn: number;
  armyIndex: number;
  category: BattleLogCategory;
  /** Whether this entry is shown in the in-game player-facing Battle Report panel */
  playerVisible: boolean;
  /** Human-readable message for in-game display / quick inspection */
  message: string;
  /** Optional sub-lines (e.g., primary hit + collateral damage lines under a volley/skill) */
  details?: string[];
  /** Structured debug payload (coordinates, random rolls, armor/defense values, retreat failure reasons, etc.) */
  debug?: Record<string, unknown>;
}

export interface BattleLogExportPayload {
  version: number;
  exportedAt: string;
  armyNames: [string, string];
  mapSize: { width: number; height: number };
  totalEntries: number;
  entries: BattleLogEntry[];
}

export function formatCoords(c?: Coords | null): string {
  if (!c) return '[?,?]';
  return `[${c.x},${c.y}]`;
}

export class BattleLog {
  private entries: BattleLogEntry[] = [];
  private nextId: number = 1;
  private listeners: Set<(entry: BattleLogEntry) => void> = new Set();

  public armyNames: [string, string] = ['player1', 'player2'];
  public mapWidth: number = 0;
  public mapHeight: number = 0;

  public clear(): void {
    this.entries = [];
    this.nextId = 1;
    this.notifyListeners(null);
  }

  public addEntry(input: Omit<BattleLogEntry, 'id' | 'timestamp'>): BattleLogEntry {
    const entry: BattleLogEntry = {
      ...input,
      id: this.nextId++,
      timestamp: Date.now(),
    };
    this.entries.push(entry);
    this.notifyListeners(entry);
    return entry;
  }

  public getAllEntries(): readonly BattleLogEntry[] {
    return this.entries;
  }

  public getPlayerVisibleEntries(): BattleLogEntry[] {
    return this.entries.filter((e) => e.playerVisible);
  }

  /**
   * Flattens player-visible entries and their sub-lines into display lines for the in-game panel.
   */
  public getDisplayLines(): string[] {
    const lines: string[] = [];
    for (const entry of this.entries) {
      if (!entry.playerVisible) continue;
      lines.push(entry.message);
      if (entry.details && entry.details.length > 0) {
        for (const d of entry.details) {
          lines.push(d);
        }
      }
    }
    return lines;
  }

  public subscribe(listener: (entry: BattleLogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(entry: BattleLogEntry | null): void {
    for (const listener of this.listeners) {
      try {
        listener(
          entry ?? {
            id: 0,
            timestamp: Date.now(),
            turn: 0,
            armyIndex: 0,
            category: 'system',
            playerVisible: false,
            message: '',
          }
        );
      } catch {
        // Ignore UI listener errors
      }
    }
  }

  public toExportPayload(): BattleLogExportPayload {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      armyNames: [...this.armyNames] as [string, string],
      mapSize: { width: this.mapWidth, height: this.mapHeight },
      totalEntries: this.entries.length,
      entries: this.entries.map((e) => ({
        ...e,
        details: e.details ? [...e.details] : undefined,
        debug: e.debug ? { ...e.debug } : undefined,
      })),
    };
  }

  public toJson(pretty: boolean = true): string {
    return JSON.stringify(this.toExportPayload(), null, pretty ? 2 : 0);
  }
}

/**
 * Triggers a JSON file download in browser environments (returns the serialized JSON string).
 */
export function exportBattleLogToJsonFile(
  battleLog: BattleLog,
  filename?: string
): string {
  const json = battleLog.toJson(true);
  if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const safeTs = new Date().toISOString().replace(/[:.]/g, '-');
    const name = filename ?? `battle-report-${safeTs}.json`;
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body?.appendChild?.(a);
    a.click?.();
    document.body?.removeChild?.(a);
    setTimeout(() => URL.revokeObjectURL?.(url), 1000);
  }
  return json;
}
