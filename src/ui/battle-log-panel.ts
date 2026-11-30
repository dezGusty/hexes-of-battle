import { ButtonOptions, FancyButton } from '@pixi/ui';
import { Container, Graphics, Text } from 'pixi.js';
import { BattleLog, exportBattleLogToJsonFile } from '../battle/battle-log';
import { bindButtonUISound } from '../battle/ui-sounds';
import { drawMetallicRivet } from './medieval-ui-decorations';

/**
 * Collapsible Battle Report panel anchored above the bottom UnitStatsPanel.
 * - Hidden by default, toggled via a pen-and-paper button with inverted arrows (▲ closed / ▼ open).
 * - Wide and compact height with Up/Down scroll buttons + scrollbar thumb to browse earlier events.
 * - Includes a Save button that exports the full debug + player BattleLog to a JSON file.
 */
export class BattleLogPanel {
  public static readonly TOGGLE_WIDTH = 68;
  public static readonly TOGGLE_HEIGHT = 44;
  public static readonly PANEL_WIDTH = 1320;
  public static readonly PANEL_HEIGHT = 192;
  public static readonly VISIBLE_LINES = 6;

  public readonly container = new Container();
  public readonly toggleButton: FancyButton;
  public readonly panelContainer = new Container();
  public readonly scrollUpButton: FancyButton;
  public readonly scrollDownButton: FancyButton;
  public readonly saveButton: FancyButton;
  public readonly toggleArrowText: Text;
  public readonly lineTexts: Text[] = [];

  private readonly battleLog: BattleLog;
  private readonly scrollbarTrack = new Graphics();
  private readonly scrollbarThumb = new Graphics();
  private readonly statusText: Text;
  private unsubscribeLog?: () => void;

  private _isPanelVisible: boolean = false;
  private scrollOffset: number = 0; // 0 = pinned to newest bottom entries; >0 = scrolled up by N lines
  private allLines: string[] = [];

  public onExportJson?: (json: string) => void;

  private static readonly BUTTON_STYLE: ButtonOptions = {
    defaultView: 'btn_simple.png',
    hoverView: 'btn_simple_hover.png',
    pressedView: 'btn_simple_click.png',
    nineSliceSprite: [7, 7, 7, 7],
  };

  private static readonly SMALL_BUTTON_STYLE: ButtonOptions = {
    defaultView: 'thin_button_2_normal.png',
    hoverView: 'thin_button_2_hover.png',
    pressedView: 'thin_button_2_hover.png',
    nineSliceSprite: [4, 4, 4, 4],
  };

