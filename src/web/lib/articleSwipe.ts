export function articleSwipe(
  dx: number,
  dy: number,
  elapsedMs: number,
  width: number,
): 'next' | 'previous' | undefined {
  const distance = Math.abs(dx);
  if (distance < Math.abs(dy) * 1.5) return;

  // Allow a short flick, but require a deliberate drag for slower gestures.
  const dragDistance = Math.max(32, Math.min(44, width * 0.1));
  const flick = distance >= 24 && elapsedMs > 0 && distance / elapsedMs >= 0.2;
  if (!flick && distance < dragDistance) return;
  return dx < 0 ? 'next' : 'previous';
}
