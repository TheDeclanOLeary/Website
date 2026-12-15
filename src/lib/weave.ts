export type ThemeName = 'kanagawa' | 'catppuccin' | 'monochrome';

export interface PeanoOptions {
  theme?: ThemeName;
  dualWeave?: boolean;
  order?: 2 | 3; // 2 = 9x9, 3 = 27x27
  baseOpacity?: number;
  waveSpeed?: number;
  ambientPulses?: boolean;
}

interface ThemePalette {
  bg: string;
  ribbonStroke: string;
  ribbonHighlight: string;
  ribbonCore: string;
  waveA: string;
  waveB: string;
}

interface Point {
  x: number;
  y: number;
}

interface WavePoint {
  curve: 'A' | 'B';
  pos: number;
  dir: 1 | -1;
  life: number;
  maxLife: number;
  radius: number;
}

const CURSOR_EMIT_INTERVAL_MS = 90;
const MAX_ACTIVE_LIGHTS = 24;

export const THEMES: Record<ThemeName, ThemePalette> = {
  kanagawa: {
    bg: '#16161d',
    ribbonStroke: '#7e9cd8',
    ribbonHighlight: '#dcd7ba',
    ribbonCore: '#16161d',
    waveA: '#7fb4ca',
    waveB: '#e6c384',
  },
  catppuccin: {
    bg: '#181825',
    ribbonStroke: '#89b4fa',
    ribbonHighlight: '#cdd6f4',
    ribbonCore: '#181825',
    waveA: '#89dceb',
    waveB: '#f5c2e7',
  },
  monochrome: {
    bg: '#0c0c0e',
    ribbonStroke: '#a1a1aa',
    ribbonHighlight: '#ffffff',
    ribbonCore: '#0c0c0e',
    waveA: '#ffffff',
    waveB: '#d4d4d8',
  },
};

function generatePeano(order: number): Point[] {
  if (order === 0) return [{ x: 0, y: 0 }];
  const prev = generatePeano(order - 1);
  const s = 3 ** (order - 1);
  const m = s - 1;
  const out: Point[] = [];

  const blocks: Array<[number, number, boolean, boolean]> = [
    [0, 0, false, false],
    [0, 1, true, false],
    [0, 2, false, false],
    [1, 2, false, true],
    [1, 1, true, true],
    [1, 0, false, true],
    [2, 0, false, false],
    [2, 1, true, false],
    [2, 2, false, false],
  ];

  for (const [bx, by, flipX, flipY] of blocks) {
    for (const p of prev) {
      out.push({
        x: bx * s + (flipX ? m - p.x : p.x),
        y: by * s + (flipY ? m - p.y : p.y),
      });
    }
  }
  return out;
}

