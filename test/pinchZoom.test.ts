import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clampZoom,
  formatZoom,
  pointerDistance,
  positionToZoom,
  snapZoom,
  zoomFromPinch,
  zoomToRatio,
} from '../src/components/camera/pinchZoom.js'

/** 双指缩放的换算：两指张开按比例放大，靠拢按比例缩小，结果夹在设备给的范围里 */

test('两指距离', () => {
  assert.equal(pointerDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5)
  assert.equal(pointerDistance({ x: 100, y: 10 }, { x: 100, y: 10 }), 0)
})

test('两指张开一倍 → 倍率翻倍', () => {
  assert.equal(
    zoomFromPinch({ startZoom: 1, startDistance: 100, distance: 200, min: 1, max: 5 }),
    2,
  )
})

test('两指靠拢 → 缩小，但不低于下限 1×', () => {
  assert.equal(
    zoomFromPinch({ startZoom: 2, startDistance: 200, distance: 100, min: 1, max: 5 }),
    1,
  )
})

test('超过设备上限时夹住', () => {
  assert.equal(
    zoomFromPinch({ startZoom: 3, startDistance: 100, distance: 400, min: 1, max: 5 }),
    5,
  )
})

test('起手距离为 0（两指重合）时不炸，保持起手倍率', () => {
  assert.equal(
    zoomFromPinch({ startZoom: 2.5, startDistance: 0, distance: 50, min: 1, max: 5 }),
    2.5,
  )
})

test('松手吸附：接近 1 就回 1，明显放大就保留', () => {
  assert.equal(snapZoom(1.03), 1)
  assert.equal(snapZoom(1), 1)
  assert.equal(snapZoom(1.2), 1.2)
})

test('倍率显示：整数不带小数，其余一位小数', () => {
  assert.equal(formatZoom(1), '1×')
  assert.equal(formatZoom(2), '2×')
  assert.equal(formatZoom(2.4), '2.4×')
  assert.equal(formatZoom(1.05), '1.1×')
})

test('clampZoom 双向夹紧', () => {
  assert.equal(clampZoom(0.4, 1, 5), 1)
  assert.equal(clampZoom(9, 1, 5), 5)
  assert.equal(clampZoom(2.5, 1, 5), 2.5)
})

/**
 * 自绘滑杆：手指的横坐标换倍率。
 *
 * 原生 `<input type=range>` 在这台机器的 WebView 里拖不动（只能点一下跳），
 * 所以位置自己算——这一组钉的就是那条换算。
 */

test('按在轨道最左 → 下限；最右 → 上限；正中 → 中间值', () => {
  const base = { left: 100, width: 200, min: 1, max: 5 }
  assert.equal(positionToZoom({ ...base, x: 100 }), 1)
  assert.equal(positionToZoom({ ...base, x: 300 }), 5)
  assert.equal(positionToZoom({ ...base, x: 200 }), 3)
})

test('手指滑出轨道两端时夹在范围内，不会算成 0 或负数', () => {
  const base = { left: 100, width: 200, min: 1, max: 5 }
  assert.equal(positionToZoom({ ...base, x: -500 }), 1)
  assert.equal(positionToZoom({ ...base, x: 9999 }), 5)
})

test('轨道宽度为 0（还没量出布局）时退回下限，不出现 NaN', () => {
  assert.equal(positionToZoom({ x: 50, left: 0, width: 0, min: 1, max: 5 }), 1)
})

test('倍率与轨道比例互相对应', () => {
  assert.equal(zoomToRatio(1, 1, 5), 0)
  assert.equal(zoomToRatio(5, 1, 5), 1)
  assert.equal(zoomToRatio(3, 1, 5), 0.5)
  assert.equal(zoomToRatio(9, 1, 5), 1)
  // 上下限相同（设备只报一个倍率）时不能除零
  assert.equal(zoomToRatio(2, 2, 2), 0)
})
