/** 取景窗里的一次双指手势换算成倍率，纯函数，便于单测钉住 */

export type Point = { x: number; y: number }

/** 两指之间的距离 */
export const pointerDistance = (a: Point, b: Point): number =>
  Math.hypot(a.x - b.x, a.y - b.y)

export const clampZoom = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** 松手时贴回 1× 的阈值：停在 1.03 这种位置，人眼看起来就是"没回正" */
const SNAP = 1.05

export const snapZoom = (value: number): number => (value < SNAP ? 1 : value)

/**
 * 双指缩放：用当前距离与起手距离的比值乘以起手倍率。
 *
 * 捏合时 `startDistance` 是起手两指距离、`distance` 是当前距离；
 * 两指靠拢 → 比值 < 1 → 缩小，张开 → 放大。结果夹在设备给出的范围里。
 */
export const zoomFromPinch = ({
  startZoom,
  startDistance,
  distance,
  min,
  max,
}: {
  startZoom: number
  startDistance: number
  distance: number
  min: number
  max: number
}): number => {
  if (!(startDistance > 0) || !Number.isFinite(distance) || distance <= 0) {
    return clampZoom(startZoom, min, max)
  }
  return clampZoom(startZoom * (distance / startDistance), min, max)
}

/** 倍率显示：整数不带小数，其余一位小数（1.0 与 1 只出现前者会被当成两个值） */
export const formatZoom = (value: number): string =>
  Number.isInteger(value) ? `${value}×` : `${value.toFixed(1)}×`

/** 横坐标落在轨道上的比例（0–1），用于自绘滑杆的填充宽度与圆点位置 */
export const zoomToRatio = (value: number, min: number, max: number): number => {
  if (!(max > min)) {
    return 0
  }
  return Math.min(1, Math.max(0, (value - min) / (max - min)))
}

/**
 * 手指横坐标换算成倍率：滑杆整条轨道都可拖，不必精确按在那个圆点上。
 *
 * 这也是不用原生 `<input type=range>` 的原因：在这台机器的 WebView 里，
 * 原生滑杆只有点轨道才跳、拖动完全不动（连一个没有任何样式的裸 range 也拖不动），
 * 所以改由我们自己接 pointer 事件算位置。
 */
export const positionToZoom = ({
  x,
  left,
  width,
  min,
  max,
}: {
  x: number
  left: number
  width: number
  min: number
  max: number
}): number => {
  if (!(width > 0)) {
    return min
  }
  const ratio = Math.min(1, Math.max(0, (x - left) / width))
  return clampZoom(min + ratio * (max - min), min, max)
}
