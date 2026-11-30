import { Container, Graphics, Spritesheet, Text } from 'pixi.js';
import { BattleResult } from '../../battle/battle-types';
import {
  computeArmyLossesFromResult,
  renderArmyLossesColumn,
} from '../../ui/post-battle-panel';
import { createOverviewButton, OverviewUiButton } from './overview-ui-helpers';

export interface BattlePromptInfo {
  attackerName: string;
  defenderName: string;
  attackerSquadCount: number;
  defenderSquadCount: number;
  regionName?: string;
}

export interface BattlePromptCallbacks {
  onQuickBattle: () => void;
  onFightOnBattlefield: () => void;
  onCancel: () => void;
  onAcceptOutcome: () => void;
  onViewBattle: () => void;
  onRefuseOutcome: () => void;
}

const PROMPT_W = 820;
const PROMPT_H = 580;
const SUMMARY_W = 1100;
const SUMMARY_H = 740;
const BACKDROP_BLEED = 200;

export class OverviewBattlePromptPanel {
  public readonly container = new Container();
  public readonly backdrop = new Graphics();
  public readonly dialogGroup = new Container();
  private readonly panelBg = new Graphics();
  private readonly titleText: Text;
  private readonly bodyText: Text;

  private readonly promptGroup = new Container();
  private readonly summaryGroup = new Container();
  public readonly summaryReportGraphics = new Graphics();
  public readonly summaryReportContainer = new Container();

  public currentPanelWidth: number = PROMPT_W;
  public currentPanelHeight: number = PROMPT_H;
  public viewportWidth: number = 1920;
  public viewportHeight: number = 1080;

  public readonly quickBattleButton: OverviewUiButton;
  public readonly fightOnBattlefieldButton: OverviewUiButton;
  public readonly cancelButton: OverviewUiButton;

  public readonly acceptOutcomeButton: OverviewUiButton;
  public readonly viewBattleButton: OverviewUiButton;
  public readonly refuseOutcomeButton: OverviewUiButton;

  private unitsSheet?: Spritesheet;

  constructor(
    parent: Container,
    callbacks: BattlePromptCallbacks,
    unitsSheet?: Spritesheet
  ) {
    this.unitsSheet = unitsSheet;
    this.container.label = 'OverviewBattlePromptPanel';
    this.container.visible = false;

    this.backdrop.label = 'BattlePromptBackdrop';
    this.backdrop.eventMode = 'static';
    this.dialogGroup.label = 'BattlePromptDialog';

    this.titleText = new Text({
      text: 'Battle Engagement',
      style: {
        fill: '#f5d46f',
        fontSize: 36,
        fontWeight: 'bold',
      },
    });
    this.titleText.anchor.set(0.5, 0);

    this.bodyText = new Text({
      text: '',
      style: {
        fill: '#e3ebf5',
        fontSize: 24,
        lineHeight: 38,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: PROMPT_W - 80,
      },
    });
    this.bodyText.anchor.set(0.5, 0);

    // Prompt mode buttons (positioned relative to dialogGroup origin 0,0)
    const btnW = 540;
    const btnH = 68;
    const btnX = (PROMPT_W - btnW) / 2;

    this.quickBattleButton = createOverviewButton(
      'Quick Battle',
      btnW,
      btnH,
      () => callbacks.onQuickBattle(),
      { fillColor: 0x2c4b6e, fontSize: 24 }
    );
    this.quickBattleButton.container.position.set(btnX, 282);

    this.fightOnBattlefieldButton = createOverviewButton(
      'Fight on the Battlefield',
      btnW,
      btnH,
      () => callbacks.onFightOnBattlefield(),
      { fillColor: 0x6b2c2c, fontSize: 24 }
    );
    this.fightOnBattlefieldButton.container.position.set(btnX, 368);

    const cancelW = 280;
    const cancelH = 54;
    this.cancelButton = createOverviewButton(
      'Cancel',
      cancelW,
      cancelH,
      () => callbacks.onCancel(),
      { fillColor: 0x243040, borderColor: 0x7c8a99, fontSize: 21 }
    );
    this.cancelButton.container.position.set((PROMPT_W - cancelW) / 2, 468);

    this.promptGroup.addChild(
      this.quickBattleButton.container,
      this.fightOnBattlefieldButton.container,
      this.cancelButton.container
    );

    // Quick battle summary mode (2-column post-battle report + bottom buttons, relative to dialogGroup origin 0,0)
    const summaryBtnY = SUMMARY_H - 84;
    const summaryBtnH = 58;

    this.acceptOutcomeButton = createOverviewButton(
      'Accept Outcome',
      310,
      summaryBtnH,
      () => callbacks.onAcceptOutcome(),
      { fillColor: 0x255c3e, fontSize: 19 }
    );
    this.acceptOutcomeButton.container.position.set(36, summaryBtnY);

    this.viewBattleButton = createOverviewButton(
      'View Battle (Replay)',
      310,
      summaryBtnH,
      () => callbacks.onViewBattle(),
      { fillColor: 0x2c4b6e, fontSize: 19 }
    );
    this.viewBattleButton.container.position.set(364, summaryBtnY);

    this.refuseOutcomeButton = createOverviewButton(
      'Refuse Outcome (Fight Manually)',
      372,
      summaryBtnH,
      () => callbacks.onRefuseOutcome(),
      { fillColor: 0x6b2c2c, borderColor: 0xe67e73, fontSize: 18 }
    );
    this.refuseOutcomeButton.container.position.set(692, summaryBtnY);

    this.summaryGroup.addChild(
      this.summaryReportGraphics,
      this.summaryReportContainer,
      this.acceptOutcomeButton.container,
      this.viewBattleButton.container,
      this.refuseOutcomeButton.container
    );
    this.summaryGroup.visible = false;

    this.dialogGroup.addChild(
      this.panelBg,
      this.titleText,
      this.bodyText,
      this.promptGroup,
      this.summaryGroup
    );

    this.container.addChild(this.backdrop, this.dialogGroup);

    this.redrawBackdrop();
    this.applyPanelDimensions(PROMPT_W, PROMPT_H);
    parent.addChild(this.container);
  }

