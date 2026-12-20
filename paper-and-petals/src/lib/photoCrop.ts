// Cropping a photo that's been placed on a page.
//
// The crop is baked into a new image file, so every way a photo is drawn (plain,
// shape masks, torn edges, export) shows the cropped picture with no changes of
// its own. The untouched original is kept beside it, with the crop rectangle as
// fractions of that original, so reopening the cropper starts from the whole
// photo and the user can widen a crop again or reset it.

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import { persistUploadFile } from './uploadFiles'

/** Crop rectangle as fractions (0..1) of the original image. */
export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 }

export function isFullCrop(r: CropRect | undefined): boolean {
  if (!r) return true
  return r.x <= 0.001 && r.y <= 0.001 && r.w >= 0.999 && r.h >= 0.999
}

function newId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function looksLikePng(uri: string): boolean {
  return /\.png($|\?)/i.test(uri) || uri.startsWith('data:image/png')
}

/**
 * Make sure the original is somewhere iOS won't reclaim. Photos added with the
 * editor's photo button were recorded straight from the picker cache; once we
 * crop one, the original becomes the thing re-cropping depends on, so it's
 * copied into the durable uploads folder. Already-durable files pass through.
 */
export async function keepOriginal(uri: string): Promise<string> {
  if (uri.includes('/uploads/') || !uri.startsWith('file:')) return uri
  return persistUploadFile(uri, `orig-${newId()}`)
}

/**
 * Crop `sourceUri` to `rect` and save the result as a durable file.
 * Returns the new uri and its pixel aspect (width / height).
 * PNGs stay PNG so cut-out stickers keep their transparency.
 */
export async function cropPhoto(
  sourceUri: string,
  rect: CropRect,
): Promise<{ uri: string; aspect: number }> {
  // Render once to learn the true pixel size (after EXIF orientation).
  const base = await ImageManipulator.manipulate(sourceUri).renderAsync()
  const W = base.width
  const H = base.height
  const originX = Math.max(0, Math.round(rect.x * W))
  const originY = Math.max(0, Math.round(rect.y * H))
  const width = Math.max(1, Math.min(W - originX, Math.round(rect.w * W)))
  const height = Math.max(1, Math.min(H - originY, Math.round(rect.h * H)))

  const cropped = await ImageManipulator.manipulate(sourceUri)
    .crop({ originX, originY, width, height })
    .renderAsync()
  const png = looksLikePng(sourceUri)
  const saved = await cropped.saveAsync(
    png ? { format: SaveFormat.PNG } : { format: SaveFormat.JPEG, compress: 0.92 },
  )
  const uri = await persistUploadFile(saved.uri, `crop-${newId()}`)
  return { uri, aspect: width / height }
}

/** Natural pixel size of an image, or null if it can't be read. */
export async function imageSize(uri: string): Promise<{ width: number; height: number } | null> {
  try {
    const ref = await ImageManipulator.manipulate(uri).renderAsync()
    return { width: ref.width, height: ref.height }
  } catch {
    return null
  }
}
