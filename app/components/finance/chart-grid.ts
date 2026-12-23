// Positions are fractions of the plot height, in the same direction as the ticks.
export function chartGrid(ticks: number[], height: number, left?: number, right?: number) {
  const close = (a: number, b: number) => Math.abs(a - b) * height < 18;
  const zeros: { at: number; left: boolean; right: boolean; split: boolean }[] = [];
  const shared = left !== undefined && right !== undefined && Math.abs(left - right) < 1e-9;
  // Two independent scales can cross zero a few pixels apart. Draw each
  // guide from its own axis to the centre without shifting either value.
  const split = !shared && left !== undefined && right !== undefined && close(left, right);
  if (left !== undefined) zeros.push({ at: left, left: true, right: shared, split });
  if (right !== undefined && !shared) zeros.push({ at: right, left: false, right: true, split });
  const regular = ticks.map((at, index) => ({ at, index }))
    .filter(tick => !zeros.some(zero => close(tick.at, zero.at)));
  return { regular, zeros };
}
