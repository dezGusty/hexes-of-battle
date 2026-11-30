import { TextOptions, Container, Sprite, Texture, Text, Spritesheet, NineSliceSprite, Graphics } from "pixi.js";
import { drawBestiaryRelief, MEDIEVAL_PALETTE } from "./medieval-ui-decorations";

export class TopSidePanel {

  static PANEL_WIDTH: number = 1560; // Leaves room for Menu button on left & camera toggle + FPS on right even at 1920px
  static MENU_CLEARANCE_LEFT: number = 148;
  static RIGHT_CONTROL_CLEARANCE: number = 168;
  static DEFAULT_FONT_STYLE: TextOptions = { style: { fill: { color: '#ffffff', alpha: 1 }, fontSize: 24, align: 'left' } };
  static RIGHT_ALIGN_FONT_STYLE: TextOptions = { style: { fill: { color: '#ffffff', alpha: 1 }, fontSize: 24, align: 'left' } };
  static DEFAULT_BANNER_SIZE: number = 60; // 50% larger than original 40
  static DEFAULT_BORDER_SIZE: number = 6;  // 50% larger than original 4

  private window = new Container();
  private bannerLeft?: Sprite = undefined;
  private bannerRight?: Sprite = undefined;
  private bannerLeftBg?: NineSliceSprite = undefined;
  private bannerRightBg?: NineSliceSprite = undefined;
  private leftArmyText?: Text = undefined;
  private rightArmyText?: Text = undefined;
  private metalworkFrame?: Graphics = undefined;
  private turnBadgeBg?: Graphics = undefined;
  public turnCounterText?: Text = undefined;

  public setTurnNumber(turnNumberZeroBased: number): void {
    const displayTurn = Math.max(1, Math.floor(turnNumberZeroBased) + 1);
    if (this.turnCounterText) {
      this.turnCounterText.text = `Turn ${displayTurn}`;
    }
  }

  public centerInViewport(stageWidth: number): { x: number; rightX: number; bottomY: number } {
    const availW = Math.max(
      600,
      stageWidth - TopSidePanel.MENU_CLEARANCE_LEFT - TopSidePanel.RIGHT_CONTROL_CLEARANCE
    );
    const scale = Math.min(1, availW / TopSidePanel.PANEL_WIDTH);
    this.window.scale.set(scale, scale);

    const effectiveWidth = TopSidePanel.PANEL_WIDTH * scale;
    const centeredX = Math.round((stageWidth - effectiveWidth) / 2);
    const minX = TopSidePanel.MENU_CLEARANCE_LEFT;
    const maxX = Math.max(minX, Math.round(stageWidth - TopSidePanel.RIGHT_CONTROL_CLEARANCE - effectiveWidth));
    const finalX = Math.max(minX, Math.min(maxX, centeredX));
    const finalY = -7;

    this.window.position.set(finalX, finalY);
    const effectiveHeight = (TopSidePanel.DEFAULT_BANNER_SIZE + 2 * TopSidePanel.DEFAULT_BORDER_SIZE) * scale;
    return {
      x: finalX,
      rightX: finalX + effectiveWidth,
      bottomY: finalY + effectiveHeight,
    };
  }

  public getContainer(): Container {
    return this.window;
  }

  setActiveArmyIndex(index: number) {
    if (index === 0) {
      if (this.bannerLeftBg) {
        this.bannerLeftBg.tint = 0x00ff00;
      }
      if (this.bannerRightBg) {
        this.bannerRightBg.tint = 0xffffff;
      }
      if (this.bannerRight) {
        this.bannerRight.alpha = 0.5;
      }
      if (this.bannerLeft) {
        this.bannerLeft.alpha = 1;
      }
    } else {
      if (this.bannerLeftBg) {
        this.bannerLeftBg.tint = 0xffffff;
      }
      if (this.bannerRightBg) {
        this.bannerRightBg.tint = 0x00ff00;
      }
      if (this.bannerRight) {
        this.bannerRight.alpha = 1;
      }
      if (this.bannerLeft) {
        this.bannerLeft.alpha = 0.5;
      }
    }
  }

  setLeftBannerTexture(texture: Texture | undefined) {
    if (this.bannerLeft) {
      this.window.removeChild(this.bannerLeft);
      this.bannerLeft.destroy();
      this.bannerLeft = undefined;
    }

    if (!texture) {
      return;
    }

    this.bannerLeft = new Sprite(texture);
    this.bannerLeft.position = { x: TopSidePanel.DEFAULT_BORDER_SIZE, y: TopSidePanel.DEFAULT_BORDER_SIZE };
    if (this.bannerLeftBg) {
      this.bannerLeft.x += this.bannerLeftBg.x;
      this.bannerLeft.y += this.bannerLeftBg.y;
    }
    this.bannerLeft.width = TopSidePanel.DEFAULT_BANNER_SIZE;
    this.bannerLeft.height = TopSidePanel.DEFAULT_BANNER_SIZE;
    this.window.addChild(this.bannerLeft);

  }

  setLeftArmyName(name: string) {
    if (this.leftArmyText) {
      this.window.removeChild(this.leftArmyText);
      this.leftArmyText.destroy();
      this.leftArmyText = undefined;
    }
    this.leftArmyText = new Text({ ...TopSidePanel.DEFAULT_FONT_STYLE, text: name });
    this.leftArmyText.position = { x: 48 + TopSidePanel.DEFAULT_BANNER_SIZE, y: 12 };
    this.window.addChild(this.leftArmyText);
  }