export class PeanoWeaveEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private foreground: HTMLCanvasElement;
  private foregroundCtx: CanvasRenderingContext2D;

  private opts: Required<PeanoOptions>;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private cellSize = 48;
  private ribbonWidth = 16;
  private wallWidth = 3;

  private ptsA: Point[] = [];
  private ptsB: Point[] = [];

  private waves: WavePoint[] = [];
  private rafId = 0;
  private lastTime = 0;
  private lastPointerX = -9999;
  private lastPointerY = -9999;
  private lastPointerTime = -Infinity;
  private ambientTimer = 0;
  private resizeObserver: ResizeObserver;

  constructor(canvas: HTMLCanvasElement, options: PeanoOptions = {}) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context');
    this.ctx = ctx;

    this.offscreen = document.createElement('canvas');
    const offCtx = this.offscreen.getContext('2d');
    if (!offCtx) throw new Error('Could not initialize offscreen 2D context');
    this.offCtx = offCtx;

    this.foreground = document.createElement('canvas');
    const foregroundCtx = this.foreground.getContext('2d');
    if (!foregroundCtx) throw new Error('Could not initialize foreground 2D context');
    this.foregroundCtx = foregroundCtx;

    this.opts = {
      theme: options.theme ?? 'kanagawa',
      dualWeave: options.dualWeave ?? true,
      order: options.order ?? 3,
      baseOpacity: options.baseOpacity ?? 0.22,
      waveSpeed: options.waveSpeed ?? 12,
      ambientPulses: options.ambientPulses ?? false,
    };

    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handleCustomPulse = this.handleCustomPulse.bind(this);
    this.tick = this.tick.bind(this);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(document.documentElement);

    window.addEventListener('pointermove', this.handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', this.handlePointerDown, { passive: true });
    window.addEventListener('peano:pulse', this.handleCustomPulse as EventListener);

    this.resize();
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  public updateOptions(patch: Partial<PeanoOptions>): void {
    const needsRebuild =
      (patch.order !== undefined && patch.order !== this.opts.order) ||
      (patch.dualWeave !== undefined && patch.dualWeave !== this.opts.dualWeave);
    const needsRedraw =
      needsRebuild ||
      patch.theme !== undefined ||
      patch.baseOpacity !== undefined;

    Object.assign(this.opts, patch);

    if (needsRebuild) this.buildGeometry();
    if (needsRedraw) this.renderStaticCache();
  }

  public destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('peano:pulse', this.handleCustomPulse as EventListener);
  }

  private resize(): void {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.offscreen.width = this.canvas.width;
    this.offscreen.height = this.canvas.height;
    this.foreground.width = this.canvas.width;
    this.foreground.height = this.canvas.height;

    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.offCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.foregroundCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.buildGeometry();
    this.renderStaticCache();
  }

  private buildGeometry(): void {
    const gridN = 3 ** this.opts.order;
    const rawA = generatePeano(this.opts.order);
    const rawB = rawA.map((p) => ({
      x: gridN - 1 - p.y + 0.5,
      y: p.x + 0.5,
    }));

    const span = gridN - 1;
    this.cellSize = Math.max(38, Math.ceil(Math.max(this.width, this.height) / (span - 1)));
    this.ribbonWidth = Math.max(10, Math.round(this.cellSize * 0.34));
    this.wallWidth = Math.max(2, Math.round(this.ribbonWidth * 0.22));

    const totalSize = span * this.cellSize;
    const offsetX = (this.width - totalSize) * 0.5;
    const offsetY = (this.height - totalSize) * 0.5;

    const toScreen = (p: Point): Point => ({
      x: offsetX + p.x * this.cellSize,
      y: offsetY + p.y * this.cellSize,
    });

    this.ptsA = rawA.map(toScreen);
    this.ptsB = rawB.map(toScreen);
  }

  private drawRibbonPath(
    ctx: CanvasRenderingContext2D,
    pts: Point[],
    strokeColor: string | CanvasGradient,
    highlightColor: string,
    coreColor: string,
    bgKnockout: string,
    alpha: number,
    includeKnockout = true,
    lineCap: CanvasLineCap = 'square'
  ): void {
    if (pts.length < 2) return;
    const rw = this.ribbonWidth;
    const innerWidth = Math.max(3, rw - this.wallWidth * 2);
    const gap = Math.max(3, Math.round(rw * 0.28));

    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
    };

    ctx.save();
    ctx.lineCap = lineCap;
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 4;

    if (includeKnockout) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = bgKnockout;
      ctx.lineWidth = rw + gap * 2;
      trace();

      ctx.save();
      ctx.translate(-0.75, -0.75);
      ctx.globalAlpha = Math.min(1, alpha * 0.7);
      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = rw;
      trace();
      ctx.restore();
    }

    ctx.globalAlpha = alpha;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = rw;
    trace();

    ctx.globalAlpha = 1;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = innerWidth;
    trace();

    ctx.restore();
  }

  private renderStaticCache(): void {
    const palette = THEMES[this.opts.theme];
    const ctx = this.offCtx;

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    this.drawRibbonPath(
      ctx,
      this.ptsA,
      palette.ribbonStroke,
      palette.ribbonHighlight,
      palette.ribbonCore,
      palette.bg,
      this.opts.baseOpacity,
      true
    );

    if (this.opts.dualWeave) {
      this.foregroundCtx.clearRect(0, 0, this.width, this.height);
      this.drawRibbonPath(
        this.foregroundCtx,
        this.ptsB,
        palette.ribbonStroke,
        palette.ribbonHighlight,
        palette.ribbonCore,
        palette.bg,
        this.opts.baseOpacity,
        true
      );
    }
  }

  private samplePoint(pts: Point[], idx: number): Point {
    const clamped = Math.max(0, Math.min(pts.length - 1, idx));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(pts.length - 1, i0 + 1);
    const t = clamped - i0;
    return {
      x: pts[i0].x + (pts[i1].x - pts[i0].x) * t,
      y: pts[i0].y + (pts[i1].y - pts[i0].y) * t,
    };
  }

  private projectOntoCurve(pts: Point[], x: number, y: number): { pos: number; dist2: number } {
    let bestPos = 0;
    let bestDist2 = Infinity;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const len2 = abx * abx + aby * aby || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * abx + (y - a.y) * aby) / len2));
      const px = a.x + abx * t;
      const py = a.y + aby * t;
      const d2 = (x - px) ** 2 + (y - py) ** 2;

      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestPos = i + t;
      }
    }
    return { pos: bestPos, dist2: bestDist2 };
  }

  private spawnPairAt(
    x: number,
    y: number,
    source: 'cursor' | 'pulse',
    strength = 1
  ): void {
    const nearA = this.projectOntoCurve(this.ptsA, x, y);
    let curve: 'A' | 'B' = 'A';
    let pos = nearA.pos;
    let bestDist2 = nearA.dist2;

    if (this.opts.dualWeave) {
      const nearB = this.projectOntoCurve(this.ptsB, x, y);
      if (nearB.dist2 < bestDist2) {
        curve = 'B';
        pos = nearB.pos;
        bestDist2 = nearB.dist2;
      }
    }

    const maxReach = this.cellSize * 1.25;
    if (bestDist2 > maxReach * maxReach) return;

    const maxLife = (source === 'cursor' ? 0.9 : 1.25) * strength;
    const radius = this.cellSize * (source === 'cursor' ? 0.85 : 1.15);

    this.waves.push(
      { curve, pos, dir: 1, life: maxLife, maxLife, radius },
      { curve, pos, dir: -1, life: maxLife, maxLife, radius }
    );

    if (this.waves.length > MAX_ACTIVE_LIGHTS) {
      this.waves.splice(0, this.waves.length - MAX_ACTIVE_LIGHTS);
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (e.timeStamp - this.lastPointerTime < CURSOR_EMIT_INTERVAL_MS) return;

    const dist = Math.hypot(e.clientX - this.lastPointerX, e.clientY - this.lastPointerY);
    if (dist < 18) return;

    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.lastPointerTime = e.timeStamp;
    this.spawnPairAt(e.clientX, e.clientY, 'cursor', 1);
  }

  private handlePointerDown(e: PointerEvent): void {
    this.spawnPairAt(e.clientX, e.clientY, 'pulse', 1.2);
  }

  private handleCustomPulse(e: CustomEvent<{ x?: number; y?: number; strength?: number }>): void {
    const x = e.detail?.x ?? this.width * 0.5;
    const y = e.detail?.y ?? this.height * 0.5;
    this.spawnPairAt(x, y, 'pulse', e.detail?.strength ?? 1.15);
  }

  private drawWavePoint(w: WavePoint, palette: ThemePalette): void {
    const pts = w.curve === 'A' ? this.ptsA : this.ptsB;
    const center = this.samplePoint(pts, w.pos);
    const lifeRatio = w.life / w.maxLife;
    const alpha = Math.sin(lifeRatio * Math.PI * 0.5) * 0.95;
    const color = w.curve === 'A' ? palette.waveA : palette.waveB;

    const segSpan = Math.ceil(w.radius / this.cellSize) + 1;
    const startIdx = Math.max(0, Math.floor(w.pos) - segSpan);
    const endIdx = Math.min(pts.length - 1, Math.ceil(w.pos) + segSpan);

    const localSlice: Point[] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      localSlice.push(pts[i]);
    }
    if (localSlice.length < 2) return;

    const ctx = this.ctx;
    ctx.save();

    // Clip strictly to the radial circle around the moving point so distant segments never light up
    ctx.beginPath();
    ctx.arc(center.x, center.y, w.radius, 0, Math.PI * 2);
    ctx.clip();

    const grad = ctx.createRadialGradient(
      center.x,
      center.y,
      0,
      center.x,
      center.y,
      w.radius
    );
    grad.addColorStop(0, palette.ribbonHighlight);
    grad.addColorStop(0.4, color);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    this.drawRibbonPath(
      ctx,
      localSlice,
      grad,
      palette.ribbonHighlight,
      palette.ribbonCore,
      palette.bg,
      alpha,
      false,
      'butt'
    );

    ctx.restore();
  }

  private tick(now: number): void {
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.opts.ambientPulses) {
      this.ambientTimer += dt;
      if (this.ambientTimer > 2.8) {
        this.ambientTimer = 0;
        this.spawnPairAt(
          Math.random() * this.width,
          Math.random() * this.height,
          'pulse',
          1
        );
      }
    }

    this.ctx.drawImage(this.offscreen, 0, 0, this.width, this.height);

    const palette = THEMES[this.opts.theme];
    const maxPos = this.ptsA.length - 1;

    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.pos += w.dir * this.opts.waveSpeed * dt;
      w.life -= dt;

      if (w.life <= 0 || w.pos < 0 || w.pos > maxPos) {
        this.waves.splice(i, 1);
        continue;
      }

      if (w.curve === 'A') this.drawWavePoint(w, palette);
    }

    if (this.opts.dualWeave) {
      // The foreground ribbon and its knockout cover lower lights at each crossing.
      this.ctx.drawImage(this.foreground, 0, 0, this.width, this.height);
      for (let i = this.waves.length - 1; i >= 0; i--) {
        const w = this.waves[i];
        if (w.curve === 'B') this.drawWavePoint(w, palette);
      }
    }

    this.rafId = requestAnimationFrame(this.tick);
  }
}
