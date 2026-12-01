import { useEffect, useState } from 'react'
import { getFileViewType, isImage } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import { shareBlob } from '../../services/exportFile.js'
import { showToast } from '../base/toastState.js'
import type { FileViewStatus } from './attachmentView.js'
import { useFilePreview } from './filePreviewState.js'

/**
 * 首次读扑空后的补读时刻表（毫秒）。
 *
 * 不是猜时机，是垫在"发送即渲染"那个窗口上：`sendMessage` 里消息先上屏、原件随后才落盘
 * （见 store.ts 里 `pendingFiles` 那段）。首次读必然排在写事务之前，只能读到空。
 * 三次补读全部用尽仍然没有，才认定"原件不在这台设备上"——所以 `missing` 是结论，不是猜测。
 */
const RETRY_DELAYS = [150, 600, 2000]

const createViewUrl = (original: Blob, type: string) => {
  const blob = original.slice(0, original.size, type || 'application/octet-stream')
  if (type !== 'image/svg+xml') {
    return URL.createObjectURL(blob)
  }
  // SVG 缩略图用 data: 地址，单独打开图片时也与应用隔离。
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

type ViewState = {
  source: File | string
  type: string
  status: FileViewStatus
  url: string | null
  blob: Blob | null
}

/**
 * 草稿传 File，已发送的附件传 IndexedDB 原件 ID。
 *
 * `image` 由调用方给：已发送的附件应该用 `FileAttachment.isImage` 判类型，
 * 那是导入时沿用的权威字段；按扩展名判会在名字丢了后缀的图片上把它退化成文件卡片。
 *
 * 打开方式在原生容器里必须绕开浏览器语义：
 * 图片交给应用内预览层（`_blank` 会开出没有关闭入口的窗口），
 * 其余文件写入缓存后交给系统分享面板（`<a download>` 在 WebView 里没有接收方）。
 */
export const useFileView = (
  source: File | string,
  name: string,
  options?: { onCrop?: (() => void) | undefined; image?: boolean | undefined }
) => {
  const type = getFileViewType(name)
  const onCrop = options?.onCrop
  const showPreview = useFilePreview((state) => state.open)
  const [state, setState] = useState<ViewState>()

  useEffect(() => {
    let cancelled = false
    let timer = 0
    let liveUrl: string | null = null
    let attempt = 0

    const release = (value: string | null) => {
      if (value?.startsWith('blob:')) {
        URL.revokeObjectURL(value)
      }
    }

    const read = () => {
      const original = typeof source === 'string' ? loadFile(source) : Promise.resolve(source)
      void original
        .then(async (blob) => (blob ? { url: await createViewUrl(blob, type), blob } : null))
        .catch(() => null)
        .then((result) => {
          if (cancelled) {
            // 已经卸载：这次拿到的地址没人会显示，当场释放
            release(result?.url ?? null)
            return
          }
          if (result) {
            liveUrl = result.url
            setState({ source, type, status: 'ready', url: result.url, blob: result.blob })
            return
          }
          const delay = RETRY_DELAYS[attempt]
          attempt += 1
          if (delay === undefined) {
            setState({ source, type, status: 'missing', url: null, blob: null })
            return
          }
          timer = window.setTimeout(read, delay)
        })
    }
    read()

    return () => {
      cancelled = true
      if (timer !== 0) {
        window.clearTimeout(timer)
      }
      release(liveUrl)
    }
  }, [source, type])

  const current = state?.source === source && state.type === type ? state : undefined
  const status: FileViewStatus = current?.status ?? 'loading'
  const url = current?.url ?? null
  const image = options?.image ?? isImage(type)
  const open =
    status !== 'ready' || url === null
      ? undefined
      : image
        ? () => showPreview(url, name, onCrop)
        : () => {
            const blob = current?.blob
            if (blob) {
              void shareBlob(blob, name).catch(() => showToast({ key: 'fileOpenFailed' }))
            }
          }
  return { status, url, image, open }
}
