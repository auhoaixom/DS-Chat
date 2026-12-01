import { App as CapacitorApp } from '@capacitor/app'
import clsx from 'clsx'
import { memo, useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  captureFrame,
  captureRect,
  classifyCameraError,
  openCameraStream,
  type CameraHandle,
  type CameraZoomRange,
} from '../../services/cameraStream.js'
import { IconCloseOutline16, IconFlashOutline16, IconSwitchCameraOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import {
  finishInAppCamera,
  getCameraFacing,
  setCameraFacing,
  useInAppCameraRequest,
  type CameraFacing,
} from './inAppCameraState.js'
import {
  clampZoom,
  formatZoom,
  pointerDistance,
  positionToZoom,
  snapZoom,
  zoomFromPinch,
  zoomToRatio,
} from './pinchZoom.js'
import styles from './InAppCamera.module.css'

/** 设备不报缩放能力时的画面缩放范围（放大了只是把已有像素拉大，别给太大） */
const SOFTWARE_ZOOM = { min: 1, max: 5, step: 0.1 }
/** 硬件缩放时写约束的最小间隔：每帧都 applyConstraints 会卡住预览 */
const APPLY_INTERVAL = 60
/** 回前台重开流的防抖：切一下回来可能连着触发两次，太密会把刚拿到的流又关掉 */
const RESUME_DELAY = 300

/**
 * 自建相机：取景、补光、缩放、前后切换、快门都在应用内，
 * 拍完直接进裁剪页，绕开系统相机那个「✗ / ✓」确认页。
 *
 * 取景窗只占屏幕中上部分，按钮全部落在下方的黑色控制区里——
 * 全屏取景时那一排按钮正好在手心里，用户既看不见画面、也看不见按钮。
 */
/**
 * 等"第一帧真的画上来"。
 *
 * `video.play()` 返回的时候画面往往还是空的——这台机器上要等几百毫秒到一两秒。
 * 在那之前把 video 露出来，看到的是它自己的默认底色，也就是"相机加载时的白色画面"。
 * 所以 ready 的判据必须是首帧，而不是 play() 的 Promise。
 *
 * 兜底两秒：万一某个 WebView 不回调（`requestVideoFrameCallback` 行为不一致），
 * 也要把控件放出来，不能让人对着一个关不掉的界面干等。
 */
const whenFirstFrame = (video: HTMLVideoElement, callback: () => void) => {
  let done = false
  const fire = () => {
    if (done) {
      return
    }
    done = true
    callback()
  }
  const timer = window.setTimeout(fire, 2000)
  const finish = () => {
    window.clearTimeout(timer)
    fire()
  }
  if (typeof video.requestVideoFrameCallback === 'function') {
    video.requestVideoFrameCallback(() => finish())
    return
  }
  if (video.readyState >= 2) {
    finish()
    return
  }
  video.addEventListener('loadeddata', () => finish(), { once: true })
}

export const InAppCamera = memo(function InAppCamera() {
  const request = useInAppCameraRequest()
  // 每次打开都从后置摄像头、关闭补光的状态开始
  if (!request) {
    return null
  }
  return <CameraView />
})

const CameraView = () => {
  const t = useTranslate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const handleRef = useRef<CameraHandle | null>(null)
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ startDistance: number; startZoom: number } | null>(null)
  const lastApplyRef = useRef(0)
  const [facing, setFacing] = useState<CameraFacing>(getCameraFacing)
  const [ready, setReady] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [torchAvailable, setTorchAvailable] = useState(false)
  const [zoomRange, setZoomRange] = useState<CameraZoomRange | null>(null)
  const [zoom, setZoom] = useState(1)
  const [flash, setFlash] = useState(false)
  const [capturing, setCapturing] = useState(false)
  /** 每加一次就重开一次流：从后台回来时摄像头已被系统停掉，只能重取 */
  const [generation, setGeneration] = useState(0)
  const mirrored = facing === 'user'
  const zoomable = zoomRange ?? SOFTWARE_ZOOM

  const switchFacing = useCallback(() => {
    setFacing((value) => {
      const next: CameraFacing = value === 'environment' ? 'user' : 'environment'
      setCameraFacing(next)
      return next
    })
  }, [])

  useEffect(() => {
    let disposed = false
    // 在 effect 内取一次节点引用，清理时用的就是这一份
    const video = videoRef.current
    setReady(false)
    setTorchAvailable(false)
    setTorchOn(false)

    openCameraStream(facing)
      .then(async (handle) => {
        if (disposed) {
          handle.close()
          return
        }
        handleRef.current = handle
        setTorchAvailable(handle.torchSupported)
        setZoomRange(handle.zoom)
        setZoom(handle.zoom ? handle.zoom.min : 1)
        if (video) {
          video.srcObject = handle.stream
          try {
            await video.play()
          } catch {
            // 自动播放被拦时不阻断：画面依然会随首帧到达而显示
          }
          if (!disposed) {
            whenFirstFrame(video, () => {
              if (!disposed) {
                setReady(true)
              }
            })
          }
        } else if (!disposed) {
          setReady(true)
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          // 打不开就带着原因退出，由调用方决定提示还是回退系统相机
          finishInAppCamera({ error: classifyCameraError(error) })
        }
      })

    return () => {
      disposed = true
      handleRef.current?.close()
      handleRef.current = null
      if (video) {
        video.srcObject = null
      }
    }
  }, [facing, generation])

  /**
   * 从后台回来，摄像头已经被系统停掉了：画面停在最后一帧、按钮全都还能按，
   * 但流已经死了（点快门拍出来的是那张死帧）。这里重开一次流，等它重新出画面。
   *
   * 两个来源都要听：网页侧的 `visibilitychange` 在部分机型上不触发，
   * 原生侧的 `appStateChange` 更可靠；两个都到就用防抖合成一次。
   */
  useEffect(() => {
    let timer = 0
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setGeneration((value) => value + 1), RESUME_DELAY)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        schedule()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    const subscription = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        schedule()
      }
    })
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearTimeout(timer)
      void subscription.then((handle) => handle.remove())
    }
  }, [])

  /** 缩放：设备支持就改摄像头自身倍率（预览与照片同时生效），不支持就缩放画面 */
  const applyZoom = useCallback((value: number) => {
    const handle = handleRef.current
    if (handle?.zoom) {
      const clamped = clampZoom(value, handle.zoom.min, handle.zoom.max)
      setZoom(clamped)
      void handle.setZoom(clamped)
      return
    }
    setZoom(clampZoom(value, SOFTWARE_ZOOM.min, SOFTWARE_ZOOM.max))
  }, [])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointersRef.current.size !== 2) {
      return
    }
    const [first, second] = [...pointersRef.current.values()]
    pinchRef.current = { startDistance: pointerDistance(first, second), startZoom: zoom }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) {
      return
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const pinch = pinchRef.current
    if (!pinch || pointersRef.current.size !== 2) {
      return
    }
    const [first, second] = [...pointersRef.current.values()]
    const next = zoomFromPinch({
      startZoom: pinch.startZoom,
      startDistance: pinch.startDistance,
      distance: pointerDistance(first, second),
      min: zoomable.min,
      max: zoomable.max,
    })
    setZoom(next)
    // 硬件缩放：别每一帧都写约束，按固定间隔下发
    const now = performance.now()
    if (zoomRange && now - lastApplyRef.current >= APPLY_INTERVAL) {
      lastApplyRef.current = now
      void handleRef.current?.setZoom(next)
    }
  }

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.delete(event.pointerId)) {
      return
    }
    if (pointersRef.current.size >= 2 || !pinchRef.current) {
      return
    }
    pinchRef.current = null
    // 松手吸附：停在 1.03 看起来就是"没回正"
    applyZoom(snapZoom(zoom))
  }

  /** 手指横坐标换算成倍率；整条轨道都是拖拽区，不用精确按在圆点上 */
  const zoomAt = (clientX: number) => {
    const track = trackRef.current
    if (!track) {
      return zoom
    }
    const box = track.getBoundingClientRect()
    return positionToZoom({
      x: clientX,
      left: box.left,
      width: box.width,
      min: zoomable.min,
      max: zoomable.max,
    })
  }

  const onTrackDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    draggingRef.current = true
    applyZoom(zoomAt(event.clientX))
  }

  const onTrackMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) {
      return
    }
    applyZoom(zoomAt(event.clientX))
  }

  const onTrackUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) {
      return
    }
    draggingRef.current = false
    applyZoom(snapZoom(zoomAt(event.clientX)))
  }

  const close = useCallback(() => {
    finishInAppCamera(null)
  }, [])

  const shoot = useCallback(async () => {
    const video = videoRef.current
    if (!video || !ready || capturing) {
      return
    }
    setCapturing(true)
    setFlash(true)
    window.setTimeout(() => setFlash(false), 120)
    try {
      // 拍「取景窗里看到的那一块」：cover 裁切 + 软件缩放换算成源矩形
      const view = previewRef.current?.getBoundingClientRect()
      const rect =
        view && view.width > 0 && view.height > 0
          ? captureRect({
              videoWidth: video.videoWidth,
              videoHeight: video.videoHeight,
              viewWidth: view.width,
              viewHeight: view.height,
              // 硬件缩放时画面已经是放大后的，不能再裁第二遍
              zoom: zoomRange ? 1 : zoom,
            })
          : undefined
      const file = await captureFrame(video, mirrored, rect)
      finishInAppCamera({ file })
    } catch {
      showToast({ key: 'cameraFailed' })
      setCapturing(false)
    }
  }, [capturing, mirrored, ready, zoom, zoomRange])

  const toggleTorch = useCallback(async () => {
    const next = !torchOn
    const applied = await handleRef.current?.setTorch(next)
    if (applied) {
      setTorchOn(next)
    } else {
      setTorchAvailable(false)
    }
  }, [torchOn])

  return (
    <div className={clsx(styles.overlay, ready && styles.ready)}>
      <div
        ref={previewRef}
        className={styles.preview}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <video
          ref={videoRef}
          className={styles.video}
          // 镜像与软件缩放都写在 transform 上：捏合要跟手，所以不加过渡
          style={{
            transform: `${mirrored ? 'scaleX(-1) ' : ''}scale(${zoomRange ? 1 : zoom})`,
          }}
          playsInline
          muted
          autoPlay
        />
        {flash ? <div className={styles.flash} /> : null}
        <div className={styles.header}>
          <button
            type="button"
            className={styles.iconButton}
            aria-label={t('cameraClose')}
            onClick={close}
          >
            <IconCloseOutline16 />
          </button>
        </div>
      </div>
      <div className={styles.controls}>
        <div className={styles.zoomRow}>
          <span className={styles.zoomValue}>{formatZoom(zoom)}</span>
          {/*
            自绘滑杆：原生 `<input type=range>` 在这台机器的 WebView 里只能点轨道跳、拖不动
            （裸 range 也一样），所以位置全靠 pointer 事件自己算，整条轨道都是拖拽区。
          */}
          <div
            ref={trackRef}
            className={styles.zoomTrack}
            role="slider"
            tabIndex={0}
            aria-label={t('cameraZoom')}
            aria-valuemin={zoomable.min}
            aria-valuemax={zoomable.max}
            aria-valuenow={zoom}
            aria-valuetext={formatZoom(zoom)}
            onPointerDown={onTrackDown}
            onPointerMove={onTrackMove}
            onPointerUp={onTrackUp}
            onPointerCancel={onTrackUp}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                return
              }
              event.preventDefault()
              const delta = event.key === 'ArrowRight' ? zoomable.step : -zoomable.step
              applyZoom(zoom + delta)
            }}
          >
            <span className={styles.zoomRail} aria-hidden />
            <span
              className={styles.zoomFill}
              style={{ width: `${zoomToRatio(zoom, zoomable.min, zoomable.max) * 100}%` }}
              aria-hidden
            />
            <span
              className={styles.zoomThumb}
              style={{ left: `${zoomToRatio(zoom, zoomable.min, zoomable.max) * 100}%` }}
              aria-hidden
            />
          </div>
          <span className={styles.zoomValue}>{formatZoom(zoom)}</span>
        </div>
        <div className={styles.footer}>
          {torchAvailable ? (
            <button
              type="button"
              className={clsx(styles.iconButton, torchOn && styles.active)}
              aria-label={t('cameraTorch')}
              aria-pressed={torchOn}
              onClick={() => void toggleTorch()}
            >
              <IconFlashOutline16 />
            </button>
          ) : (
            // 补光不可用时也要占位，否则快门会被挤偏
            <span className={styles.spacer} aria-hidden />
          )}
          <button
            type="button"
            className={clsx(styles.shutter, (!ready || capturing) && styles.shutterDisabled)}
            aria-label={t('cameraShutter')}
            aria-disabled={!ready || capturing}
            onClick={() => void shoot()}
          >
            <span className={styles.shutterInner} />
          </button>
          <button
            type="button"
            className={styles.iconButton}
            aria-label={t('cameraSwitch')}
            onClick={switchFacing}
          >
            <IconSwitchCameraOutline16 />
          </button>
        </div>
      </div>
    </div>
  )
}