  constructor(parent: Container, battleLog: BattleLog) {
    this.battleLog = battleLog;
    this.container.label = 'BattleLogRoot';

    // 1. Toggle button (pen & paper icon + inverted arrow ▲/▼)
    this.toggleButton = new FancyButton({ ...BattleLogPanel.BUTTON_STYLE });
    this.toggleButton.width = BattleLogPanel.TOGGLE_WIDTH;
    this.toggleButton.height = BattleLogPanel.TOGGLE_HEIGHT;
    this.decorateButton(this.toggleButton, BattleLogPanel.TOGGLE_WIDTH, BattleLogPanel.TOGGLE_HEIGHT);
    this.toggleButton.addChild(this.createPenAndPaperIcon());

    this.toggleArrowText = new Text({
      text: '▲',
      style: {
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 13,
        fill: '#f5e6c4',
        align: 'center',
      },
    });
    this.toggleArrowText.anchor.set(0.5);
    this.toggleArrowText.position.set(51, 22);
    this.toggleArrowText.eventMode = 'none';
    this.toggleButton.addChild(this.toggleArrowText);

    this.toggleButton.onPress.connect(() => {
      this.toggle();
    });
    bindButtonUISound(this.toggleButton);
    this.container.addChild(this.toggleButton);

    // 2. Wide, compact collapsible battle log panel (hidden by default)
    this.panelContainer.label = 'BattleLogPanel';
    this.panelContainer.visible = false;
    this.panelContainer.eventMode = 'static';
    this.panelContainer.on('pointerdown', (e) => e.stopPropagation());
    this.panelContainer.on('pointerup', (e) => e.stopPropagation());
    this.panelContainer.on('pointertap', (e) => e.stopPropagation());

    const pw = BattleLogPanel.PANEL_WIDTH;
    const ph = BattleLogPanel.PANEL_HEIGHT;

    const bg = new Graphics();
    bg.roundRect(0, 0, pw, ph, 8)
      .fill({ color: 0x12100d, alpha: 0.93 })
      .stroke({ width: 2.2, color: 0xd4af37, alpha: 0.92 });
    // Subtle header divider line
    bg.moveTo(12, 38)
      .lineTo(pw - 12, 38)
      .stroke({ width: 1.2, color: 0x9b7624, alpha: 0.65 });
    bg.eventMode = 'static';
    bg.on('pointerdown', (e) => e.stopPropagation());
    bg.on('pointerup', (e) => e.stopPropagation());
    bg.on('pointertap', (e) => e.stopPropagation());
    this.panelContainer.addChild(bg);

    const headerTitle = new Text({
      text: 'Battle Report',
      style: {
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 17,
        fontWeight: 'bold',
        fill: '#ffe285',
      },
    });
    headerTitle.position.set(16, 10);
    headerTitle.eventMode = 'none';
    this.panelContainer.addChild(headerTitle);

    this.statusText = new Text({
      text: 'No battle events yet.',
      style: {
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 13,
        fill: '#a69a82',
      },
    });
    this.statusText.position.set(160, 12);
    this.statusText.eventMode = 'none';
    this.panelContainer.addChild(this.statusText);

    // Save JSON button
    this.saveButton = new FancyButton({ ...BattleLogPanel.SMALL_BUTTON_STYLE });
    this.saveButton.position.set(pw - 156, 6);
    this.saveButton.width = 96;
    this.saveButton.height = 28;
    this.saveButton.text = new Text({
      text: 'Save JSON',
      style: {
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 13,
        fontWeight: 'bold',
        fill: '#ffe885',
        align: 'center',
      },
    });
    this.saveButton.onPress.connect(() => {
      this.exportLog();
    });
    bindButtonUISound(this.saveButton);
    this.panelContainer.addChild(this.saveButton);

    // Scroll Up / Down buttons + scrollbar track & thumb
    const scrollColX = pw - 42;
    this.scrollUpButton = new FancyButton({ ...BattleLogPanel.SMALL_BUTTON_STYLE });
    this.scrollUpButton.position.set(scrollColX, 44);
    this.scrollUpButton.width = 30;
    this.scrollUpButton.height = 28;
    this.scrollUpButton.text = new Text({
      text: '▲',
      style: { fontFamily: 'Modern Antiqua, Georgia, serif', fontSize: 13, fill: '#f5e6c4', align: 'center' },
    });
    this.scrollUpButton.onPress.connect(() => this.scrollUp(2));
    bindButtonUISound(this.scrollUpButton);
    this.panelContainer.addChild(this.scrollUpButton);

    this.scrollDownButton = new FancyButton({ ...BattleLogPanel.SMALL_BUTTON_STYLE });
    this.scrollDownButton.position.set(scrollColX, ph - 36);
    this.scrollDownButton.width = 30;
    this.scrollDownButton.height = 28;
    this.scrollDownButton.text = new Text({
      text: '▼',
      style: { fontFamily: 'Modern Antiqua, Georgia, serif', fontSize: 13, fill: '#f5e6c4', align: 'center' },
    });
    this.scrollDownButton.onPress.connect(() => this.scrollDown(2));
    bindButtonUISound(this.scrollDownButton);
    this.panelContainer.addChild(this.scrollDownButton);

    this.scrollbarTrack.eventMode = 'none';
    this.scrollbarThumb.eventMode = 'none';
    this.panelContainer.addChild(this.scrollbarTrack, this.scrollbarThumb);

    // Log text lines
    for (let i = 0; i < BattleLogPanel.VISIBLE_LINES; i++) {
      const lineText = new Text({
        text: '',
        style: {
          fontFamily: 'Modern Antiqua, Georgia, serif',
          fontSize: 14,
          fill: '#f0e6d2',
          align: 'left',
        },
      });
      lineText.position.set(16, 46 + i * 23);
      lineText.eventMode = 'none';
      this.panelContainer.addChild(lineText);
      this.lineTexts.push(lineText);
    }

    this.container.addChild(this.panelContainer);
    parent.addChild(this.container);

    this.layoutAboveUnitStats(40, 936, 1840);
    this.unsubscribeLog = this.battleLog.subscribe(() => {
      this.refresh();
    });
    this.refresh();
  }

