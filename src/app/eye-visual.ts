export interface LidPoint {
  /** Page time, ms (performance.now clock). */
  t: number;
  /** Lid gap as a share of the person's usual opening, or null while the camera delivers no usable eyes. */
  share: number | null;
}

export interface LidTrace {
  points: readonly LidPoint[];
  /** The eyes count as closed below this share. */
  closeShare: number;
  /** Page times of recent selections. */
  presses: readonly number[];
}

export interface VisualState {
  /** Progress of the closure being held, 0..1. */
  level: number;
  /** 0..1 ripple after a press (1 = just pressed). */
  flash: number;
  /** Safety gate open. */
  open: boolean;
}

const WINDOW_MS = 12_000;
/** The trace shows shares from 0 (shut) to this. */
const TOP_SHARE = 1.25;

const COLORS = {
  accent: "110,231,208",
  warm: "255,184,107",
  idle: "138,151,171",
};

/** The eyelids over the last seconds, as measured from the camera signal. Pure drawing. */
function drawLidTrace(ctx: CanvasRenderingContext2D, now: number, trace: LidTrace, top: number, bottom: number, open: boolean): void {
  const W = ctx.canvas.width;
  const x = (t: number) => ((t - (now - WINDOW_MS)) / WINDOW_MS) * W;
  const y = (share: number) => bottom - (Math.max(0, Math.min(TOP_SHARE, share)) / TOP_SHARE) * (bottom - top);

  ctx.save();
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 8]);
  ctx.strokeStyle = `rgba(${COLORS.warm},0.6)`;
  ctx.beginPath();
  ctx.moveTo(0, y(trace.closeShare));
  ctx.lineTo(W, y(trace.closeShare));
  ctx.stroke();
  ctx.setLineDash([]);

  // A selection is marked where it happened.
  ctx.strokeStyle = `rgba(${COLORS.warm},0.95)`;
  ctx.beginPath();
  for (const t of trace.presses) {
    if (t < now - WINDOW_MS) continue;
    ctx.moveTo(x(t), top);
    ctx.lineTo(x(t), bottom);
  }
  ctx.stroke();

  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = `rgba(${open ? COLORS.accent : COLORS.idle},1)`;
  ctx.beginPath();
  let drawing = false;
  for (const p of trace.points) {
    if (p.t < now - WINDOW_MS || p.share === null) {
      drawing = false; // a gap in the signal stays a gap in the picture
      continue;
    }
    if (drawing) ctx.lineTo(x(p.t), y(p.share));
    else ctx.moveTo(x(p.t), y(p.share));
    drawing = true;
  }
  ctx.stroke();
  ctx.restore();
}

/** The keyboard's signal card: only the trace. */
export function drawSignal(canvas: HTMLCanvasElement, now: number, trace: LidTrace, open: boolean): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawLidTrace(ctx, now, trace, 6, canvas.height - 6, open);
}

/** Setup: the ring that fills while the eyes are held closed, over the live trace. */
export function drawEyeProgress(canvas: HTMLCanvasElement, now: number, st: VisualState, trace: LidTrace): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const rgb = st.open ? COLORS.accent : COLORS.idle;
  const cx = W / 2;
  const cy = H * 0.4;
  const base = 150;
  const reach = 78;
  const level = Math.max(-0.35, Math.min(1.5, st.level));
  const r = base + level * reach;

  // Ambient glow
  const glowR = Math.min(r * 2.4, cy * 0.98, W / 2);
  const glow = ctx.createRadialGradient(cx, cy, Math.min(r * 0.2, glowR * 0.3), cx, cy, glowR);
  glow.addColorStop(0, `rgba(${rgb},${0.16 + Math.max(0, level) * 0.14})`);
  glow.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
  ctx.fill();

  // Threshold ring (where a press happens)
  ctx.save();
  ctx.setLineDash([6, 10]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(${COLORS.warm},0.55)`;
  ctx.beginPath();
  ctx.arc(cx, cy, base + reach, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Orb
  const orb = ctx.createRadialGradient(cx - r * 0.25, cy - r * 0.3, r * 0.1, cx, cy, r);
  orb.addColorStop(0, `rgba(${rgb},0.55)`);
  orb.addColorStop(0.7, `rgba(${rgb},0.16)`);
  orb.addColorStop(1, `rgba(${rgb},0.04)`);
  ctx.fillStyle = orb;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(8, r), 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = `rgba(${rgb},${st.open ? 0.95 : 0.5})`;
  ctx.stroke();

  // Press ripple
  if (st.flash > 0) {
    const rr = base + reach + (1 - st.flash) * 180;
    ctx.strokeStyle = `rgba(${COLORS.warm},${st.flash * 0.9})`;
    ctx.lineWidth = 3 + st.flash * 6;
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  }

  drawLidTrace(ctx, now, trace, H * 0.79, H * 0.98, st.open);
}
