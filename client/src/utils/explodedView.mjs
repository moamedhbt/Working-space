// Display-only offsets. Input geometry and the CAD/export model are never modified.
export function explodedOffset(vertices, bbox, index, count, percent) {
  const strength = Math.min(100, Math.max(0, Number(percent) || 0)) / 100;
  if (!strength || count < 2 || !vertices || vertices.length < 3 || !bbox?.min || !bbox?.max) return [0, 0, 0];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < vertices.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = vertices[i + axis];
      if (!Number.isFinite(value)) return [0, 0, 0];
      min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
    }
  }
  const direction = min.map((n, axis) => (n + max[axis] - bbox.min[axis] - bbox.max[axis]) / 2);
  let length = Math.hypot(...direction);
  if (length < 1e-8) {
    const angle = (index / count) * Math.PI * 2;
    direction.splice(0, 3, Math.cos(angle), Math.sin(angle), 0.35 * (index % 2 ? 1 : -1));
    length = Math.hypot(...direction);
  }
  const size = Math.max(...bbox.min.map((v, axis) => Math.abs(bbox.max[axis] - v)), 1);
  return direction.map(v => v / length * size * 0.45 * strength);
}
