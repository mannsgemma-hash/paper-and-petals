// Full-screen cropper for a photo placed on a page.
//
// Shows the whole original photo with a crop frame over it. Drag inside the
// frame to move it, drag a corner or an edge to resize it, or pick a fixed
// shape (square, 4:3 ...) from the row underneath. The frame is kept in
// fractions of the displayed photo; the caller gets it back in fractions of the
// original file (un-mirrored if the piece is flipped on the page).

import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native'
import { Feather } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { theme } from '../theme/theme'
import { FULL_CROP, type CropRect } from '../lib/photoCrop'

type Handle = 'move' | 'tl' | 'tr' | 'bl' | 'br' | 'l' | 'r' | 't' | 'b'

interface Ratio {
  key: string
  label: string
  /** width / height; null = free; 'orig' = the photo's own shape. */
  value: number | null | 'orig'
}

const RATIOS: Ratio[] = [
  { key: 'free', label: 'Free', value: null },
  { key: 'orig', label: 'Original', value: 'orig' },
  { key: '1:1', label: 'Square', value: 1 },
  { key: '4:3', label: '4:3', value: 4 / 3 },
  { key: '3:4', label: '3:4', value: 3 / 4 },
  { key: '16:9', label: '16:9', value: 16 / 9 },
  { key: '9:16', label: '9:16', value: 9 / 16 },
]

/** Smallest frame side, in screen points. */
const MIN_SIDE = 40
/** How close (points) a touch must land to grab a corner or edge. */
const GRAB = 26
const PAD = 20

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function mirror(r: CropRect): CropRect {
  return { ...r, x: 1 - r.x - r.w }
}

export interface PhotoCropperProps {
  /** The original, uncropped photo. */
  uri: string
  /** The current crop, in fractions of the original. */
  initial?: CropRect
  /** The piece is mirrored on the page: show (and crop) it the way it looks. */
  flipped?: boolean
  onCancel: () => void
  /** Resolves once the crop is applied; the cropper shows a spinner meanwhile. */
  onDone: (rect: CropRect) => Promise<void>
}

