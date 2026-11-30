import { initWebGLFixes } from "./shared/webgl-fixes";
initWebGLFixes();

import { Application, TextStyle } from "pixi.js";
import { GAME_FONT_FAMILY } from "./battle/settings";
import { HexesApp } from "./app";

TextStyle.defaultTextStyle.fontFamily = GAME_FONT_FAMILY;

export const app = new Application();


const sapp = new HexesApp(app);
// Ideally, we should simply call `await sapp.initialize();` here, but it seems there are some issues
// with Vite's support of top-level await.

(async () => {
  await sapp.initialize();
})();