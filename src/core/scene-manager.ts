import { Container, Graphics, Text } from 'pixi.js';
import { GameContext, Scene } from './scene';

export class SceneManager {
  private scenes: Map<string, Scene> = new Map();
  private currentScene: Scene | null = null;
  private isTransitioning: boolean = false;
  private loadingOverlay: Container | null = null;

  constructor(
    private rootContainer: Container,
    private contextGetter: () => GameContext
  ) {}

  public register(scene: Scene): void {
    if (this.scenes.has(scene.name)) {
      console.warn(`Scene with name "${scene.name}" already registered. Overwriting.`);
    }
    this.scenes.set(scene.name, scene);
  }

  public getActiveScene(): Scene | null {
    return this.currentScene;
  }

  public hasScene(name: string): boolean {
    return this.scenes.has(name);
  }

  public isLoadingOverlayVisible(): boolean {
    return Boolean(this.loadingOverlay && this.loadingOverlay.parent === this.rootContainer);
  }

  public getLoadingOverlay(): Container | null {
    return this.loadingOverlay;
  }

  private layoutLoadingOverlay(screenWidth?: number, screenHeight?: number): void {
    if (!this.loadingOverlay) return;
    const bg = this.loadingOverlay.children[0] as Graphics | undefined;
    const text = this.loadingOverlay.children[1] as Text | undefined;
    if (!bg || !text) return;

    const ctx = this.contextGetter?.();
    const rawW =
      screenWidth ??
      ctx?.app?.screen?.width ??
      (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1920);
    const rawH =
      screenHeight ??
      ctx?.app?.screen?.height ??
      (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 1080);

    const scaleX = this.rootContainer.scale?.x || 1;
    const scaleY = this.rootContainer.scale?.y || 1;
    const offsetX = this.rootContainer.position?.x || 0;
    const offsetY = this.rootContainer.position?.y || 0;

    const localLeft = -offsetX / scaleX;
    const localTop = -offsetY / scaleY;
    const localW = rawW / scaleX;
    const localH = rawH / scaleY;

    bg.clear();
    bg.rect(localLeft, localTop, localW, localH).fill({ color: 0x000000, alpha: 1 });
    text.position.set(localLeft + localW * 0.5, localTop + localH * 0.5);
  }

  private showLoadingOverlay(label: string = 'Loading...'): void {
    this.hideLoadingOverlay();
    const overlay = new Container();
    overlay.zIndex = 99999;
    const bg = new Graphics();

    const text = new Text({
      text: label,
      style: {
        fontFamily: 'Modern Antiqua, Georgia, serif',
        fontSize: 36,
        fill: '#f5e6c4',
        align: 'center',
      },
    });
    text.anchor.set(0.5);

    overlay.addChild(bg, text);
    this.loadingOverlay = overlay;
    this.layoutLoadingOverlay();
    this.rootContainer.addChild(overlay);
  }

  private hideLoadingOverlay(): void {
    if (this.loadingOverlay) {
      if (this.loadingOverlay.parent) {
        this.loadingOverlay.parent.removeChild(this.loadingOverlay);
      }
      this.loadingOverlay.destroy({ children: true });
      this.loadingOverlay = null;
    }
  }

  public async switchTo(name: string, params?: any): Promise<void> {
    if (this.isTransitioning) {
      console.warn(`Cannot switch to scene "${name}" while transition is in progress.`);
      return;
    }

    const nextScene = this.scenes.get(name);
    if (!nextScene) {
      throw new Error(`Scene "${name}" not found in SceneManager.`);
    }

    if (this.currentScene === nextScene) {
      return;
    }

    this.isTransitioning = true;
    const shouldShowLoading = name === 'battle' && this.currentScene !== null;

    try {
      if (shouldShowLoading) {
        this.showLoadingOverlay('Loading...');
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') {
            let done = false;
            const fin = () => {
              if (!done) {
                done = true;
                resolve();
              }
            };
            requestAnimationFrame(() => fin());
            setTimeout(fin, 40);
          } else {
            resolve();
          }
        });
      }

      if (this.currentScene) {
        await this.currentScene.exit();
        this.rootContainer.removeChild(this.currentScene.container);
      }

      this.currentScene = nextScene;
      this.rootContainer.addChild(nextScene.container);

      const context = this.contextGetter();
      await nextScene.enter(context, params);
    } finally {
      this.hideLoadingOverlay();
      this.isTransitioning = false;
    }
  }

  public update(deltaMS: number): void {
    if (this.currentScene && !this.isTransitioning) {
      this.currentScene.update(deltaMS);
    }
  }

  public resize(width: number, height: number): void {
    this.layoutLoadingOverlay(width, height);
    if (this.currentScene?.resize) {
      this.currentScene.resize(width, height);
    }
  }

  public destroy(): void {
    if (this.currentScene) {
      this.currentScene.exit();
      this.rootContainer.removeChild(this.currentScene.container);
      this.currentScene = null;
    }

    for (const scene of this.scenes.values()) {
      if (scene.destroy) {
        scene.destroy();
      }
    }
    this.scenes.clear();
  }
}