export function PhotoCropper({ uri, initial, flipped, onCancel, onDone }: PhotoCropperProps) {
  const insets = useSafeAreaInsets()
  const [aspect, setAspect] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [stage, setStage] = useState({ w: 0, h: 0 })
  const [ratioKey, setRatioKey] = useState('free')
  const [busy, setBusy] = useState(false)
  const start = initial ? (flipped ? mirror(initial) : initial) : FULL_CROP
  const [rect, setRectState] = useState<CropRect>(start)

  useEffect(() => {
    let live = true
    Image.getSize(
      uri,
      (w, h) => live && setAspect(w / h),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [uri])

  // Displayed photo size: the whole photo fitted inside the stage.
  const disp = useMemo(() => {
    if (!aspect || !stage.w || !stage.h) return null
    const maxW = stage.w - PAD * 2
    const maxH = stage.h - PAD * 2
    let w = maxW
    let h = w / aspect
    if (h > maxH) {
      h = maxH
      w = h * aspect
    }
    return { w, h, left: (stage.w - w) / 2, top: (stage.h - h) / 2 }
  }, [aspect, stage])

  // The gesture handler is made once, so it reads live values from refs.
  const rectRef = useRef(rect)
  const dispRef = useRef(disp)
  const lockRef = useRef<number | null>(null)
  dispRef.current = disp
  const setRect = (r: CropRect) => {
    rectRef.current = r
    setRectState(r)
  }

  /** Locked ratio (w/h in points) expressed as frame-height-fraction per width-fraction. */
  function kFor(ratio: number) {
    const d = dispRef.current
    return d ? d.w / (d.h * ratio) : 1
  }

  function applyRatio(r: Ratio) {
    setRatioKey(r.key)
    const value = r.value === 'orig' ? aspect : r.value
    lockRef.current = value ?? null
    if (value == null) return
    if (r.value === 'orig') {
      setRect(FULL_CROP)
      return
    }
    // Largest frame of that shape, centred on the current frame.
    const k = kFor(value)
    const cur = rectRef.current
    const w = Math.min(1, 1 / k)
    const h = w * k
    const cx = cur.x + cur.w / 2
    const cy = cur.y + cur.h / 2
    setRect({ w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) })
  }

  const gesture = useRef<{ handle: Handle | null; from: CropRect }>({ handle: null, from: FULL_CROP })

  function hitTest(px: number, py: number): Handle | null {
    const d = dispRef.current
    if (!d) return null
    const r = rectRef.current
    const L = d.left + r.x * d.w
    const T = d.top + r.y * d.h
    const R = L + r.w * d.w
    const B = T + r.h * d.h
    const nearL = Math.abs(px - L) < GRAB
    const nearR = Math.abs(px - R) < GRAB
    const nearT = Math.abs(py - T) < GRAB
    const nearB = Math.abs(py - B) < GRAB
    const inX = px > L - GRAB && px < R + GRAB
    const inY = py > T - GRAB && py < B + GRAB
    if (nearT && nearL) return 'tl'
    if (nearT && nearR) return 'tr'
    if (nearB && nearL) return 'bl'
    if (nearB && nearR) return 'br'
    if (nearL && inY) return 'l'
    if (nearR && inY) return 'r'
    if (nearT && inX) return 't'
    if (nearB && inX) return 'b'
    if (px > L && px < R && py > T && py < B) return 'move'
    return null
  }

  function resize(from: CropRect, h: Handle, dx: number, dy: number): CropRect {
    const d = dispRef.current!
    const minW = MIN_SIDE / d.w
    const minH = MIN_SIDE / d.h
    const right = from.x + from.w
    const bottom = from.y + from.h

    if (h === 'move') {
      return { ...from, x: clamp(from.x + dx, 0, 1 - from.w), y: clamp(from.y + dy, 0, 1 - from.h) }
    }

    const lock = lockRef.current
    if (lock == null) {
      let { x, y, w, h: hh } = from
      if (h === 'l' || h === 'tl' || h === 'bl') {
        x = clamp(from.x + dx, 0, right - minW)
        w = right - x
      }
      if (h === 'r' || h === 'tr' || h === 'br') w = clamp(from.w + dx, minW, 1 - from.x)
      if (h === 't' || h === 'tl' || h === 'tr') {
        y = clamp(from.y + dy, 0, bottom - minH)
        hh = bottom - y
      }
      if (h === 'b' || h === 'bl' || h === 'br') hh = clamp(from.h + dy, minH, 1 - from.y)
      return { x, y, w, h: hh }
    }

    // Fixed shape: one dimension follows the drag, the other follows the ratio.
    const k = kFor(lock)
    const wMin = Math.max(minW, minH / k)
    if (h === 'l' || h === 'r') {
      const cy = from.y + from.h / 2
      const maxByH = (2 * Math.min(cy, 1 - cy)) / k
      const maxByW = h === 'l' ? right : 1 - from.x
      const w = clamp(from.w + (h === 'l' ? -dx : dx), wMin, Math.min(maxByW, maxByH))
      const hh = w * k
      return { w, h: hh, x: h === 'l' ? right - w : from.x, y: cy - hh / 2 }
    }
    if (h === 't' || h === 'b') {
      const cx = from.x + from.w / 2
      const maxByW = 2 * Math.min(cx, 1 - cx)
      const maxByH = (h === 't' ? bottom : 1 - from.y) / k
      const w = clamp((from.h + (h === 't' ? -dy : dy)) / k, wMin, Math.min(maxByW, maxByH))
      const hh = w * k
      return { w, h: hh, x: cx - w / 2, y: h === 't' ? bottom - hh : from.y }
    }
    // Corners: the opposite corner stays put.
    const left = h === 'tl' || h === 'bl'
    const top = h === 'tl' || h === 'tr'
    const maxW = left ? right : 1 - from.x
    const maxH = top ? bottom : 1 - from.y
    // Follow whichever way the finger moved further, in frame terms.
    const viaX = from.w + (left ? -dx : dx)
    const viaY = (from.h + (top ? -dy : dy)) / k
    const w = clamp(Math.abs(viaX - from.w) >= Math.abs(viaY - from.w) ? viaX : viaY, wMin, Math.min(maxW, maxH / k))
    const hh = w * k
    return { w, h: hh, x: left ? right - w : from.x, y: top ? bottom - hh : from.y }
  }

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (e) => {
        const { locationX, locationY } = e.nativeEvent
        return hitTest(locationX, locationY) != null
      },
      onMoveShouldSetPanResponder: () => false,
      onPanResponderGrant: (e) => {
        const { locationX, locationY } = e.nativeEvent
        gesture.current = { handle: hitTest(locationX, locationY), from: rectRef.current }
      },
      onPanResponderMove: (_e, g) => {
        const d = dispRef.current
        const { handle, from } = gesture.current
        if (!d || !handle) return
        setRect(resize(from, handle, g.dx / d.w, g.dy / d.h))
      },
      onPanResponderTerminationRequest: () => false,
    }),
  ).current

  async function done() {
    if (busy) return
    setBusy(true)
    try {
      const r = rectRef.current
      await onDone(flipped ? mirror(r) : r)
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setRatioKey('free')
    lockRef.current = null
    setRect(FULL_CROP)
  }

  const onStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setStage({ w: width, h: height })
  }

  const f = disp && {
    left: disp.left + rect.x * disp.w,
    top: disp.top + rect.y * disp.h,
    width: rect.w * disp.w,
    height: rect.h * disp.h,
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={[styles.header, { paddingLeft: insets.left + 12, paddingRight: insets.right + 12 }]}>
        <Pressable onPress={onCancel} hitSlop={10} style={styles.headerBtn} disabled={busy}>
          <Text style={styles.cancel}>Cancel</Text>
        </Pressable>
        <Text style={styles.title}>Crop photo</Text>
        <Pressable onPress={done} hitSlop={10} style={[styles.headerBtn, styles.doneBtn]} disabled={busy || !disp}>
          {busy ? <ActivityIndicator color={theme.palette.cream} /> : <Text style={styles.done}>Done</Text>}
        </Pressable>
      </View>

      <View style={styles.stage} onLayout={onStageLayout} {...responder.panHandlers}>
        {failed && (
          <Text style={styles.message}>This photo can't be opened for cropping. Try adding it again from your photos.</Text>
        )}
        {!failed && !disp && <ActivityIndicator color={theme.palette.cream} style={styles.spinner} />}
        {disp && f && (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <Image
              source={{ uri }}
              style={[
                { position: 'absolute', left: disp.left, top: disp.top, width: disp.w, height: disp.h },
                flipped && { transform: [{ scaleX: -1 }] },
              ]}
              resizeMode="stretch"
            />
            {/* Dim everything outside the frame */}
            <View style={[styles.dim, { left: disp.left, top: disp.top, width: disp.w, height: f.top - disp.top }]} />
            <View style={[styles.dim, { left: disp.left, top: f.top + f.height, width: disp.w, height: disp.top + disp.h - f.top - f.height }]} />
            <View style={[styles.dim, { left: disp.left, top: f.top, width: f.left - disp.left, height: f.height }]} />
            <View style={[styles.dim, { left: f.left + f.width, top: f.top, width: disp.left + disp.w - f.left - f.width, height: f.height }]} />
            {/* The frame, its thirds, and its handles */}
            <View style={[styles.frame, f]}>
              <View style={[styles.third, { left: '33.33%', top: 0, bottom: 0, width: StyleSheet.hairlineWidth }]} />
              <View style={[styles.third, { left: '66.66%', top: 0, bottom: 0, width: StyleSheet.hairlineWidth }]} />
              <View style={[styles.third, { top: '33.33%', left: 0, right: 0, height: StyleSheet.hairlineWidth }]} />
              <View style={[styles.third, { top: '66.66%', left: 0, right: 0, height: StyleSheet.hairlineWidth }]} />
              <View style={[styles.corner, styles.cTL]} />
              <View style={[styles.corner, styles.cTR]} />
              <View style={[styles.corner, styles.cBL]} />
              <View style={[styles.corner, styles.cBR]} />
              <View style={[styles.sideH, { top: -3, left: '50%', marginLeft: -12 }]} />
              <View style={[styles.sideH, { bottom: -3, left: '50%', marginLeft: -12 }]} />
              <View style={[styles.sideV, { left: -3, top: '50%', marginTop: -12 }]} />
              <View style={[styles.sideV, { right: -3, top: '50%', marginTop: -12 }]} />
            </View>
          </View>
        )}
      </View>

      <View style={[styles.footer, { paddingLeft: insets.left + 8, paddingRight: insets.right + 8 }]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {RATIOS.map((r) => {
            const active = r.key === ratioKey
            return (
              <Pressable key={r.key} onPress={() => applyRatio(r)} style={[styles.chip, active && styles.chipActive]}>
                <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>{r.label}</Text>
              </Pressable>
            )
          })}
        </ScrollView>
        <Pressable onPress={reset} style={styles.reset} hitSlop={8}>
          <Feather name="rotate-ccw" size={16} color={theme.palette.cream} />
          <Text style={styles.resetLabel}>Reset</Text>
        </Pressable>
      </View>
    </View>
  )
}

