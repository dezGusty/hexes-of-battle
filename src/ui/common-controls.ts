import { ButtonOptions, FancyButton, Slider } from "@pixi/ui";
import { TextStyle, TextStyleOptions, Text, Container, Graphics } from "pixi.js";
import { drawMedievalBestiaryMotif, drawMetallicRivet } from "./medieval-ui-decorations";
import { CPUPersonalityType } from "../battle/cpu-player";
import { bindButtonUISound, bindSliderUISound } from "../battle/ui-sounds";

export interface CPUPersonalityOption {
  value: CPUPersonalityType;
  label: string;
}

export class CPUPersonalityDropdown extends Container {
  public static readonly DEFAULT_OPTIONS: CPUPersonalityOption[] = [
    { value: CPUPersonalityType.DEFENSIVE, label: "Defensive" },
    { value: CPUPersonalityType.AGGRESSIVE, label: "Aggressive" },
    { value: CPUPersonalityType.DUMB, label: "Dumb" },
  ];

  public readonly options: CPUPersonalityOption[];
  public readonly headerButton: FancyButton;
  public readonly menuContainer: Container;
  public readonly optionButtons: FancyButton[] = [];
  public readonly optionButtonsByPersonality: Map<CPUPersonalityType, FancyButton> = new Map();

  public readonly dropdownWidth: number;
  public readonly dropdownHeight: number;
  public readonly itemHeight: number = 36;

  private _selectedPersonality: CPUPersonalityType;
  private _isOpen: boolean = false;
  public onChange?: (personality: CPUPersonalityType) => void;
  private changeListeners: Array<(personality: CPUPersonalityType) => void> = [];

  public constructor(
    buttonStyle: ButtonOptions,
    initialPersonality: CPUPersonalityType = CPUPersonalityType.DEFENSIVE,
    width: number = 140,
    height: number = 40,
    options: CPUPersonalityOption[] = CPUPersonalityDropdown.DEFAULT_OPTIONS
  ) {
    super();
    this.options = options;
    this._selectedPersonality = initialPersonality;
    this.dropdownWidth = width;
    this.dropdownHeight = height;

    this.headerButton = new FancyButton({ ...buttonStyle });
    this.headerButton.width = width;
    this.headerButton.height = height;
    this.headerButton.text = new Text({
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 13,
        fill: "#f5e6c4",
        align: "center",
      },
      text: this.formatHeaderText(),
    });
    this.decorateDropdownButton(this.headerButton, width, height);
    bindButtonUISound(this.headerButton);
    this.headerButton.onPress.connect(() => {
      this.toggle();
    });
    this.addChild(this.headerButton);

    this.menuContainer = new Container();
    this.menuContainer.position.set(0, height + 2);
    this.menuContainer.visible = false;

    const totalMenuHeight = this.options.length * this.itemHeight;
    const menuBg = new Graphics();
    menuBg.roundRect(0, 0, width, totalMenuHeight, 4).fill({ color: 0x1a120b, alpha: 0.96 });
    menuBg.roundRect(0, 0, width, totalMenuHeight, 4).stroke({ width: 1.8, color: 0xd4af37, alpha: 0.9 });
    menuBg.eventMode = "none";
    this.menuContainer.addChild(menuBg);

    this.options.forEach((opt, idx) => {
      const itemBtn = new FancyButton({ ...buttonStyle });
      itemBtn.position.set(0, idx * this.itemHeight);
      itemBtn.width = width;
      itemBtn.height = this.itemHeight;
      itemBtn.text = new Text({
        style: {
          fontFamily: "Modern Antiqua",
          fontSize: 13,
          fill: opt.value === this._selectedPersonality ? "#ffe885" : "#f5e6c4",
          align: "center",
        },
        text: opt.label,
      });
      this.decorateDropdownButton(itemBtn, width, this.itemHeight);
      bindButtonUISound(itemBtn);
      itemBtn.onPress.connect(() => {
        this.selectPersonality(opt.value, true);
        this.close();
      });
      this.menuContainer.addChild(itemBtn);
      this.optionButtons.push(itemBtn);
      this.optionButtonsByPersonality.set(opt.value, itemBtn);
    });

