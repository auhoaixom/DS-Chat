/** 相机无法打开的原因：权限被拒 / 设备没有可用摄像头 / 其他失败 */
export type CameraStreamError = 'denied' | 'unsupported' | 'failed'

/** 摄像头支持的缩放范围；设备不报这项时为 null，改用画面缩放兜底 */
export type CameraZoomRange = { min: number; max: number; step: number }

export interface CameraHandle {
  stream: MediaStream
  /** 设备是否支持手电筒（多数后置摄像头支持，前置一般不支持） */
  torchSupported: boolean
  /** 设备是否支持硬件缩放；不支持时由调用方改缩放画面 */
  zoom: CameraZoomRange | null
  setTorch(on: boolean): Promise<boolean>
  /** 返回实际生效的倍率；不支持或失败时为 null */
  setZoom(value: number): Promise<number | null>
  close(): void
}

/** 把 getUserMedia 抛出的错误归类，调用方据此决定提示还是回退系统相机 */
export const classifyCameraError = (error: unknown): CameraStreamError => {
  const name = error instanceof Error ? error.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'NotSupportedError':
    case 'TypeError':
      return 'unsupported'
    default:
      return 'failed'
  }
}

/** 设备给出的 zoom 能力；不可用或数值不合法时返回 null */
const readZoomRange = (raw: unknown): CameraZoomRange | null => {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const { min, max, step } = raw as { min?: unknown; max?: unknown; step?: unknown }
  if (typeof min !== 'number' || typeof max !== 'number' || !(max > min)) {
    return null
  }
  const safeStep = typeof step === 'number' && step > 0 ? step : 0.1
  // 1× 必须是可落到的位置，否则滑杆一上来就会跳一下
  return { min: Math.max(1, min), max, step: safeStep }
}

/**
 * 依次放宽约束重试：机型对分辨率与 facingMode 的支持差异很大，
 * 但权限被拒时立刻停下，不要反复弹系统授权框。
 */
const openStream = async (facing: 'environment' | 'user'): Promise<MediaStream> => {
  const media = navigator.mediaDevices
  if (!media?.getUserMedia) {
    throw new DOMException('getUserMedia is unavailable', 'NotSupportedError')
  }
  const attempts: MediaStreamConstraints[] = [
    {
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    },
    { audio: false, video: { facingMode: { ideal: facing } } },
    { audio: false, video: true },
  ]
  let last: unknown = null
  for (const constraints of attempts) {
    try {
      return await media.getUserMedia(constraints)
    } catch (error) {
      last = error
      if (classifyCameraError(error) === 'denied') {
        break
      }
    }
  }
  throw last ?? new Error('camera unavailable')
}

/** 打开摄像头并返回可关闭的句柄；失败时抛出原始错误交给 classifyCameraError */
export const openCameraStream = async (facing: 'environment' | 'user'): Promise<CameraHandle> => {
  const stream = await openStream(facing)
  const track = stream.getVideoTracks()[0]
  const capabilities = track?.getCapabilities?.() as
    | (MediaTrackCapabilities & { torch?: boolean; zoom?: unknown })
    | undefined
  const torchSupported = Boolean(track && capabilities?.torch)
  const zoom = readZoomRange(capabilities?.zoom)
  return {
    stream,
    torchSupported,
    zoom,
    async setTorch(on: boolean): Promise<boolean> {
      if (!track || !torchSupported) {
        return false
      }
      try {
        await track.applyConstraints({
          advanced: [{ torch: on } as unknown as MediaTrackConstraintSet],
        })
        return true
      } catch {
        return false
      }
    },
    async setZoom(value: number): Promise<number | null> {
      if (!track || !zoom) {
        return null
      }
      const next = Math.min(zoom.max, Math.max(zoom.min, value))
      try {
        await track.applyConstraints({
          advanced: [{ zoom: next } as unknown as MediaTrackConstraintSet],
        })
        return next
      } catch {
        return null
      }
    },
    close() {
      for (const item of stream.getTracks()) {
        item.stop()
      }
    },
  }
}

/** 长边上限：2048 已经够看清题目，文件大小与系统相机 quality 85 相当 */
const MAX_EDGE = 2048

/** 抓帧时要取的源矩形（相对整帧的像素坐标） */
export type CaptureRect = { sx: number; sy: number; sw: number; sh: number }

/**
 * 算出「取景窗里看到的那一块」在整帧里的位置。
 *
 * 预览用的是 `object-fit: cover`：窗口比换成宽屏时裁上下、窄屏时裁左右。
 * 抓帧原来画的是整帧，于是**拍到的比看到的多**——取景窗越小差得越多。
 * 这里按 cover 的规则把可见区域还原出来，再按缩放倍率从中心收一次。
 *
 * 缩放走硬件（改摄像头自身倍率）时传 `zoom: 1`：画面已经是放大后的，不能再裁第二遍。
 */
export const captureRect = ({
  videoWidth,
  videoHeight,
  viewWidth,
  viewHeight,
  zoom = 1,
}: {
  videoWidth: number
  videoHeight: number
  viewWidth: number
  viewHeight: number
  zoom?: number
}): CaptureRect => {
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 }
  }
  const videoAspect = videoWidth / videoHeight
  const viewAspect = viewWidth > 0 && viewHeight > 0 ? viewWidth / viewHeight : videoAspect
  let sw = videoWidth
  let sh = videoHeight
  if (videoAspect > viewAspect) {
    // 画面更宽：按高铺满，左右溢出
    sw = videoHeight * viewAspect
  } else {
    // 画面更窄（竖着拿手机时的常态）：按宽铺满，上下溢出
    sh = videoWidth / viewAspect
  }
  const scale = Math.max(1, zoom)
  sw /= scale
  sh /= scale
  return {
    sx: Math.round((videoWidth - sw) / 2),
    sy: Math.round((videoHeight - sh) / 2),
    sw: Math.max(1, Math.round(sw)),
    sh: Math.max(1, Math.round(sh)),
  }
}

/**
 * 抓取当前视频帧并编码成 JPEG。
 *
 * `rect` 由 `captureRect` 给出：只取取景窗里看见的那一块，让照片和取景一致。
 * 前摄预览是镜像的，抓图同样镜像回去——镜像关于水平中心对称，所以裁切矩形不用反过来算。
 */
export const captureFrame = async (
  video: HTMLVideoElement,
  mirrored: boolean,
  rect?: CaptureRect
): Promise<File> => {
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height) {
    throw new Error('camera frame is not ready')
  }
  const source: CaptureRect =
    rect && rect.sw > 0 && rect.sh > 0 ? rect : { sx: 0, sy: 0, sw: width, sh: height }
  const scale = Math.min(1, MAX_EDGE / Math.max(source.sw, source.sh))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(source.sw * scale)
  canvas.height = Math.round(source.sh * scale)
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('canvas is unavailable')
  }
  if (mirrored) {
    context.translate(canvas.width, 0)
    context.scale(-1, 1)
  }
  context.drawImage(
    video,
    source.sx,
    source.sy,
    source.sw,
    source.sh,
    0,
    0,
    canvas.width,
    canvas.height
  )
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.92)
  )
  if (!blob) {
    throw new Error('frame encoding failed')
  }
  return new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' })
}
