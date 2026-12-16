// PANAME — entry point.
import { loadCars } from './game/vehicles';
import { loadHeli } from './game/police';
import { Game } from './game/game';

const canvas = document.getElementById('c') as HTMLCanvasElement;

async function boot() {
  // models first (cars + heli), then the world is built synchronously by Game
  await Promise.all([loadCars(), loadHeli()]);
  const game = new Game(canvas);
  // upload the whole world to the GPU, render once behind the title, then go
  game.warmup();
  game.frame();
  game.setReady();
}

boot().catch((e) => {
  console.error(e);
  const ui = document.getElementById('ui')!;
  ui.innerHTML = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#000;color:#f55;font:16px monospace;padding:40px;white-space:pre-wrap">${String(e?.stack || e)}</div>`;
});