  private decorateButton(btn: FancyButton, w: number, h: number): void {
    const g = new Graphics();
    g.eventMode = 'none';
    g.roundRect(0, 0, w, h, 4).stroke({ width: 1.8, color: 0x9b7624, alpha: 0.9 });
    drawMetallicRivet(g, 5, 5, 1.8, 0xd4af37);
    drawMetallicRivet(g, w - 5, 5, 1.8, 0xd4af37);
    drawMetallicRivet(g, 5, h - 5, 1.8, 0xd4af37);
    drawMetallicRivet(g, w - 5, h - 5, 1.8, 0xd4af37);
    btn.addChild(g);
  }

  /**
   * Dedicated vector icon depicting a parchment paper sheet with ruled lines and a diagonal pen/quill.
   */
  private createPenAndPaperIcon(): Graphics {
    const g = new Graphics();
    g.label = 'BattleLogPenPaperIcon';
    g.eventMode = 'none';

    // Paper sheet
    g.roundRect(11, 9, 19, 25, 2)
      .fill({ color: 0xf5e6c4, alpha: 0.96 })
      .stroke({ width: 1.4, color: 0x2b1e12, alpha: 0.95 });

    // Ruled text lines on paper
    g.moveTo(14, 15).lineTo(26, 15).stroke({ width: 1.3, color: 0x6b5335, alpha: 0.85 });
    g.moveTo(14, 20).lineTo(25, 20).stroke({ width: 1.3, color: 0x6b5335, alpha: 0.85 });
    g.moveTo(14, 25).lineTo(22, 25).stroke({ width: 1.3, color: 0x6b5335, alpha: 0.85 });

    // Diagonal pen/quill resting across the lower-right corner
    g.moveTo(22, 31)
      .lineTo(35, 14)
      .stroke({ width: 4.0, color: 0x1a120b, cap: 'round', alpha: 0.95 });
    g.moveTo(22, 31)
      .lineTo(35, 14)
      .stroke({ width: 2.2, color: 0xe5c158, cap: 'round', alpha: 1.0 });
    // Dark nib tip
    g.circle(21.5, 31.6, 1.4).fill({ color: 0x1a120b, alpha: 1.0 });

    return g;
  }

  public isVisible(): boolean {
    return this._isPanelVisible;
  }

  public setVisible(visible: boolean): void {
    this._isPanelVisible = visible;
    this.panelContainer.visible = visible;
    // Inverted arrows for bottom-anchored drawer: ▲ when closed (opens upward), ▼ when open
    this.toggleArrowText.text = visible ? '▼' : '▲';
    if (visible) {
      this.refresh();
    }
  }

  public toggle(): boolean {
    this.setVisible(!this._isPanelVisible);
    return this._isPanelVisible;
  }

  public getScrollOffset(): number {
    return this.scrollOffset;
  }

  public scrollUp(lines: number = 1): void {
    const maxOffset = Math.max(0, this.allLines.length - BattleLogPanel.VISIBLE_LINES);
    this.scrollOffset = Math.min(maxOffset, this.scrollOffset + lines);
    this.renderVisibleLines();
  }

  public scrollDown(lines: number = 1): void {
    this.scrollOffset = Math.max(0, this.scrollOffset - lines);
    this.renderVisibleLines();
  }

  public exportLog(): string {
    const json = exportBattleLogToJsonFile(this.battleLog);
    this.onExportJson?.(json);
    return json;
  }

