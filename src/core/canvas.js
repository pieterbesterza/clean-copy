export function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export async function canvasBytes(canvas, type, quality) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  if (!blob || blob.type !== type) throw new Error('This picture is too large to save.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Gives the memory back straight away instead of waiting for the garbage collector. */
export const release = (canvas) => { canvas.width = canvas.height = 0; };

/** Black out rectangles given in page units. */
export function blackOut(ctx, boxes, scale) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000';
  for (const [x0, y0, x1, y1] of boxes) {
    const left = Math.floor(x0 * scale), top = Math.floor(y0 * scale);
    ctx.fillRect(left, top, Math.ceil(x1 * scale) - left, Math.ceil(y1 * scale) - top);
  }
  ctx.restore();
}
