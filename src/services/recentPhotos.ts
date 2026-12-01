import { Capacitor, registerPlugin } from '@capacitor/core'
import { shareBlob, writeCacheFile } from './exportFile.js'

/** none 未授权；limited 只允许访问选中的照片（Android 14+）；full 全部授权 */
export type PhotosAccess = 'none' | 'limited' | 'full' | 'unsupported'

type RecentPhoto = { id: string; name: string; thumbnail: string }

interface RecentPhotosPlugin {
  check(): Promise<{ state: 'none' | 'limited' | 'full' }>
  request(): Promise<{ state: 'none' | 'limited' | 'full' }>
  list(options: { limit?: number }): Promise<{ photos: RecentPhoto[] }>
  read(options: { id: string }): Promise<{ path: string; name: string; size: number; mime: string }>
  /** 把一个已经落在应用缓存里的文件插进系统相册，返回相册里那条记录的地址 */
  save(options: { path: string; name: string; mime: string }): Promise<{ uri: string }>
}

const RecentPhotos = registerPlugin<RecentPhotosPlugin>('RecentPhotos')

/** 面板里一格照片：url 可直接给 <img> 用 */
export type RecentPhotoItem = { id: string; name: string; url: string }

export const isRecentPhotosSupported = () => Capacitor.isNativePlatform()

export const checkPhotosAccess = async (): Promise<PhotosAccess> => {
  if (!Capacitor.isNativePlatform()) {
    return 'unsupported'
  }
  try {
    const { state } = await RecentPhotos.check()
    return state
  } catch {
    return 'unsupported'
  }
}

export const requestPhotosAccess = async (): Promise<PhotosAccess> => {
  if (!Capacitor.isNativePlatform()) {
    return 'unsupported'
  }
  try {
    const { state } = await RecentPhotos.request()
    return state
  } catch {
    return 'none'
  }
}

/** 最近的照片（新到旧），缩略图已缓存到应用目录 */
export const listRecentPhotos = async (limit = 18): Promise<RecentPhotoItem[]> => {
  try {
    const { photos } = await RecentPhotos.list({ limit })
    return photos.map((photo) => ({
      id: photo.id,
      name: photo.name,
      url: Capacitor.convertFileSrc(photo.thumbnail),
    }))
  } catch {
    return []
  }
}

/** 把点选的原图取成 File，与相册选择器拿到的附件走同一条上传路径 */
export const loadRecentPhoto = async (id: string): Promise<File | null> => {
  try {
    const { path, name, mime } = await RecentPhotos.read({ id })
    const response = await fetch(Capacitor.convertFileSrc(path))
    if (!response.ok) {
      return null
    }
    const blob = await response.blob()
    return new File([blob], name, { type: mime || blob.type || 'image/jpeg' })
  } catch {
    return null
  }
}

/**
 * 把一张图片存进系统相册（`Pictures/DSChat`）。
 *
 * 先分块写进应用缓存（原生 Filesystem 只收 base64，且大图不能整包编解码），
 * 再把缓存文件交给原生按 MediaStore 插入——**不能**用 `Directory.External` 直接写相册目录：
 * Android 10 起那条路写不进去，而 MediaStore 插入自己名下的目录不需要任何权限。
 *
 * 浏览器里没有相册，退回普通下载，至少让人能把图存下来。
 */
export const saveImage = async (blob: Blob, name: string): Promise<void> => {
  if (!Capacitor.isNativePlatform()) {
    await shareBlob(blob, name)
    return
  }
  const uri = await writeCacheFile(blob, name)
  await RecentPhotos.save({ path: uri, name, mime: blob.type || 'image/jpeg' })
}