  public refresh(): void {
    this.allLines = this.battleLog.getDisplayLines();
    const maxOffset = Math.max(0, this.allLines.length - BattleLogPanel.VISIBLE_LINES);
    if (this.scrollOffset > maxOffset) {
      this.scrollOffset = maxOffset;
    }

    const totalDebug = this.battleLog.getAllEntries().length;
    this.statusText.text =
      this.allLines.length > 0
        ? `${this.allLines.length} lines (${totalDebug} total logged events)`
        : 'No combat events yet.';

    this.renderVisibleLines();
  }

  private renderVisibleLines(): void {
    const total = this.allLines.length;
    const vis = BattleLogPanel.VISIBLE_LINES;
    const endIdx = Math.max(0, total - this.scrollOffset);
    const startIdx = Math.max(0, endIdx - vis);
    const slice = this.allLines.slice(startIdx, endIdx);

    for (let i = 0; i < vis; i++) {
      const txt = this.lineTexts[i];
      const line = slice[i] ?? '';
      txt.text = line;
      if (line.startsWith('- ')) {
        txt.style.fill = line.includes('collateral') ? '#ffaa66' : '#cfe3f5';
      } else if (line.includes('eliminated') || line.includes('panicked') || line.includes('routing')) {
        txt.style.fill = '#ff8888';
      } else if (line.includes('retreated')) {
        txt.style.fill = '#ffd166';
      } else {
        txt.style.fill = '#f5e6c4';
      }
    }

    // Update scrollbar track & thumb
    const trackX = BattleLogPanel.PANEL_WIDTH - 31;
    const trackTop = 76;
    const trackH = BattleLogPanel.PANEL_HEIGHT - 116;
    this.scrollbarTrack.clear();
    this.scrollbarTrack
      .roundRect(trackX, trackTop, 8, trackH, 3)
      .fill({ color: 0x2a241b, alpha: 0.9 });

    this.scrollbarThumb.clear();
    const maxOffset = Math.max(0, total - vis);
    const thumbRatio = total > vis ? Math.max(0.2, vis / total) : 1.0;
    const thumbH = Math.max(16, Math.round(trackH * thumbRatio));
    const scrollFraction = maxOffset > 0 ? 1 - this.scrollOffset / maxOffset : 1;
    const thumbY = trackTop + Math.round((trackH - thumbH) * scrollFraction);
    this.scrollbarThumb
      .roundRect(trackX, thumbY, 8, thumbH, 3)
      .fill({ color: 0xd4af37, alpha: 0.9 });
  }

  /**
   * Positions the toggle button and collapsible battle log panel cleanly above the bottom UnitStatsPanel.
   */
  public layoutAboveUnitStats(
    unitPanelX: number,
    unitPanelY: number,
    unitPanelWidth: number = 1840
  ): void {
    const toggleX = Math.round(unitPanelX + 8);
    const toggleY = Math.round(unitPanelY - BattleLogPanel.TOGGLE_HEIGHT - 6);
    this.toggleButton.position.set(toggleX, toggleY);

    const panelX = Math.round(unitPanelX + (unitPanelWidth - BattleLogPanel.PANEL_WIDTH) / 2);
    const panelY = Math.round(toggleY - BattleLogPanel.PANEL_HEIGHT - 6);
    this.panelContainer.position.set(Math.max(8, panelX), Math.max(80, panelY));
  }

  public containsPoint(stageX: number, stageY: number): boolean {
    const tx = this.toggleButton.position.x;
    const ty = this.toggleButton.position.y;
    if (
      this.toggleButton.visible &&
      stageX >= tx &&
      stageX <= tx + BattleLogPanel.TOGGLE_WIDTH &&
      stageY >= ty &&
      stageY <= ty + BattleLogPanel.TOGGLE_HEIGHT
    ) {
      return true;
    }
    if (this._isPanelVisible && this.panelContainer.visible) {
      const px = this.panelContainer.position.x;
      const py = this.panelContainer.position.y;
      if (
        stageX >= px &&
        stageX <= px + BattleLogPanel.PANEL_WIDTH &&
        stageY >= py &&
        stageY <= py + BattleLogPanel.PANEL_HEIGHT
      ) {
        return true;
      }
    }
    return false;
  }

  public destroy(): void {
    this.unsubscribeLog?.();
    this.unsubscribeLog = undefined;
    this.container.removeFromParent();
    this.container.destroy({ children: true });
  }
}
