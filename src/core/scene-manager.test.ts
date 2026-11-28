import { describe, it, expect, vi } from 'vitest';
import { EventBus } from './event-bus';
import { SceneManager } from './scene-manager';
import { Scene, GameContext } from './scene';
import { Container } from 'pixi.js';

describe('EventBus', () => {
  it('should register listeners and emit events', () => {
    const bus = new EventBus();
    const mockCallback = vi.fn();

    const unsubscribe = bus.on('test-event', mockCallback);
    bus.emit('test-event', { value: 42 });

    expect(mockCallback).toHaveBeenCalledWith({ value: 42 });

    unsubscribe();
    bus.emit('test-event', { value: 99 });
    expect(mockCallback).toHaveBeenCalledTimes(1);
  });
});

describe('SceneManager', () => {
  it('should switch between registered scenes and trigger lifecycle methods', async () => {
    const root = new Container();
    const mockContext = {} as GameContext;
    const manager = new SceneManager(root, () => mockContext);

    const sceneAContainer = new Container();
    const enterAFn = vi.fn();
    const exitAFn = vi.fn();
    const updateAFn = vi.fn();

    const sceneA: Scene = {
      name: 'sceneA',
      container: sceneAContainer,
      enter: enterAFn,
      exit: exitAFn,
      update: updateAFn,
    };

    const sceneBContainer = new Container();
    const enterBFn = vi.fn();
    const exitBFn = vi.fn();
    const updateBFn = vi.fn();

    const sceneB: Scene = {
      name: 'sceneB',
      container: sceneBContainer,
      enter: enterBFn,
      exit: exitBFn,
      update: updateBFn,
    };

    manager.register(sceneA);
    manager.register(sceneB);

    await manager.switchTo('sceneA');
    expect(manager.getActiveScene()?.name).toBe('sceneA');
    expect(enterAFn).toHaveBeenCalledWith(mockContext, undefined);
    expect(root.children).toContain(sceneAContainer);

    manager.update(16);
    expect(updateAFn).toHaveBeenCalledWith(16);

    await manager.switchTo('sceneB', { param1: 'test' });
    expect(exitAFn).toHaveBeenCalled();
    expect(root.children).not.toContain(sceneAContainer);
    expect(manager.getActiveScene()?.name).toBe('sceneB');
    expect(enterBFn).toHaveBeenCalledWith(mockContext, { param1: 'test' });
    expect(root.children).toContain(sceneBContainer);
  });

  it('should display a Loading... overlay on black background when switching to battle scene', async () => {
    const root = new Container();
    const mockContext = {} as GameContext;
    const manager = new SceneManager(root, () => mockContext);

    let wasOverlayVisibleDuringEnter = false;
    const overviewScene: Scene = {
      name: 'overview',
      container: new Container(),
      enter: vi.fn(),
      exit: vi.fn(),
      update: vi.fn(),
    };
    const battleScene: Scene = {
      name: 'battle',
      container: new Container(),
      enter: async () => {
        wasOverlayVisibleDuringEnter = manager.isLoadingOverlayVisible();
      },
      exit: vi.fn(),
      update: vi.fn(),
    };

    manager.register(overviewScene);
    manager.register(battleScene);

    await manager.switchTo('overview');
    expect(manager.isLoadingOverlayVisible()).toBe(false);

    await manager.switchTo('battle');
    expect(wasOverlayVisibleDuringEnter).toBe(true);
    expect(manager.isLoadingOverlayVisible()).toBe(false);
  });

  it('should center Loading... text in viewport space for both ultrawide and mobile displays', async () => {
    // 1. Ultrawide 3440x1440 (minScale = 1440/1080 = 1.3333 -> local viewport = 2580 x 1080)
    const wideRoot = new Container();
    const wideScale = Math.min(3440 / 1920, 1440 / 1080);
    wideRoot.scale.set(wideScale, wideScale);
    const wideCtx = { app: { screen: { width: 3440, height: 1440 } } } as unknown as GameContext;
    const wideMgr = new SceneManager(wideRoot, () => wideCtx);

    let wideTextScreenX = 0;
    let wideTextScreenY = 0;
    wideMgr.register({ name: 'overview', container: new Container(), enter: vi.fn(), exit: vi.fn(), update: vi.fn() });
    wideMgr.register({
      name: 'battle',
      container: new Container(),
      enter: async () => {
        const overlay = wideMgr.getLoadingOverlay()!;
        const text = overlay.children[1];
        wideTextScreenX = text.position.x * wideRoot.scale.x;
        wideTextScreenY = text.position.y * wideRoot.scale.y;
      },
      exit: vi.fn(),
      update: vi.fn(),
    });
    await wideMgr.switchTo('overview');
    await wideMgr.switchTo('battle');
    expect(wideTextScreenX).toBeCloseTo(3440 / 2, 1);
    expect(wideTextScreenY).toBeCloseTo(1440 / 2, 1);

    // 2. Portrait mobile 390x844 (minScale = 390/1920 = 0.203125 -> local viewport = 1920 x 4155)
    const mobRoot = new Container();
    const mobScale = Math.min(390 / 1920, 844 / 1080);
    mobRoot.scale.set(mobScale, mobScale);
    const mobCtx = { app: { screen: { width: 390, height: 844 } } } as unknown as GameContext;
    const mobMgr = new SceneManager(mobRoot, () => mobCtx);

    let mobTextScreenX = 0;
    let mobTextScreenY = 0;
    mobMgr.register({ name: 'overview', container: new Container(), enter: vi.fn(), exit: vi.fn(), update: vi.fn() });
    mobMgr.register({
      name: 'battle',
      container: new Container(),
      enter: async () => {
        const overlay = mobMgr.getLoadingOverlay()!;
        const text = overlay.children[1];
        mobTextScreenX = text.position.x * mobRoot.scale.x;
        mobTextScreenY = text.position.y * mobRoot.scale.y;
      },
      exit: vi.fn(),
      update: vi.fn(),
    });
    await mobMgr.switchTo('overview');
    await mobMgr.switchTo('battle');
    expect(mobTextScreenX).toBeCloseTo(390 / 2, 1);
    expect(mobTextScreenY).toBeCloseTo(844 / 2, 1);
  });
});