  setRightArmyName(name: string) {
    if (this.rightArmyText) {
      this.window.removeChild(this.rightArmyText);
      this.rightArmyText.destroy();
      this.rightArmyText = undefined;
    }
    this.rightArmyText = new Text({ ...TopSidePanel.RIGHT_ALIGN_FONT_STYLE, text: name });
    this.rightArmyText.position = {
      x: TopSidePanel.PANEL_WIDTH - 48 - TopSidePanel.DEFAULT_BANNER_SIZE - this.rightArmyText.width,
      y: 12,
    };
    this.window.addChild(this.rightArmyText);
  }

  setRightBannerTexture(texture: Texture | undefined) {
    if (this.bannerRight) {
      this.window.removeChild(this.bannerRight);
      this.bannerRight.destroy();
      this.bannerRight = undefined;
    }

    if (!texture) {
      return;
    }
    
    this.bannerRight = new Sprite(texture);
    this.bannerRight.position = { x: TopSidePanel.DEFAULT_BORDER_SIZE, y: TopSidePanel.DEFAULT_BORDER_SIZE };
    if (this.bannerRightBg) {
      this.bannerRight.x += this.bannerRightBg.x;
      this.bannerRight.y += this.bannerRightBg.y;
    }
    this.bannerRight.width = TopSidePanel.DEFAULT_BANNER_SIZE;
    this.bannerRight.height = TopSidePanel.DEFAULT_BANNER_SIZE;
    this.window.addChild(this.bannerRight);
  }

  public constructor(private view: Container, private uiSheet: Spritesheet) {

    const windowBg = new NineSliceSprite({
      texture: this.uiSheet.textures['panel.png'],
      leftWidth: 15,
      topHeight: 15,
      rightWidth: 15,
      bottomHeight: 15,
    });

    const panelWidth = TopSidePanel.PANEL_WIDTH;
    const centerX = panelWidth * 0.5;
    const panelHeight = TopSidePanel.DEFAULT_BANNER_SIZE - 7;

    windowBg.width = panelWidth;
    windowBg.height = panelHeight;
    windowBg.tint = 0x9a8e7a;
    this.window.addChild(windowBg);

    // Medieval metalwork trim with flanking lions and centered turn counter badge
    this.metalworkFrame = new Graphics();
    this.metalworkFrame.eventMode = 'none';
    this.metalworkFrame.roundRect(3, 7, panelWidth - 6, panelHeight - 5, 6);
    this.metalworkFrame.stroke({ color: MEDIEVAL_PALETTE.bronzeMid, width: 2, alpha: 0.85 });
    drawBestiaryRelief(this.metalworkFrame, 'lion', centerX - 114, 33, 0.87, false, MEDIEVAL_PALETTE.bronzeLight);
    drawBestiaryRelief(this.metalworkFrame, 'lion', centerX + 114, 33, 0.87, true, MEDIEVAL_PALETTE.bronzeLight);
    this.window.addChild(this.metalworkFrame);

    // Centered turn counter badge between the two army names
    this.turnBadgeBg = new Graphics();
    this.turnBadgeBg.eventMode = 'none';
    this.turnBadgeBg
      .roundRect(centerX - 87, 12, 174, 38, 9)
      .fill({ color: 0x131922, alpha: 0.9 })
      .stroke({ color: MEDIEVAL_PALETTE.goldBright, width: 2, alpha: 0.9 });
    this.window.addChild(this.turnBadgeBg);

    this.turnCounterText = new Text({
      text: 'Turn 1',
      style: {
        fill: '#f4d37a',
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 22,
        fontWeight: 'bold',
        align: 'center',
      },
    });
    this.turnCounterText.anchor.set(0.5);
    this.turnCounterText.position.set(centerX, 31);
    this.window.addChild(this.turnCounterText);

    this.bannerLeftBg = new NineSliceSprite({
      texture: this.uiSheet.textures['progress_bg.png'],
      leftWidth: TopSidePanel.DEFAULT_BORDER_SIZE,
      topHeight: TopSidePanel.DEFAULT_BORDER_SIZE,
      rightWidth: TopSidePanel.DEFAULT_BORDER_SIZE,
      bottomHeight: TopSidePanel.DEFAULT_BORDER_SIZE
    });

    this.bannerLeftBg.width = TopSidePanel.DEFAULT_BANNER_SIZE + 2 * TopSidePanel.DEFAULT_BORDER_SIZE;
    this.bannerLeftBg.height = TopSidePanel.DEFAULT_BANNER_SIZE + 2 * TopSidePanel.DEFAULT_BORDER_SIZE;
    this.bannerLeftBg.position = {
      x: 30 - TopSidePanel.DEFAULT_BORDER_SIZE,
      y: 0
    };
    this.window.addChild(this.bannerLeftBg);

    this.bannerRightBg = new NineSliceSprite({
      texture: this.uiSheet.textures['progress_bg.png'],
      leftWidth: TopSidePanel.DEFAULT_BORDER_SIZE,
      topHeight: TopSidePanel.DEFAULT_BORDER_SIZE,
      rightWidth: TopSidePanel.DEFAULT_BORDER_SIZE,
      bottomHeight: TopSidePanel.DEFAULT_BORDER_SIZE
    });

    this.bannerRightBg.width = TopSidePanel.DEFAULT_BANNER_SIZE + 2 * TopSidePanel.DEFAULT_BORDER_SIZE;
    this.bannerRightBg.height = TopSidePanel.DEFAULT_BANNER_SIZE + 2 * TopSidePanel.DEFAULT_BORDER_SIZE;
    this.bannerRightBg.position = {
      x: panelWidth - 30 - TopSidePanel.DEFAULT_BANNER_SIZE - 2 * TopSidePanel.DEFAULT_BORDER_SIZE,
      y: 0
    };
    this.window.addChild(this.bannerRightBg);

    this.centerInViewport(1920);

    this.view.addChild(this.window);
  }
}