const CORNER = 22
const EDGE = 3

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#1F1D1B',
    zIndex: 400,
    elevation: 30,
  },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerBtn: { minWidth: 72, height: 36, justifyContent: 'center' },
  doneBtn: {
    alignItems: 'center',
    backgroundColor: theme.palette.forest,
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  cancel: { fontFamily: theme.font.ui, fontSize: 16, color: theme.palette.cream },
  done: { fontFamily: theme.font.ui, fontSize: 16, fontWeight: '700', color: theme.palette.cream },
  title: { fontFamily: theme.font.display, fontSize: 18, color: theme.palette.cream },
  stage: { flex: 1, overflow: 'hidden' },
  spinner: { marginTop: 80 },
  message: {
    fontFamily: theme.font.ui,
    fontSize: 15,
    color: theme.palette.cream,
    textAlign: 'center',
    marginTop: 80,
    paddingHorizontal: 40,
  },
  dim: { position: 'absolute', backgroundColor: 'rgba(20,19,18,0.62)' },
  frame: { position: 'absolute', borderWidth: 1, borderColor: 'rgba(255,253,246,0.9)' },
  third: { position: 'absolute', backgroundColor: 'rgba(255,253,246,0.45)' },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: theme.palette.cream },
  cTL: { left: -EDGE, top: -EDGE, borderLeftWidth: EDGE, borderTopWidth: EDGE },
  cTR: { right: -EDGE, top: -EDGE, borderRightWidth: EDGE, borderTopWidth: EDGE },
  cBL: { left: -EDGE, bottom: -EDGE, borderLeftWidth: EDGE, borderBottomWidth: EDGE },
  cBR: { right: -EDGE, bottom: -EDGE, borderRightWidth: EDGE, borderBottomWidth: EDGE },
  sideH: { position: 'absolute', width: 24, height: EDGE, backgroundColor: theme.palette.cream },
  sideV: { position: 'absolute', width: EDGE, height: 24, backgroundColor: theme.palette.cream },
  footer: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chips: { gap: 8, alignItems: 'center', paddingHorizontal: 4 },
  chip: {
    paddingHorizontal: 14,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,253,246,0.35)',
  },
  chipActive: { backgroundColor: theme.palette.cream, borderColor: theme.palette.cream },
  chipLabel: { fontFamily: theme.font.ui, fontSize: 14, color: theme.palette.cream },
  chipLabelActive: { color: theme.color.fg1, fontWeight: '700' },
  reset: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 34 },
  resetLabel: { fontFamily: theme.font.ui, fontSize: 14, color: theme.palette.cream },
})