  public setUnitsSpritesheet(unitsSheet?: Spritesheet): void {
    this.unitsSheet = unitsSheet;
  }

  private redrawBackdrop(): void {
    this.backdrop
      .clear()
      .rect(
        -BACKDROP_BLEED,
        -BACKDROP_BLEED,
        this.viewportWidth + BACKDROP_BLEED * 2,
        this.viewportHeight + BACKDROP_BLEED * 2
      )
      .fill({ color: 0x05080d, alpha: 0.72 });
  }

  private centerDialog(): void {
    const x = Math.round((this.viewportWidth - this.currentPanelWidth) / 2);
    const y = Math.round((this.viewportHeight - this.currentPanelHeight) / 2);
    this.dialogGroup.position.set(x, y);
  }

  public resize(viewportWidth: number, viewportHeight: number): void {
    this.viewportWidth = Math.max(1920, Math.ceil(viewportWidth));
    this.viewportHeight = Math.max(1080, Math.ceil(viewportHeight));
    this.redrawBackdrop();
    this.centerDialog();
  }

  private applyPanelDimensions(width: number, height: number): void {
    this.currentPanelWidth = width;
    this.currentPanelHeight = height;

    this.panelBg.clear();
    this.panelBg
      .roundRect(0, 0, width, height, 14)
      .fill({ color: 0x111924, alpha: 0.98 })
      .stroke({ width: 3, color: 0xd4af37, alpha: 0.95 });

    this.titleText.position.set(width / 2, 30);
    this.bodyText.style.wordWrapWidth = width - 80;
    this.bodyText.position.set(width / 2, 86);
    this.centerDialog();
  }

  public showPrompt(info: BattlePromptInfo): void {
    this.applyPanelDimensions(PROMPT_W, PROMPT_H);
    this.titleText.text = 'Battle Engagement';
    this.titleText.style.fill = '#f5d46f';

    const locationLine = info.regionName ? `Location: ${info.regionName}\n` : '';
    this.bodyText.text =
      `${locationLine}` +
      `${info.attackerName} (${info.attackerSquadCount} squads)\n` +
      `vs\n` +
      `${info.defenderName} (${info.defenderSquadCount} squads)`;

    this.promptGroup.visible = true;
    this.summaryGroup.visible = false;
    this.container.visible = true;
  }

  public showQuickBattleSummary(
    info: BattlePromptInfo,
    result: BattleResult
  ): void {
    this.applyPanelDimensions(SUMMARY_W, SUMMARY_H);

    const victorLabel =
      result.victorArmyIndex === 0
        ? 'VICTORY!'
        : result.victorArmyIndex === 1
          ? 'DEFEAT'
          : 'DRAW';
    this.titleText.text = `Quick Battle — ${victorLabel}`;
    this.titleText.style.fill =
      result.victorArmyIndex === 0
        ? '#5fe08d'
        : result.victorArmyIndex === 1
          ? '#ff7070'
          : '#f5d46f';

    const locationPrefix = info.regionName ? `${info.regionName} · ` : '';
    this.bodyText.text = `${locationPrefix}Turns: ${result.turnsTaken}`;

    this.summaryReportGraphics.clear();
    this.summaryReportContainer.removeChildren().forEach((c) => c.destroy({ children: true }));

    // Central Vertical Divider (local to dialogGroup)
    const headerY = 132;
    this.summaryReportGraphics
      .moveTo(SUMMARY_W * 0.5, headerY)
      .lineTo(SUMMARY_W * 0.5, SUMMARY_H - 102)
      .stroke({ width: 2, color: 0x3b424f, alpha: 0.7 });

    const colWidth = 490;
    const colLeftX = 36;
    const colRightX = SUMMARY_W * 0.5 + 24;

    const p1Summary = computeArmyLossesFromResult(0, result, info.attackerName);
    const p2Summary = computeArmyLossesFromResult(1, result, info.defenderName);

    renderArmyLossesColumn(
      this.summaryReportGraphics,
      this.summaryReportContainer,
      p1Summary,
      colLeftX,
      headerY,
      colWidth,
      0,
      this.unitsSheet,
      11
    );
    renderArmyLossesColumn(
      this.summaryReportGraphics,
      this.summaryReportContainer,
      p2Summary,
      colRightX,
      headerY,
      colWidth,
      1,
      this.unitsSheet,
      11
    );

    this.promptGroup.visible = false;
    this.summaryGroup.visible = true;
    this.container.visible = true;
  }

  public hide(): void {
    this.container.visible = false;
  }

  public isVisible(): boolean {
    return this.container.visible;
  }

  public destroy(): void {
    this.container.destroy({ children: true });
  }
}