    this.addChild(this.menuContainer);
  }

  private decorateDropdownButton(btn: FancyButton, w: number, h: number): void {
    const g = new Graphics();
    g.eventMode = "none";
    g.roundRect(0, 0, w, h, 4).stroke({ width: 1.5, color: 0x9b7624, alpha: 0.9 });
    drawMetallicRivet(g, 5, 5, 1.5, 0xd4af37);
    drawMetallicRivet(g, w - 5, 5, 1.5, 0xd4af37);
    drawMetallicRivet(g, 5, h - 5, 1.5, 0xd4af37);
    drawMetallicRivet(g, w - 5, h - 5, 1.5, 0xd4af37);
    btn.addChild(g);
  }

  private formatHeaderText(): string {
    const found = this.options.find((o) => o.value === this._selectedPersonality);
    const label = found ? found.label : this._selectedPersonality;
    const arrow = this._isOpen ? "▲" : "▼";
    return `AI: ${label} ${arrow}`;
  }

  private refreshLabels(): void {
    const headerText = this.formatHeaderText();
    if (this.headerButton.textView) {
      this.headerButton.textView.text = headerText;
    } else {
      this.headerButton.text = headerText;
    }

    this.options.forEach((opt, idx) => {
      const btn = this.optionButtons[idx];
      if (!btn) return;
      const isSelected = opt.value === this._selectedPersonality;
      const prefix = isSelected ? "● " : "";
      const textStr = `${prefix}${opt.label}`;
      if (btn.textView) {
        btn.textView.text = textStr;
        if (btn.textView.style) {
          btn.textView.style.fill = isSelected ? "#ffe885" : "#f5e6c4";
        }
      } else {
        btn.text = textStr;
      }
    });
  }

  public get selectedPersonality(): CPUPersonalityType {
    return this._selectedPersonality;
  }

  public set selectedPersonality(val: CPUPersonalityType) {
    this.selectPersonality(val, false);
  }

  public get value(): CPUPersonalityType {
    return this._selectedPersonality;
  }

  public set value(val: CPUPersonalityType) {
    this.selectPersonality(val, false);
  }

  public get isOpen(): boolean {
    return this._isOpen;
  }

  public open(): void {
    this._isOpen = true;
    this.menuContainer.visible = true;
    this.refreshLabels();
  }

  public close(): void {
    this._isOpen = false;
    this.menuContainer.visible = false;
    this.refreshLabels();
  }

  public toggle(): void {
    if (this._isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  public onValueChange(listener: (personality: CPUPersonalityType) => void): void {
    this.changeListeners.push(listener);
  }

  public selectPersonality(personality: CPUPersonalityType, notify: boolean = true): void {
    if (!this.options.some((o) => o.value === personality)) return;
    this._selectedPersonality = personality;
    this.refreshLabels();
    if (notify) {
      this.onChange?.(personality);
      for (const listener of this.changeListeners) {
        listener(personality);
      }
    }
  }

  public containsStagePoint(stageX: number, stageY: number): boolean {
    if (!this.visible) return false;
    const totalH = this._isOpen
      ? this.dropdownHeight + 2 + this.options.length * this.itemHeight
      : this.dropdownHeight;
    return (
      stageX >= this.x &&
      stageX <= this.x + this.dropdownWidth &&
      stageY >= this.y &&
      stageY <= this.y + totalH
    );
  }
}

/**
 * Common tactical UI controls:
 * - Zoom in/out, Zoom slider
 * - Next unit, End turn, Rest action (docked in the Common Actions section of the Battle UI)
 * - Menu, Reset, Auto-Battle toggle & CPU Personality dropdown
 */
export class CommonControls {
  public static readonly DEFAULT_PANEL_ORIGIN = { x: 40, y: 936 };
  public static readonly UNIT_RETREAT_LOCAL_OFFSET = { x: 1380, y: 30 };
  public static readonly REST_LOCAL_OFFSET = { x: 1520, y: 30 };
  public static readonly NEXT_UNIT_LOCAL_OFFSET = { x: 1520, y: 82 };
  public static readonly END_TURN_LOCAL_OFFSET = { x: 1662, y: 26 };

  public static readonly COMMON_ACTIONS_STAGE_ORIGIN = { x: 1560, y: 962 };
  public static readonly UNIT_RETREAT_BUTTON_BOUNDS = { x: 1420, y: 966, width: 132, height: 46 };
  public static readonly REST_BUTTON_BOUNDS = { x: 1560, y: 966, width: 132, height: 46 };
  public static readonly NEXT_UNIT_BUTTON_BOUNDS = { x: 1560, y: 1018, width: 132, height: 46 };
  public static readonly END_TURN_BUTTON_BOUNDS = { x: 1702, y: 962, width: 160, height: 104 };
  public static readonly AUTO_BATTLE_BUTTON_BOUNDS = { x: 4, y: 58, width: 130, height: 40 };
  public static readonly AUTO_BATTLE_DROPDOWN_BOUNDS = { x: 140, y: 58, width: 140, height: 40 };
  public static readonly RETREAT_BUTTON_BOUNDS = { x: 286, y: 58, width: 110, height: 40 };
  public static readonly SURRENDER_BUTTON_BOUNDS = { x: 402, y: 58, width: 120, height: 40 };
  public static readonly EXIT_REPLAY_BUTTON_BOUNDS = { x: 4, y: 58, width: 150, height: 40 };

  public static readonly CAMERA_DROPDOWN_WIDTH = 68;
  public static readonly CAMERA_DROPDOWN_HEIGHT = 44;
  public static readonly CAMERA_PANEL_WIDTH = 752;
  public static readonly CAMERA_PANEL_HEIGHT = 96;

  private panelOrigin: { x: number; y: number } = { ...CommonControls.DEFAULT_PANEL_ORIGIN };

  public menuButton?: FancyButton;
  public autoBattleButton?: FancyButton;
  public autoBattlePersonalityDropdown?: CPUPersonalityDropdown;
  public cpuPersonalityDropdown?: CPUPersonalityDropdown;
  public retreatButton?: FancyButton;
  public surrenderButton?: FancyButton;
  public exitReplayButton?: FancyButton;
  public isAutoBattleEnabled: boolean = false;
  public autoBattlePersonality: CPUPersonalityType = CPUPersonalityType.DEFENSIVE;

  public rotateLeftButton?: FancyButton;
  public rotateRightButton?: FancyButton;
  public zoomInButton?: FancyButton;
  public zoomOutButton?: FancyButton;
  public zoomSlider?: Slider;
  public altitudeUpButton?: FancyButton;
  public altitudeDownButton?: FancyButton;
  public resetCameraButton?: FancyButton;
  public cameraDropdownButton?: FancyButton;
  public cameraControlsPanel?: Container;
  public cameraTooltipContainer?: Container;
  public cameraTooltipText?: Text;
  private cameraTooltipBg?: Graphics;
  private cameraArrowText?: Text;
  private _cameraControlsVisible: boolean = false;
  public nextTurnButton?: FancyButton;
  public nextUnitButton?: FancyButton;
  public restButton?: FancyButton;
  public unitRetreatButton?: FancyButton;
  public resetButton?: FancyButton;

  public activeAbility1Button?: FancyButton;
  public isRestEnabled: boolean = true;
  public isUnitRetreatEnabled: boolean = true;

  public static readonly ZOOM_BUTTON_STEP = 25;

  static DEFAULT_FONT_STYLE: TextStyle | TextStyleOptions = {
    fontFamily: "Modern Antiqua",
    fontSize: 14,
    fill: "#f5e6c4",
    align: "center",
  };

  static END_TURN_FONT_STYLE: TextStyle | TextStyleOptions = {
    fontFamily: "Modern Antiqua",
    fontSize: 18,
    fontWeight: "bold",
    fill: "#ffe885",
    stroke: { color: "#120804", width: 3 },
    align: "center",
  };

  private DEFAULT_BUTTON_STYLE: ButtonOptions = {
    defaultView: "btn_simple.png",
    hoverView: "btn_simple_hover.png",
    pressedView: "btn_simple_click.png",
    nineSliceSprite: [7, 7, 7, 7],
  };

  private THIN_BUTTON_STYLE: ButtonOptions = {
    defaultView: "thin_button_2_normal.png",
    hoverView: "thin_button_2_hover.png",
    pressedView: "thin_button_2_hover.png",
    nineSliceSprite: [4, 4, 4, 4],
    padding: 2,
  };

  private SMALL_BUTTON_STYLE: ButtonOptions = {
    defaultView: "thin_button_2_normal.png",
    hoverView: "thin_button_2_hover.png",
    pressedView: "thin_button_2_hover.png",
    nineSliceSprite: [4, 4, 4, 4],
  };

  public constructor(
    public options: {
      zoomMin: number;
      zoomMax: number;
      zoomStep: number;
      zoomValue?: number;
    } = { zoomMin: 0, zoomMax: 100, zoomStep: 5 }
  ) {}

  public setZoomValue(value: number): number {
    const min = this.options.zoomMin;
    const max = this.options.zoomMax;
    const step = this.options.zoomStep > 0 ? this.options.zoomStep : 1;
    const snapped = Math.round(value / step) * step;
    const clamped = Math.max(min, Math.min(max, snapped));
    if (this.zoomSlider) {
      this.zoomSlider.value = clamped;
    }
    return clamped;
  }

  public stepZoom(delta: number): number {
    const current = this.zoomSlider?.value ?? this.options.zoomValue ?? 100;
    return this.setZoomValue(current + delta);
  }

  private decorateActionButton(
    btn: FancyButton,
    w: number,
    h: number,
    isStandoutEndTurn: boolean = false
  ): void {
    const g = new Graphics();
    g.eventMode = "none";

    if (isStandoutEndTurn) {
      // Grand gilded-gold & royal-crimson metalwork frame for End Turn
      g.roundRect(0, 0, w, h, 6).stroke({ width: 3, color: 0xd4af37, alpha: 0.95 });
      g.roundRect(3, 3, w - 6, h - 6, 4).stroke({ width: 1.5, color: 0xffe885, alpha: 0.75 });
      drawMetallicRivet(g, 7, 7, 2.5, 0xffe885);
      drawMetallicRivet(g, w - 7, 7, 2.5, 0xffe885);
      drawMetallicRivet(g, 7, h - 7, 2.5, 0xffe885);
      drawMetallicRivet(g, w - 7, h - 7, 2.5, 0xffe885);
      // Heraldic eagle crest at top center of End Turn button
      drawMedievalBestiaryMotif(g, "eagle", w / 2, 12, 18, false, 0xffe285, 0xffffff);
    } else {
      // Forged iron & brass border for standard action buttons (Rest, Next Unit)
      g.roundRect(0, 0, w, h, 4).stroke({ width: 1.8, color: 0x9b7624, alpha: 0.9 });
      drawMetallicRivet(g, 5, 5, 1.8, 0xd4af37);
      drawMetallicRivet(g, w - 5, 5, 1.8, 0xd4af37);
      drawMetallicRivet(g, 5, h - 5, 1.8, 0xd4af37);
      drawMetallicRivet(g, w - 5, h - 5, 1.8, 0xd4af37);
    }

    btn.addChild(g);
  }

  public initializeButtons() {
    // Camera Controls Toggle Button (icon + arrow only, no text description)
    this.cameraDropdownButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.cameraDropdownButton.position.set(1754, 8);
    this.cameraDropdownButton.width = 68;
    this.cameraDropdownButton.height = 44;
    this.decorateActionButton(this.cameraDropdownButton, 68, 44, false);

    // Vector camera icon (body + viewfinder + lens)
    const camIcon = new Graphics();
    camIcon.eventMode = "none";
    camIcon
      .roundRect(12, 14, 24, 16, 3)
      .fill({ color: 0xf5e6c4, alpha: 0.95 })
      .roundRect(18, 10, 10, 5, 1.5)
      .fill({ color: 0xf5e6c4, alpha: 0.95 });
    camIcon
      .circle(24, 22, 5.2)
      .fill({ color: 0x1a120b, alpha: 1 })
      .circle(24, 22, 2.8)
      .fill({ color: 0xd4af37, alpha: 0.95 });
    this.cameraDropdownButton.addChild(camIcon);

    this.cameraArrowText = new Text({
      text: "▼",
      style: {
        fontFamily: "Modern Antiqua, Georgia, serif",
        fontSize: 13,
        fill: "#f5e6c4",
        align: "center",
      },
    });
    this.cameraArrowText.anchor.set(0.5);
    this.cameraArrowText.position.set(51, 22);
    this.cameraArrowText.eventMode = "none";
    this.cameraDropdownButton.addChild(this.cameraArrowText);

    this.cameraDropdownButton.onPress.connect(() => {
      this.toggleCameraControls();
    });

    // Collapsible Camera Controls Panel (hidden by default, 2x size, positioned lower than TopSidePanel)
    this.cameraControlsPanel = new Container();
    this.cameraControlsPanel.label = "CameraControlsPanel";
    this.cameraControlsPanel.position.set(1250, 76);
    this.cameraControlsPanel.visible = false;
    this.cameraControlsPanel.eventMode = "static";
    this.cameraControlsPanel.on("pointerdown", (e) => e.stopPropagation());
    this.cameraControlsPanel.on("pointerup", (e) => e.stopPropagation());
    this.cameraControlsPanel.on("pointertap", (e) => e.stopPropagation());
    this._cameraControlsVisible = false;

    const camPanelW = CommonControls.CAMERA_PANEL_WIDTH;
    const camPanelH = CommonControls.CAMERA_PANEL_HEIGHT;
    const camPanelBg = new Graphics();
    camPanelBg
      .roundRect(0, 0, camPanelW, camPanelH, 10)
      .fill({ color: 0x15110d, alpha: 0.94 })
      .stroke({ width: 2.5, color: 0xd4af37, alpha: 0.9 });
    camPanelBg.eventMode = "static";
    camPanelBg.on("pointerdown", (e) => e.stopPropagation());
    camPanelBg.on("pointerup", (e) => e.stopPropagation());
    camPanelBg.on("pointertap", (e) => e.stopPropagation());
    this.cameraControlsPanel.addChild(camPanelBg);

    this.rotateLeftButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE });
    this.rotateLeftButton.position.set(24, 24);
    this.rotateLeftButton.width = 48;
    this.rotateLeftButton.height = 48;
    this.rotateLeftButton.addChild(this.createRotateArrowIcon("left"));

    this.rotateRightButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE });
    this.rotateRightButton.position.set(84, 24);
    this.rotateRightButton.width = 48;
    this.rotateRightButton.height = 48;
    this.rotateRightButton.addChild(this.createRotateArrowIcon("right"));

    this.zoomOutButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE, icon: "glyph_minus.png" });
    this.zoomOutButton.position.set(144, 24);
    this.zoomOutButton.width = 48;
    this.zoomOutButton.height = 48;

    this.zoomSlider = new Slider({
      bg: "thin_button_normal.png",
      fill: "thin_button_normal.png",
      slider: "thin_button_hover.png",
      nineSliceSprite: {
        bg: [4, 4, 4, 4],
        fill: [4, 4, 4, 4],
      },
      fillPaddings: {
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
      },
      min: this.options.zoomMin,
      max: this.options.zoomMax,
      step: this.options.zoomStep,
      value: this.options.zoomValue ?? 50,
      showValue: false,
    });
    this.zoomSlider.position.set(204, 36);
    this.zoomSlider.width = 288;
    this.zoomSlider.height = 24;

    this.zoomInButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE, icon: "glyph_plus.png" });
    this.zoomInButton.position.set(504, 24);
    this.zoomInButton.width = 48;
    this.zoomInButton.height = 48;

    this.altitudeUpButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE });
    this.altitudeUpButton.position.set(564, 24);
    this.altitudeUpButton.width = 48;
    this.altitudeUpButton.height = 48;
    this.altitudeUpButton.text = new Text({
      ...CommonControls.DEFAULT_FONT_STYLE,
      text: "▲",
      style: { fontSize: 24, fill: "#DDFFFF", align: "center" },
    });

    this.altitudeDownButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE });
    this.altitudeDownButton.position.set(624, 24);
    this.altitudeDownButton.width = 48;
    this.altitudeDownButton.height = 48;
    this.altitudeDownButton.text = new Text({
      ...CommonControls.DEFAULT_FONT_STYLE,
      text: "▼",
      style: { fontSize: 24, fill: "#DDFFFF", align: "center" },
    });

    this.resetCameraButton = new FancyButton({ ...this.SMALL_BUTTON_STYLE });
    this.resetCameraButton.position.set(684, 24);
    this.resetCameraButton.width = 48;
    this.resetCameraButton.height = 48;
    this.resetCameraButton.addChild(this.createResetCameraIcon());

    // Tooltip overlay for all camera controls panel buttons
    this.cameraTooltipContainer = new Container();
    this.cameraTooltipContainer.label = "CameraControlsTooltip";
    this.cameraTooltipContainer.visible = false;
    this.cameraTooltipContainer.eventMode = "none";

    this.cameraTooltipBg = new Graphics();
    this.cameraTooltipBg.eventMode = "none";
    this.cameraTooltipText = new Text({
      text: "",
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 15,
        fill: "#f5e6c4",
        align: "center",
      },
    });
    this.cameraTooltipText.anchor.set(0.5);
    this.cameraTooltipText.eventMode = "none";
    this.cameraTooltipContainer.addChild(this.cameraTooltipBg, this.cameraTooltipText);

    this.bindCameraButtonTooltip(this.rotateLeftButton, "Rotate left (Q)");
    this.bindCameraButtonTooltip(this.rotateRightButton, "Rotate right (E)");
    this.bindCameraButtonTooltip(this.zoomOutButton, "Zoom out");
    this.bindCameraButtonTooltip(this.zoomInButton, "Zoom in");
    this.bindCameraButtonTooltip(this.altitudeUpButton, "Camera tilt up");
    this.bindCameraButtonTooltip(this.altitudeDownButton, "Camera tilt down");
    this.bindCameraButtonTooltip(this.resetCameraButton, "Reset camera");

    this.cameraControlsPanel.addChild(
      this.rotateLeftButton,
      this.rotateRightButton,
      this.zoomOutButton,
      this.zoomSlider,
      this.zoomInButton,
      this.altitudeUpButton,
      this.altitudeDownButton,
      this.resetCameraButton,
      this.cameraTooltipContainer
    );

    this.resetButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE, icon: "glyph_reset.png" });
    this.resetButton.position.set(4, 460);

    this.activeAbility1Button = new FancyButton({ ...this.THIN_BUTTON_STYLE, icon: "glyph_ability1.png" });
    this.activeAbility1Button.position.set(820, 810);
    this.activeAbility1Button.width = 130;
    this.activeAbility1Button.height = 48;
    this.activeAbility1Button.visible = false;

    // Common Actions Section in the bottom-right of the combined Battle UI:
    // 0. Per-unit Retreat Button (to the left of Rest, same docked row)
    const unitRetreatBounds = CommonControls.UNIT_RETREAT_BUTTON_BOUNDS;
    this.unitRetreatButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.unitRetreatButton.position.set(unitRetreatBounds.x, unitRetreatBounds.y);
    this.unitRetreatButton.width = unitRetreatBounds.width;
    this.unitRetreatButton.height = unitRetreatBounds.height;
    this.unitRetreatButton.visible = true;
    this.unitRetreatButton.text = new Text({
      style: CommonControls.DEFAULT_FONT_STYLE,
      text: "Retreat",
    });
    this.decorateActionButton(
      this.unitRetreatButton,
      unitRetreatBounds.width,
      unitRetreatBounds.height,
      false
    );

    // 1. Rest Button (always in the same spot, always shown, deactivated when not applicable)
    const restBounds = CommonControls.REST_BUTTON_BOUNDS;
    this.restButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE, icon: "glyph_stamina" });
    this.restButton.position.set(restBounds.x, restBounds.y);
    this.restButton.width = restBounds.width;
    this.restButton.height = restBounds.height;
    this.restButton.visible = true;
    this.restButton.text = new Text({
      style: CommonControls.DEFAULT_FONT_STYLE,
      text: "Rest [R]",
    });
    this.decorateActionButton(this.restButton, restBounds.width, restBounds.height, false);

    // 2. Next Unit Button
    const nextUnitBounds = CommonControls.NEXT_UNIT_BUTTON_BOUNDS;
    this.nextUnitButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE, icon: "glyph_next_unit.png" });
    this.nextUnitButton.position.set(nextUnitBounds.x, nextUnitBounds.y);
    this.nextUnitButton.width = nextUnitBounds.width;
    this.nextUnitButton.height = nextUnitBounds.height;
    this.nextUnitButton.visible = true;
    this.nextUnitButton.text = new Text({
      style: CommonControls.DEFAULT_FONT_STYLE,
      text: "Next Unit [Tab]",
    });
    this.decorateActionButton(this.nextUnitButton, nextUnitBounds.width, nextUnitBounds.height, false);

    // 3. End Turn Button (larger, standing out!)
    const endTurnBounds = CommonControls.END_TURN_BUTTON_BOUNDS;
    this.nextTurnButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE, icon: "glyph_next_turn.png" });
    this.nextTurnButton.position.set(endTurnBounds.x, endTurnBounds.y);
    this.nextTurnButton.width = endTurnBounds.width;
    this.nextTurnButton.height = endTurnBounds.height;
    this.nextTurnButton.visible = true;
    this.nextTurnButton.text = new Text({
      style: CommonControls.END_TURN_FONT_STYLE,
      text: "\nEND TURN\n[Enter]",
    });
    this.decorateActionButton(this.nextTurnButton, endTurnBounds.width, endTurnBounds.height, true);

    this.menuButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.menuButton.position.set(4, 4);
    this.menuButton.width = 130;
    this.menuButton.height = 48;
    this.menuButton.text = new Text({
      ...CommonControls.DEFAULT_FONT_STYLE,
      text: "Menu",
      style: { fontSize: 16, fill: "#f5e6c4" },
    });

    // Auto-Battle Toggle Button & CPU Personality Dropdown next to it
    const autoBounds = CommonControls.AUTO_BATTLE_BUTTON_BOUNDS;
    this.autoBattleButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.autoBattleButton.position.set(autoBounds.x, autoBounds.y);
    this.autoBattleButton.width = autoBounds.width;
    this.autoBattleButton.height = autoBounds.height;
    this.autoBattleButton.text = new Text({
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 14,
        fill: "#f5e6c4",
        align: "center",
      },
      text: "Auto: OFF",
    });
    this.decorateActionButton(this.autoBattleButton, autoBounds.width, autoBounds.height, false);
    this.setAutoBattleEnabled(false);

    const dropdownBounds = CommonControls.AUTO_BATTLE_DROPDOWN_BOUNDS;
    this.autoBattlePersonalityDropdown = new CPUPersonalityDropdown(
      this.DEFAULT_BUTTON_STYLE,
      this.autoBattlePersonality,
      dropdownBounds.width,
      dropdownBounds.height
    );
    this.autoBattlePersonalityDropdown.position.set(dropdownBounds.x, dropdownBounds.y);
    this.cpuPersonalityDropdown = this.autoBattlePersonalityDropdown;

    const retreatBounds = CommonControls.RETREAT_BUTTON_BOUNDS;
    this.retreatButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.retreatButton.position.set(retreatBounds.x, retreatBounds.y);
    this.retreatButton.width = retreatBounds.width;
    this.retreatButton.height = retreatBounds.height;
    this.retreatButton.text = new Text({
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 14,
        fill: "#f5e6c4",
        align: "center",
      },
      text: "Retreat",
    });
    this.decorateActionButton(this.retreatButton, retreatBounds.width, retreatBounds.height, false);

    const surrenderBounds = CommonControls.SURRENDER_BUTTON_BOUNDS;
    this.surrenderButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.surrenderButton.position.set(surrenderBounds.x, surrenderBounds.y);
    this.surrenderButton.width = surrenderBounds.width;
    this.surrenderButton.height = surrenderBounds.height;
    this.surrenderButton.text = new Text({
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 14,
        fill: "#ff9b85",
        align: "center",
      },
      text: "Surrender",
    });
    this.decorateActionButton(
      this.surrenderButton,
      surrenderBounds.width,
      surrenderBounds.height,
      false
    );

    const exitReplayBounds = CommonControls.EXIT_REPLAY_BUTTON_BOUNDS;
    this.exitReplayButton = new FancyButton({ ...this.DEFAULT_BUTTON_STYLE });
    this.exitReplayButton.position.set(exitReplayBounds.x, exitReplayBounds.y);
    this.exitReplayButton.width = exitReplayBounds.width;
    this.exitReplayButton.height = exitReplayBounds.height;
    this.exitReplayButton.text = new Text({
      style: {
        fontFamily: "Modern Antiqua",
        fontSize: 15,
        fill: "#f5e6c4",
        align: "center",
      },
      text: "Exit Replay",
    });
    this.decorateActionButton(
      this.exitReplayButton,
      exitReplayBounds.width,
      exitReplayBounds.height,
      false
    );
    this.exitReplayButton.visible = false;

    bindButtonUISound(this.cameraDropdownButton);
    bindButtonUISound(this.rotateLeftButton);
    bindButtonUISound(this.rotateRightButton);
    bindButtonUISound(this.zoomOutButton);
    bindButtonUISound(this.zoomInButton);
    bindButtonUISound(this.altitudeUpButton);
    bindButtonUISound(this.altitudeDownButton);
    bindButtonUISound(this.resetCameraButton);
    bindButtonUISound(this.resetButton);
    bindButtonUISound(this.activeAbility1Button);
    bindButtonUISound(this.unitRetreatButton);
    bindButtonUISound(this.restButton);
    bindButtonUISound(this.nextUnitButton);
    bindButtonUISound(this.nextTurnButton);
    bindButtonUISound(this.menuButton);
    bindButtonUISound(this.autoBattleButton);
    bindButtonUISound(this.retreatButton);
    bindButtonUISound(this.surrenderButton);
    bindButtonUISound(this.exitReplayButton);
    bindSliderUISound(this.zoomSlider);
  }

  public setReplayMode(replayMode: boolean): void {
    if (this.autoBattleButton) {
      this.autoBattleButton.visible = !replayMode;
    }
    if (this.retreatButton) {
      this.retreatButton.visible = !replayMode;
    }
    if (this.surrenderButton) {
      this.surrenderButton.visible = !replayMode;
    }
    if (this.autoBattlePersonalityDropdown) {
      this.autoBattlePersonalityDropdown.visible = !replayMode;
      if (replayMode) {
        this.autoBattlePersonalityDropdown.close();
      }
    }
    if (this.exitReplayButton) {
      this.exitReplayButton.visible = replayMode;
    }
  }

  public setAutoBattleEnabled(enabled: boolean): void {
    this.isAutoBattleEnabled = enabled;
    if (!this.autoBattleButton) return;
    const label = enabled ? "Auto: ON" : "Auto: OFF";
    const fillColor = enabled ? "#ffe885" : "#f5e6c4";
    if (this.autoBattleButton.textView) {
      this.autoBattleButton.textView.text = label;
      if (this.autoBattleButton.textView.style) {
        this.autoBattleButton.textView.style.fill = fillColor;
      }
    } else {
      this.autoBattleButton.text = new Text({
        style: {
          fontFamily: "Modern Antiqua",
          fontSize: 14,
          fill: fillColor,
          align: "center",
        },
        text: label,
      });
    }
  }

  public getAutoBattlePersonality(): CPUPersonalityType {
    return this.autoBattlePersonalityDropdown?.selectedPersonality ?? this.autoBattlePersonality;
  }

  public setAutoBattlePersonality(personality: CPUPersonalityType, notify: boolean = false): void {
    this.autoBattlePersonality = personality;
    this.autoBattlePersonalityDropdown?.selectPersonality(personality, notify);
  }

  public getPanelOrigin(): { x: number; y: number } {
    return { ...this.panelOrigin };
  }

  public setPanelOrigin(panelX: number, panelY: number): void {
    this.panelOrigin = { x: panelX, y: panelY };
    if (this.unitRetreatButton) {
      this.unitRetreatButton.position.set(
        panelX + CommonControls.UNIT_RETREAT_LOCAL_OFFSET.x,
        panelY + CommonControls.UNIT_RETREAT_LOCAL_OFFSET.y
      );
    }
    if (this.restButton) {
      this.restButton.position.set(
        panelX + CommonControls.REST_LOCAL_OFFSET.x,
        panelY + CommonControls.REST_LOCAL_OFFSET.y
      );
    }
    if (this.nextUnitButton) {
      this.nextUnitButton.position.set(
        panelX + CommonControls.NEXT_UNIT_LOCAL_OFFSET.x,
        panelY + CommonControls.NEXT_UNIT_LOCAL_OFFSET.y
      );
    }
    if (this.nextTurnButton) {
      this.nextTurnButton.position.set(
        panelX + CommonControls.END_TURN_LOCAL_OFFSET.x,
        panelY + CommonControls.END_TURN_LOCAL_OFFSET.y
      );
    }
  }

  /**
   * Updates the Rest button's active/deactivated state while keeping it visible and in the same spot.
   */
  public setRestApplicable(canRest: boolean): void {
    this.isRestEnabled = canRest;
    if (!this.restButton) return;
    // Always keep Rest button in the exact same spot inside the panel and always shown
    this.restButton.position.set(
      this.panelOrigin.x + CommonControls.REST_LOCAL_OFFSET.x,
      this.panelOrigin.y + CommonControls.REST_LOCAL_OFFSET.y
    );
    this.restButton.visible = true;
    this.restButton.enabled = canRest;
    this.restButton.alpha = canRest ? 1.0 : 0.4;
    this.restButton.cursor = canRest ? "pointer" : "not-allowed";
  }

  /**
   * Updates the per-unit Retreat button's active/deactivated state while keeping it visible and in the same spot.
   */
  public setUnitRetreatApplicable(canRetreat: boolean): void {
    this.isUnitRetreatEnabled = canRetreat;
    if (!this.unitRetreatButton) return;
    this.unitRetreatButton.position.set(
      this.panelOrigin.x + CommonControls.UNIT_RETREAT_LOCAL_OFFSET.x,
      this.panelOrigin.y + CommonControls.UNIT_RETREAT_LOCAL_OFFSET.y
    );
    this.unitRetreatButton.visible = true;
    this.unitRetreatButton.enabled = canRetreat;
    this.unitRetreatButton.alpha = canRetreat ? 1.0 : 0.4;
    this.unitRetreatButton.cursor = canRetreat ? "pointer" : "not-allowed";
  }

  /**
   * Creates a chunky golden-brass curved arrow icon with dark outline matching
   * the style of the '+' and '-' zoom glyph icons.
   */
  private createRotateArrowIcon(direction: "left" | "right"): Graphics {
    const g = new Graphics();
    g.label = direction === "left" ? "RotateLeftIcon" : "RotateRightIcon";
    g.eventMode = "none";

    const cx = 24;
    const cy = 25;
    const r = 11.5;
    const anticlockwise = direction === "left";
    const startAngle = anticlockwise ? 0.28 * Math.PI : 0.72 * Math.PI;
    const endAngle = anticlockwise ? -0.82 * Math.PI : -0.18 * Math.PI;

    // Dark outline behind the curved shaft (matches glyph_plus / glyph_minus border)
    g.arc(cx, cy, r, startAngle, endAngle, anticlockwise).stroke({
      width: 8.4,
      color: 0x1a120b,
      cap: "round",
      alpha: 0.98,
    });
    // Warm golden-brass shaft fill
    g.arc(cx, cy, r, startAngle, endAngle, anticlockwise).stroke({
      width: 4.6,
      color: 0xe5c158,
      cap: "round",
      alpha: 1.0,
    });

    // Arrowhead at endAngle pointing along the arc's tangent
    const tipBaseX = cx + Math.cos(endAngle) * r;
    const tipBaseY = cy + Math.sin(endAngle) * r;
    const dirSign = anticlockwise ? -1 : 1;
    const tanX = -Math.sin(endAngle) * dirSign;
    const tanY = Math.cos(endAngle) * dirSign;
    const radX = Math.cos(endAngle);
    const radY = Math.sin(endAngle);

    const tipX = tipBaseX + tanX * 6.5;
    const tipY = tipBaseY + tanY * 6.5;
    const wingOutX = tipBaseX - tanX * 3.0 + radX * 6.0;
    const wingOutY = tipBaseY - tanY * 3.0 + radY * 6.0;
    const wingInX = tipBaseX - tanX * 3.0 - radX * 6.0;
    const wingInY = tipBaseY - tanY * 3.0 - radY * 6.0;

    g.poly([tipX, tipY, wingOutX, wingOutY, wingInX, wingInY])
      .fill({ color: 0xe5c158, alpha: 1.0 })
      .stroke({ width: 2.2, color: 0x1a120b, join: "round", alpha: 0.98 });

    return g;
  }

  /**
   * Creates a double-ended circular refresh/reset arrow icon (two rounded arcs
   * pointing in opposite directions) in golden-brass with dark outline.
   */
  private createResetCameraIcon(): Graphics {
    const g = new Graphics();
    g.label = "ResetCameraIcon";
    g.eventMode = "none";

    const cx = 24;
    const cy = 24;
    const r = 11.5;

    const arcs: Array<{ start: number; end: number }> = [
      { start: -0.88 * Math.PI, end: -0.18 * Math.PI }, // upper arc -> points down-right
      { start: 0.12 * Math.PI, end: 0.82 * Math.PI },   // lower arc -> points up-left
    ];

    for (const seg of arcs) {
      g.arc(cx, cy, r, seg.start, seg.end, false).stroke({
        width: 7.4,
        color: 0x1a120b,
        cap: "round",
        alpha: 0.98,
      });
      g.arc(cx, cy, r, seg.start, seg.end, false).stroke({
        width: 3.8,
        color: 0xe5c158,
        cap: "round",
        alpha: 1.0,
      });

      const tipBaseX = cx + Math.cos(seg.end) * r;
      const tipBaseY = cy + Math.sin(seg.end) * r;
      const tanX = -Math.sin(seg.end);
      const tanY = Math.cos(seg.end);
      const radX = Math.cos(seg.end);
      const radY = Math.sin(seg.end);

      const tipX = tipBaseX + tanX * 5.8;
      const tipY = tipBaseY + tanY * 5.8;
      const wingOutX = tipBaseX - tanX * 2.6 + radX * 5.4;
      const wingOutY = tipBaseY - tanY * 2.6 + radY * 5.4;
      const wingInX = tipBaseX - tanX * 2.6 - radX * 5.4;
      const wingInY = tipBaseY - tanY * 2.6 - radY * 5.4;

      g.poly([tipX, tipY, wingOutX, wingOutY, wingInX, wingInY])
        .fill({ color: 0xe5c158, alpha: 1.0 })
        .stroke({ width: 2.0, color: 0x1a120b, join: "round", alpha: 0.98 });
    }

    return g;
  }

  private bindCameraButtonTooltip(btn: FancyButton, label: string): void {
    btn.onHover.connect(() => {
      this.showCameraTooltip(label, btn);
    });
    btn.onOut.connect(() => {
      this.hideCameraTooltip();
    });
  }

  public showCameraTooltip(label: string, anchorBtn: FancyButton): void {
    if (!this.cameraTooltipContainer || !this.cameraTooltipBg || !this.cameraTooltipText) return;
    this.cameraTooltipText.text = label;
    const measuredW = Math.max(this.cameraTooltipText.width || 0, label.length * 8.5);
    const boxW = Math.max(96, Math.ceil(measuredW) + 24);
    const boxH = 32;

    this.cameraTooltipBg.clear();
    this.cameraTooltipBg
      .roundRect(0, 0, boxW, boxH, 6)
      .fill({ color: 0x15110d, alpha: 0.96 })
      .stroke({ width: 1.8, color: 0xd4af37, alpha: 0.95 });

    this.cameraTooltipText.position.set(boxW / 2, boxH / 2);

    const anchorCenterX = anchorBtn.position.x + anchorBtn.width / 2;
    const clampedX = Math.max(0, Math.min(CommonControls.CAMERA_PANEL_WIDTH - boxW, anchorCenterX - boxW / 2));
    this.cameraTooltipContainer.position.set(Math.round(clampedX), CommonControls.CAMERA_PANEL_HEIGHT + 6);
    this.cameraTooltipContainer.visible = true;
  }

  public hideCameraTooltip(): void {
    if (this.cameraTooltipContainer) {
      this.cameraTooltipContainer.visible = false;
    }
  }

  public isCameraControlsVisible(): boolean {
    return this._cameraControlsVisible;
  }

  public setCameraControlsVisible(visible: boolean): void {
    this._cameraControlsVisible = visible;
    if (this.cameraControlsPanel) {
      this.cameraControlsPanel.visible = visible;
    }
    if (!visible) {
      this.hideCameraTooltip();
    }
    if (this.cameraArrowText) {
      this.cameraArrowText.text = visible ? "▲" : "▼";
    }
  }

  public toggleCameraControls(): boolean {
    this.setCameraControlsVisible(!this._cameraControlsVisible);
    return this._cameraControlsVisible;
  }

  /**
   * Positions the camera dropdown button immediately to the right of the top faction panel,
   * and places the collapsible camera controls panel lower than the top faction area.
   */
  public layoutCameraControls(
    topPanelRightX: number,
    topPanelBottomY: number = 65
  ): { buttonX: number; buttonRightX: number; buttonY: number } {
    const btnX = Math.round(topPanelRightX + 14);
    const btnY = 8;
    if (this.cameraDropdownButton) {
      this.cameraDropdownButton.position.set(btnX, btnY);
    }
    if (this.cameraControlsPanel) {
      const panelW = CommonControls.CAMERA_PANEL_WIDTH;
      const panelX = Math.max(8, btnX + CommonControls.CAMERA_DROPDOWN_WIDTH - panelW);
      const panelY = Math.max(76, Math.round(topPanelBottomY + 14));
      this.cameraControlsPanel.position.set(panelX, panelY);
    }
    return {
      buttonX: btnX,
      buttonRightX: btnX + CommonControls.CAMERA_DROPDOWN_WIDTH,
      buttonY: btnY,
    };
  }

  public containsCameraControlPoint(stageX: number, stageY: number): boolean {
    if (this.cameraDropdownButton && this.cameraDropdownButton.visible) {
      const bx = this.cameraDropdownButton.position.x;
      const by = this.cameraDropdownButton.position.y;
      if (
        stageX >= bx &&
        stageX <= bx + CommonControls.CAMERA_DROPDOWN_WIDTH &&
        stageY >= by &&
        stageY <= by + CommonControls.CAMERA_DROPDOWN_HEIGHT
      ) {
        return true;
      }
    }
    if (this.cameraControlsPanel && this.cameraControlsPanel.visible) {
      const px = this.cameraControlsPanel.position.x;
      const py = this.cameraControlsPanel.position.y;
      if (
        stageX >= px &&
        stageX <= px + CommonControls.CAMERA_PANEL_WIDTH &&
        stageY >= py &&
        stageY <= py + CommonControls.CAMERA_PANEL_HEIGHT
      ) {
        return true;
      }
    }
    return false;
  }

  public getControls(): Container[] {
    const results: Container[] = [];
    if (this.cameraDropdownButton) results.push(this.cameraDropdownButton);
    if (this.cameraControlsPanel) results.push(this.cameraControlsPanel);
    if (this.unitRetreatButton) results.push(this.unitRetreatButton);
    if (this.restButton) results.push(this.restButton);
    if (this.nextTurnButton) results.push(this.nextTurnButton);
    if (this.nextUnitButton) results.push(this.nextUnitButton);
    if (this.resetButton) results.push(this.resetButton);
    if (this.menuButton) results.push(this.menuButton);
    if (this.autoBattleButton) results.push(this.autoBattleButton);
    if (this.autoBattlePersonalityDropdown) results.push(this.autoBattlePersonalityDropdown);
    if (this.retreatButton) results.push(this.retreatButton);
    if (this.surrenderButton) results.push(this.surrenderButton);
    if (this.exitReplayButton) results.push(this.exitReplayButton);
    if (this.activeAbility1Button) results.push(this.activeAbility1Button);

    return results;
  }
}