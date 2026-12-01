import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

/** 浏览器里沿用 <a download> 触发普通下载 */
const downloadInBrowser = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * 原生 Filesystem 的写入接口只接受 Base64 字符串：
 * 直接把 Blob 传过去会在参数校验阶段失败（writeFile input parameters aren't valid）。
 */
const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        reject(new Error('Unable to read blob'))
        return
      }
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read blob'))
    reader.readAsDataURL(blob)
  })

/**
 * 分块写入的块大小。把整包一次性转成 base64，会在 WebView 堆上留下约 1.33 倍体积的字符串，
 * 几十 MB 的历史归档直接 OOM（Failed to allocate ... byte allocation）。
 * 每块独立编解码，峰值只跟块大小有关。块长取 3 的整数倍，base64 分块拼接不会错位。
 */
const CHUNK_SIZE = 3 * 1024 * 1024

/**
 * 把 Blob 分块写进应用缓存目录，返回它的 `file://` 地址。
 *
 * 只写缓存、不交出去：分享面板（`shareBlob`）和存相册（`saveImage`）都先落到这里，
 * 再各自把地址交给系统。
 */
export const writeCacheFile = async (
  blob: Blob,
  name: string,
  /** 写缓存文件时按块回报进度（已写字节 / 总字节）；80MB 要分二十多块，不给反馈就是干等 */
  onProgress?: (written: number, total: number) => void,
): Promise<string> => {
  for (let offset = 0; offset <= blob.size; offset += CHUNK_SIZE) {
    const data = await toBase64(blob.slice(offset, offset + CHUNK_SIZE))
    if (offset === 0) {
      // 第一块用 writeFile 覆盖同名旧文件，后续块接着追加
      await Filesystem.writeFile({ path: name, data, directory: Directory.Cache })
    } else {
      await Filesystem.appendFile({ path: name, data, directory: Directory.Cache })
    }
    onProgress?.(Math.min(blob.size, offset + CHUNK_SIZE), blob.size)
  }
  const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache })
  return uri
}

/**
 * 把 Blob 交给系统处理，返回**用户有没有真的把它交出去**。
 * 原生容器没有下载管理器接管 <a download>，也没有可用于 _blank 的窗口管理，
 * 因此写入应用缓存目录后交给系统分享面板：用户可以存到文件管理器，或选择其他应用打开。
 * 导出 ZIP 与打开 PDF / 文档共用这一条路径。
 *
 * 返回 `false` 只有一个含义：用户在分享面板上按了取消。调用方必须区分开——
 * 「备份已生成」这种话在文件根本没被交出去的时候说，是会让人以为存好了的。
 */
export const shareBlob = async (
  blob: Blob,
  name: string,
  /** 写缓存文件时按块回报进度（已写字节 / 总字节）；80MB 要分二十多块，不给反馈就是干等 */
  onProgress?: (written: number, total: number) => void,
): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) {
    downloadInBrowser(blob, name)
    return true
  }
  const uri = await writeCacheFile(blob, name, onProgress)
  try {
    await Share.share({ title: name, files: [uri] })
    return true
  } catch (error) {
    // 用户关掉系统面板时，插件的 activityResult 里是
    // `if (RESULT_CANCELED) call.reject("Share canceled")` —— 它把「不想分享了」
    // 也当成异常抛出来。那是正常操作，不是失败，更不能在界面上报红字。
    if (/cancel/i.test(error instanceof Error ? error.message : String(error))) {
      return false
    }
    throw error
  }
}
