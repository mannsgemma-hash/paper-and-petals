import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  PanResponder,
  PixelRatio,
  Platform,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  GestureDetector,
  Gesture,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import { Image as ExpoImage } from 'expo-image';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withDelay,
  withRepeat,
  withSequence,
  runOnJS,
  Easing,
  interpolate,
  type SharedValue,
} from 'react-native-reanimated';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { getStroke } from 'perfect-freehand';
import { ColorPickerModal } from '../../src/components/ColorPicker';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { captureRef } from 'react-native-view-shot';
import Svg, {
  Circle,
  Path as SvgPath,
  Defs,
  ClipPath,
  Image as SvgImage,
} from 'react-native-svg';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Screen } from '../../src/components/Screen';
import { Button } from '../../src/components/Button';
import { theme } from '../../src/theme/theme';
import { JOURNAL_FONTS, familyForFontKey } from '../../src/theme/fonts';
import { useAppStore } from '../../src/store/app';
import { CollectionDetail } from '../../src/components/CollectionDetail';
import { purchaseCollection } from '../../src/lib/revenuecat';
import { DRAWER_CATEGORIES, SHOP_TONES, ShopItem, isItemUnlocked, type Collection } from '../../src/data/shop';
import type { Upload } from '../../src/lib/uploads';
import { persistUploadFile, deleteUploadFile } from '../../src/lib/uploadFiles';
import { JOURNAL_TEMPLATES, type JournalTemplate } from '../../src/data/templates';
import { canvasSource, drawerThumbSource, thumbSource } from '../../src/lib/images';
import { matchesWords, searchWords } from '../../src/lib/search';
import { resolveUploadSource, resolveUploadUri } from '../../src/lib/uploadFiles';
import { cropPhoto, isFullCrop, keepOriginal, type CropRect } from '../../src/lib/photoCrop';
import { PhotoCropper } from '../../src/components/PhotoCropper';
import { fetchCatalogue } from '../../src/services/content';
import { PAGE_SIZES, pageGeom, type PageGeom } from '../../src/data/pageSizes';
import { loadLocalSpreads, saveLocalSpreads } from '../../src/lib/spreads';
import { hasSeenEditorTips, loadPrefs, markEditorTipsSeen } from '../../src/lib/storage';
import { onJournalClosed } from '../../src/lib/engagement';
import { Tour, type TourStep } from '../../src/components/Tour';
import { screen, track } from '../../src/lib/analytics';
import { logFirstPage } from '../../src/lib/metaAds';
import { useAudioPlayer, setAudioModeAsync } from 'expo-audio';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SOUNDSCAPES, type SoundscapeId } from '../../src/lib/soundscapes';

// ─── Constants ───────────────────────────────────────────────────────────────

const MAX_PAGES = 30;
/** The open journal's page size, for everything drawn on the page. */
const PageGeomContext = createContext<PageGeom>(PAGE_SIZES.journal);
const MIN_VIS = 30;
/** Phone layout: room kept clear on each side for the floating buttons. */
const PHONE_RAIL = 72;
/** Phone layout: breathing room above and below the spread. */
const PHONE_GAP = 6;
/** Padding round the spread in the canvas (canvasScrollHContent) on iPad. */
const CANVAS_PAD = 24;
const DEFAULT_ITEM_SIZE = 120;
const MIN_ITEM_SIZE = 60;
// No practical upper bound: items may be sized larger than a page, in which
// case the parts that fall outside the spread are clipped (spreadInner has
// overflow: 'hidden'). The ceiling is just a sanity guard against runaway
// gestures, well past the widest spread.
const MAX_ITEM_SIZE = PAGE_SIZES.journal.spreadW * 2;
// Rotate handle sits below the selection frame: a stem, then the 26px knob.
// The stem is long enough that a finger on the knob isn't also on the piece.
const ROTATE_STEM = 26;
const ROTATE_KNOB = 26;
const ROTATE_HANDLE_DIST = ROTATE_STEM + ROTATE_KNOB / 2;
const FLIP_DURATION = 310; // per half-turn — 620ms total
const FLIP_EASING = Easing.bezier(0.32, 0.72, 0.32, 1);

// Text tool. A text box keeps its own font size (spread units): resizing the box
// scales the lettering with it, like a picture, and the box's height simply
// follows the text. Nothing is derived from the box, so nothing can loop.
// TEXT_FILL only converts boxes saved before fontSize existed.
const TEXT_FILL = 0.55;
const TEXT_MIN_FONT = 8;
const TEXT_MAX_FONT = 240;
/** Breathing room above + below the lettering, as a fraction of the font size. */
const TEXT_AIR = 0.3;
const NEW_TEXT_FONT = 36;
const NEW_TEXT_W = 240;
const NEW_TEXT_H = 72;
/**
 * Auto-width text (every box made from Dec 2026 on): the box is as wide as its
 * longest line, and only a typed return starts a new line. There is no cap at
 * the page edge: people put their own breaks where they want them.
 * Boxes saved before then have no `autoWidth` and keep the width they were
 * given, so pages already made look exactly as they did.
 */
/** Side room so script swashes and italics never touch the box edge (x font size). */
const TEXT_SIDE_AIR = 0.3;
/** An empty or one-letter box still needs something to grab (x font size). */
const TEXT_MIN_W = 1.2;
/** Unconstrained width the hidden measuring copy lays out in. */
const TEXT_MEASURE_W = PAGE_SIZES.journal.spreadW * 4;
/**
 * Paragraph text (`autoWidth: false`): the box keeps its width and the words
 * wrap inside it, growing downwards. For journal entries rather than titles.
 */
const PARA_FONT = 18;
/** Room left beside a new paragraph, both sides together. */
const PARA_SIDES = 56;
/** Gap kept from the top and bottom of the page while a paragraph is written. */
const PARA_MARGIN = 14;
/** Narrowest a paragraph can be dragged (x font size). */
const PARA_MIN_W = 4;
/** Below this height side handles would sit on top of the corner ones. */
const TEXT_SIDE_HANDLE_MIN_H = 56;

/** A text item's font size: stored, or derived the old way for older boxes. */
function textFontSize(item: { fontSize?: number; h: number; textScale?: number }): number {
  return item.fontSize ?? Math.max(TEXT_MIN_FONT, item.h * TEXT_FILL * (item.textScale ?? 1));
}

// Doodle pen
const DOODLE_STROKE = 3;
const DOODLE_MIN_BOX = 24;

type TourRefs = {
  fab: React.RefObject<View | null>;
  firstTool: React.RefObject<View | null>;
  lastTool: React.RefObject<View | null>;
  strip: React.RefObject<View | null>;
  name: React.RefObject<View | null>;
  topRight: React.RefObject<View | null>;
};

/**
 * First-run editor tour. Each ring is measured around the real controls
 * (see Tour), so it stays on them on any iPad, in either orientation.
 */
const editorTour = (r: TourRefs, phone = false): TourStep[] => {
  const steps: TourStep[] = [
  {
    icon: 'plus',
    title: 'Your collection',
    body: 'Open the drawer of papers, stickers and treasures — tap as many pieces as you like to place them on the page, then tap ✕ to close it.',
    targets: [r.fab],
    card: { top: 156, right: 20 },
  },
  {
    icon: 'edit-3',
    title: 'Craft tools',
    body: 'Add text, your own photos, freehand doodles and shapes.',
    targets: [r.firstTool, r.lastTool],
    card: { top: 200, right: 88 },
  },
  {
    icon: 'book-open',
    title: 'Pages',
    body: phone
      ? 'Your journal has many spreads — tap the page number to jump to any page or add a new one, and use the arrows to turn.'
      : 'Your journal has many spreads — tap a page here to flip to it, and add more with the +.',
    targets: [r.strip],
    card: { top: 140, left: 84 },
  },
  {
    icon: 'edit-2',
    title: 'Name your journal',
    body: 'Tap the name to rename this journal at any time.',
    targets: [r.name],
    card: { top: 70, left: 80 },
  },
  {
    icon: 'rotate-ccw',
    title: phone ? 'The ••• menu' : 'Sounds, undo & share',
    body: (phone ? 'The ♪ button plays a cosy soundscape while you work. Everything else lives under •••: rename the journal, undo and redo any change,' : 'Play a cosy soundscape while you work, undo and redo any change,')
      + ' copy and paste pieces, zoom, see your layers, and share or save a picture of your finished spread.',
    targets: [r.topRight],
    card: { top: 70, right: 20 },
  },
  {
    icon: 'move',
    title: 'Arrange anything',
    body: 'Tap a placed piece to select it — drag to move, pull the corners to resize, spin the handle to rotate, and use the little toolbar to layer or delete.',
    card: { top: '30%', left: '50%', width: 340, marginLeft: -170 },
  },
  {
    icon: 'download',
    title: 'Keep the art you love',
    body: 'A Studio subscription unlocks every collection in the app. Buy a collection outright and it’s yours forever — including downloading the high-res art for printing, from My Library.',
    card: { top: '30%', left: '50%', width: 340, marginLeft: -170 },
  },
];
  // On a phone the name lives in the ••• menu, so its own step is dropped.
  return phone ? steps.filter((st) => st.targets?.[0] !== r.name) : steps;
};

/** Soft paper lift behind items when their shadow toggle is on. */
const ITEM_SHADOW = {
  shadowColor: '#4B4038',
  shadowOpacity: 0.32,
  shadowRadius: 7,
  shadowOffset: { width: 0, height: 5 },
  elevation: 6,
} as const;

/**
 * Shadow for cut-out artwork (transparent PNGs). Applied directly to the
 * <Image> so iOS casts the shadow from the image's alpha — it hugs the petal
 * shape instead of the square container. No `elevation`: Android only does
 * rectangular box shadows, which would look wrong behind a cut-out.
 */
const ITEM_IMG_SHADOW = {
  shadowColor: '#4B4038',
  shadowOpacity: 0.34,
  shadowRadius: 6,
  shadowOffset: { width: 0, height: 4 },
} as const;

/** Warm ink colours offered by the text editor, drawn from the brand palette. */
const TEXT_COLORS = [
  theme.palette.charcoal,
  theme.palette.espresso,
  theme.palette.forest,
  theme.palette.terracotta,
  theme.palette.mauve,
  theme.palette.dustyBlue,
  theme.palette.antiqueGold,
  theme.palette.danger,
  theme.palette.mutedOlive,
  theme.palette.cream,
];

// ─── Brushes ──────────────────────────────────────────────────────────────────

/** Brush styles offered by the doodle pen. */
const BRUSHES: { key: string; label: string }[] = [
  { key: 'fine', label: 'Fine liner' },
  { key: 'pencil', label: 'Pencil' },
  { key: 'calligraphy', label: 'Calligraphy' },
  { key: 'marker', label: 'Marker' },
  { key: 'watercolour', label: 'Watercolour' },
  { key: 'acrylic', label: 'Acrylic' },
  { key: 'spray', label: 'Spray' },
];

/** Pen size range (px). The pen is fineliner-only; size is freely chosen. */
/**
 * Stacking position of the selection frame and handles: above every item, so
 * the controls are reachable whatever layer the selected item is on. Items use
 * their own `z`, which the editor keeps far below this.
 */
const SELECTION_Z = 100000;

/** How far outside the selected piece (screen px) a drag still picks it up. */
const GRAB_MARGIN = 16;

/** Height of one layers-panel row. */
const LAYER_ROW_H = 52;

/** Starter templates need more work — off until a later release. */
const TEMPLATES_ENABLED = false;

const PEN_MIN = 1;
const PEN_MAX = 40;

// ─── Shapes ─────────────────────────────────────────────────────────────────
// Paths are authored in a 0..100 unit box and rendered with
// preserveAspectRatio="none", so a shape stretches to fill its item box (e.g. a
// circle becomes an oval when resized non-uniformly). `color` is the fill.
function polyPath(pts: [number, number][]): string {
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ') + ' Z';
}
function regularPolygon(n: number, startDeg: number): string {
  const cx = 50;
  const cy = 50;
  const r = 50;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = ((startDeg + (i * 360) / n) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return polyPath(pts);
}
function starPolygon(points: number, innerRatio: number): string {
  const cx = 50;
  const cy = 50;
  const R = 50;
  const r = R * innerRatio;
  const pts: [number, number][] = [];
  for (let i = 0; i < points * 2; i++) {
    const rr = i % 2 === 0 ? R : r;
    const a = ((-90 + (i * 180) / points) * Math.PI) / 180;
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  return polyPath(pts);
}

const SHAPES: { key: string; label: string; path: string }[] = [
  { key: 'rect', label: 'Square', path: 'M0 0H100V100H0Z' },
  { key: 'rounded', label: 'Rounded', path: 'M18 0H82Q100 0 100 18V82Q100 100 82 100H18Q0 100 0 82V18Q0 0 18 0Z' },
  { key: 'circle', label: 'Circle', path: 'M0 50A50 50 0 1 0 100 50A50 50 0 1 0 0 50Z' },
  { key: 'triangle', label: 'Triangle', path: 'M50 1L99 99H1Z' },
  { key: 'diamond', label: 'Diamond', path: 'M50 0L100 50L50 100L0 50Z' },
  { key: 'heart', label: 'Heart', path: 'M50 90C6 62 4 30 26 18C40 10 50 20 50 30C50 20 60 10 74 18C96 30 94 62 50 90Z' },
  { key: 'star', label: 'Star', path: starPolygon(5, 0.42) },
  { key: 'pentagon', label: 'Pentagon', path: regularPolygon(5, -90) },
  { key: 'hexagon', label: 'Hexagon', path: regularPolygon(6, -90) },
];

/**
 * Rectangles at photo proportions, for a mat or frame behind a photo. They are
 * ordinary 'rect' shapes, just added at that width:height — so they save and
 * render exactly like any other shape, and the side handles can still stretch
 * them afterwards. 4:3 is the iPhone camera's default; 16:9 its wide option.
 */
const PHOTO_RECTS: { key: string; label: string; aspect: number }[] = [
  { key: 'photo-4x3', label: 'Photo 4:3', aspect: 4 / 3 },
  { key: 'photo-3x4', label: 'Photo 3:4', aspect: 3 / 4 },
  { key: 'photo-16x9', label: 'Wide 16:9', aspect: 16 / 9 },
  { key: 'photo-9x16', label: 'Tall 9:16', aspect: 9 / 16 },
];
/** Long side of a newly added photo rectangle, in spread units. */
const PHOTO_RECT_LONG = 200;

const shapePathFor = (key?: string): string =>
  SHAPES.find((s) => s.key === key)?.path ?? SHAPES[0].path;

/** Deterministic pseudo-random in [0,1) so spray dots don't dance on re-render. */
function jitter(i: number, salt: number): number {
  const s = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Convert a perfect-freehand outline into a filled SVG path (quadratic joins). */
function strokeToPath(pts: number[][]): string {
  if (!pts.length) return '';
  const d = pts.reduce(
    (acc: (string | number)[], [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ['M', pts[0][0], pts[0][1], 'Q'],
  );
  d.push('Z');
  return d.join(' ');
}

/**
 * Per-brush perfect-freehand tuning. `mult` scales the base width; `thinning`
 * is how much the line narrows with speed (0 = uniform); `taper` fades the ends.
 */
const BRUSH_OPTS: Record<
  string,
  { mult: number; thinning: number; smoothing: number; streamline: number; opacity: number; taper: boolean; sim: boolean; square?: boolean }
> = {
  fine: { mult: 1.0, thinning: 0.55, smoothing: 0.5, streamline: 0.5, opacity: 1, taper: true, sim: true },
  marker: { mult: 2.2, thinning: 0.08, smoothing: 0.55, streamline: 0.62, opacity: 0.82, taper: false, sim: false },
  acrylic: { mult: 2.7, thinning: 0, smoothing: 0.5, streamline: 0.4, opacity: 1, taper: false, sim: false, square: true },
  pencil: { mult: 1.15, thinning: 0.7, smoothing: 0.42, streamline: 0.4, opacity: 0.66, taper: true, sim: true },
  calligraphy: { mult: 1.9, thinning: 0.85, smoothing: 0.5, streamline: 0.55, opacity: 1, taper: true, sim: true },
};

/**
 * Renders one pen stroke in the given brush style. Shared by the live drawing
 * canvas and placed doodle items so a stroke looks identical in both. Ink
 * brushes use perfect-freehand for smooth, speed-tapered outlines; spray keeps
 * its scatter of flecks.
 */
/** Points shifted perpendicular to the stroke by `d` px — used for bristle streaks. */
function offsetPoints(points: { x: number; y: number }[], d: number): number[][] {
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1;
    return [p.x + (-ty / tl) * d, p.y + (tx / tl) * d];
  });
}

/** A grainy band of specks along the stroke — charcoal / pencil / watercolour texture. */
function grainStamps(
  points: { x: number; y: number }[],
  width: number,
  color: string,
  cfg: { step: number; density: number; band: number; rMin: number; rMax: number; opMin: number; opMax: number },
  salt: number,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let count = 0;
  const MAX = 1400; // cap so long strokes stay responsive
  for (let i = 0; i < points.length && count < MAX; i += cfg.step) {
    const p = points[i];
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl;
    const ny = tx / tl;
    for (let j = 0; j < cfg.density; j++) {
      const off = (jitter(i, j * 7 + salt) - 0.5) * cfg.band * width;
      const along = (jitter(i, j * 11 + salt + 1) - 0.5) * width * 0.7;
      const cx = p.x + nx * off + (tx / tl) * along;
      const cy = p.y + ny * off + (ty / tl) * along;
      const r = (cfg.rMin + jitter(i, j * 13 + salt + 2) * (cfg.rMax - cfg.rMin)) * width;
      const op = cfg.opMin + jitter(i, j * 17 + salt + 3) * (cfg.opMax - cfg.opMin);
      out.push(
        <Circle key={`g${salt}-${i}-${j}`} cx={cx} cy={cy} r={Math.max(0.3, r)} fill={color} fillOpacity={op} />,
      );
      count++;
    }
  }
  return out;
}

function BrushStroke({
  points,
  color,
  width,
  brush,
}: {
  points: { x: number; y: number }[];
  color: string;
  width: number;
  brush: string;
}) {
  if (points.length < 2) return null;
  const input = points.map((p) => [p.x, p.y] as number[]);
  const smooth = (opts: any) => strokeToPath(getStroke(input, opts));

  if (brush === 'spray') {
    // A scatter of flecks around the stroke path, deterministic per point.
    const step = Math.max(1, Math.floor(points.length / 160));
    const perPoint = Math.min(10, 3 + Math.round(width));
    const radius = width * 2.2;
    const dots: React.ReactNode[] = [];
    for (let i = 0; i < points.length; i += step) {
      for (let j = 0; j < perPoint; j++) {
        const dx = (jitter(i, j * 2 + 1) - 0.5) * 2 * radius;
        const dy = (jitter(i, j * 2 + 2) - 0.5) * 2 * radius;
        dots.push(
          <Circle
            key={`${i}-${j}`}
            cx={points[i].x + dx}
            cy={points[i].y + dy}
            r={0.4 + jitter(i, j * 3 + 5) * width * 0.35}
            fill={color}
            fillOpacity={0.45}
          />,
        );
      }
    }
    return <>{dots}</>;
  }

  if (brush === 'pencil') {
    // Soft graphite: a faint smooth core beneath a heavy grain band.
    return (
      <>
        <SvgPath
          d={smooth({ size: width * 1.05, thinning: 0.6, smoothing: 0.5, streamline: 0.5, simulatePressure: true, last: true })}
          fill={color}
          fillOpacity={0.22}
        />
        {grainStamps(points, width, color, { step: 1, density: 5, band: 1.0, rMin: 0.05, rMax: 0.2, opMin: 0.14, opMax: 0.5 }, 3)}
      </>
    );
  }

  if (brush === 'watercolour') {
    // Layered translucent washes plus granulation specks pooling at the edges.
    return (
      <>
        {[
          { m: 2.8, o: 0.09 },
          { m: 1.9, o: 0.14 },
          { m: 1.1, o: 0.22 },
        ].map((L, i) => (
          <SvgPath
            key={i}
            d={smooth({ size: Math.max(1, width * L.m), thinning: 0.3, smoothing: 0.7, streamline: 0.7, simulatePressure: true, last: true })}
            fill={color}
            fillOpacity={L.o}
          />
        ))}
        {grainStamps(points, width, color, { step: 2, density: 2, band: 2.6, rMin: 0.18, rMax: 0.55, opMin: 0.04, opMax: 0.12 }, 9)}
      </>
    );
  }

  if (brush === 'acrylic') {
    // Thick paint with bristle streaks: a solid core plus thin parallel streaks.
    const streaks = [
      { d: 0, s: 2.7, o: 1 },
      { d: -width * 0.6, s: 0.5, o: 0.5 },
      { d: width * 0.5, s: 0.45, o: 0.5 },
      { d: width * 1.0, s: 0.3, o: 0.32 },
      { d: -width * 1.05, s: 0.28, o: 0.32 },
    ];
    return (
      <>
        {streaks.map((st, i) => (
          <SvgPath
            key={i}
            d={strokeToPath(
              getStroke(st.d ? offsetPoints(points, st.d) : input, {
                size: Math.max(1, width * st.s),
                thinning: 0.1,
                smoothing: 0.5,
                streamline: 0.4,
                simulatePressure: false,
                last: true,
                start: { cap: false },
                end: { cap: false },
              }),
            )}
            fill={color}
            fillOpacity={st.o}
          />
        ))}
      </>
    );
  }

  // fine / marker / calligraphy — smooth, speed-tapered outlines.
  const o = BRUSH_OPTS[brush] ?? BRUSH_OPTS.fine;
  return (
    <SvgPath
      d={smooth({
        size: Math.max(1, width * o.mult),
        thinning: o.thinning,
        smoothing: o.smoothing,
        streamline: o.streamline,
        simulatePressure: o.sim,
        last: true,
        start: { taper: o.taper ? width * 6 : 0, cap: !o.square },
        end: { taper: o.taper ? width * 6 : 0, cap: !o.square },
      })}
      fill={color}
      fillOpacity={o.opacity}
    />
  );
}

// ─── Torn paper edges ─────────────────────────────────────────────────────────

/** Ripped-edge styles offered when an image item is selected. */
const TORN_STYLES: { key: string; label: string }[] = [
  { key: 'none', label: 'None' },
  { key: 'all', label: 'Torn all round' },
  { key: 'top', label: 'Torn top' },
  { key: 'bottom', label: 'Torn bottom' },
  { key: 'strip', label: 'Torn strip' },
  { key: 'deckle', label: 'Deckle edge' },
];

function hashSeed(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h || 1;
}

function tornSides(style: string) {
  switch (style) {
    case 'all':
    case 'deckle':
      return { t: true, r: true, b: true, l: true };
    case 'top':
      return { t: true, r: false, b: false, l: false };
    case 'bottom':
      return { t: false, r: false, b: true, l: false };
    case 'strip':
      return { t: true, r: false, b: true, l: false };
    default:
      return { t: false, r: false, b: false, l: false };
  }
}

/**
 * Builds a torn-rectangle path in the item's own px space (0..w, 0..h). The
 * `fill` is a closed polygon for the clip mask; `stroke` traces only the torn
 * edges so a white line can suggest the paper core along the rip.
 */
function tornPaperPath(w: number, h: number, style: string, seed: number) {
  const sides = tornSides(style);
  const deckle = style === 'deckle';
  const amp = Math.max(deckle ? 2 : 4, Math.min(deckle ? 6 : 18, Math.min(w, h) * (deckle ? 0.03 : 0.07)));
  const density = deckle ? 12 : 22; // target px between teeth

  const A = { x: 0, y: 0 };
  const B = { x: w, y: 0 };
  const C = { x: w, y: h };
  const D = { x: 0, y: h };

  const teeth = (
    P: { x: number; y: number },
    Q: { x: number; y: number },
    inward: { x: number; y: number },
    salt: number,
  ) => {
    const len = Math.hypot(Q.x - P.x, Q.y - P.y) || 1;
    const n = Math.max(5, Math.round(len / density));
    const tang = { x: (Q.x - P.x) / len, y: (Q.y - P.y) / len };
    const pts: { x: number; y: number }[] = [];
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const bx = P.x + (Q.x - P.x) * t;
      const by = P.y + (Q.y - P.y) * t;
      const off = amp * (deckle ? Math.sin(t * Math.PI * 3 + salt) * 0.5 + 0.5 : jitter(i, salt));
      const wob = (jitter(i, salt + 99) - 0.5) * amp * 0.4;
      pts.push({ x: bx + inward.x * off + tang.x * wob, y: by + inward.y * off + tang.y * wob });
    }
    return pts;
  };

  const top = sides.t ? teeth(A, B, { x: 0, y: 1 }, seed + 1) : [];
  const right = sides.r ? teeth(B, C, { x: -1, y: 0 }, seed + 2) : [];
  const bottom = sides.b ? teeth(C, D, { x: 0, y: -1 }, seed + 3) : [];
  const left = sides.l ? teeth(D, A, { x: 1, y: 0 }, seed + 4) : [];

  const p = (pt: { x: number; y: number }) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
  const seq = [A, ...top, B, ...right, C, ...bottom, D, ...left];
  const fill = 'M' + seq.map(p).join(' L ') + ' Z';

  const parts: string[] = [];
  if (sides.t) parts.push('M' + [A, ...top, B].map(p).join(' L '));
  if (sides.r) parts.push('M' + [B, ...right, C].map(p).join(' L '));
  if (sides.b) parts.push('M' + [C, ...bottom, D].map(p).join(' L '));
  if (sides.l) parts.push('M' + [D, ...left, A].map(p).join(' L '));

  return { fill, stroke: parts.join(' ') };
}

/** An image clipped to a torn-paper shape, with a white core along the rip. */
function TornImage({
  source,
  w,
  h,
  style,
  id,
}: {
  source: number | { uri: string };
  w: number;
  h: number;
  style: string;
  id: string;
}) {
  const { fill, stroke } = tornPaperPath(w, h, style, hashSeed(id + style));
  const clipId = `torn-${id}`;
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <Defs>
        <ClipPath id={clipId}>
          <SvgPath d={fill} />
        </ClipPath>
      </Defs>
      <SvgImage
        href={source as any}
        x={0}
        y={0}
        width={w}
        height={h}
        preserveAspectRatio="xMidYMid slice"
        clipPath={`url(#${clipId})`}
      />
      {stroke ? (
        <SvgPath
          d={stroke}
          stroke={theme.palette.cream}
          strokeWidth={Math.max(1.5, Math.min(w, h) * 0.018)}
          fill="none"
          strokeLinejoin="round"
          strokeLinecap="round"
          opacity={0.92}
        />
      ) : null}
    </Svg>
  );
}

/**
 * An image clipped to a geometric shape (circle/oval, heart, diamond, star …).
 * The unit (0..100) shape path is scaled to the item box, and `focus` (a
 * preserveAspectRatio align like "xMidYMid") chooses which part of the artwork
 * shows through, so the user can pick what's framed.
 */
function ShapeMaskImage({
  source,
  w,
  h,
  shape,
  focus,
  id,
}: {
  source: number | { uri: string };
  w: number;
  h: number;
  shape: string;
  focus?: string;
  id: string;
}) {
  const clipId = `clip-${id}-${shape}`;
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <Defs>
        <ClipPath id={clipId}>
          <SvgPath d={shapePathFor(shape)} transform={`scale(${w / 100}, ${h / 100})`} />
        </ClipPath>
      </Defs>
      <SvgImage
        href={source as any}
        x={0}
        y={0}
        width={w}
        height={h}
        preserveAspectRatio={`${focus || 'xMidYMid'} slice`}
        clipPath={`url(#${clipId})`}
      />
    </Svg>
  );
}

/** Focal positions for cut-to-shape framing (preserveAspectRatio align values). */
const CLIP_FOCI = [
  ['xMinYMin', 'xMidYMin', 'xMaxYMin'],
  ['xMinYMid', 'xMidYMid', 'xMaxYMid'],
  ['xMinYMax', 'xMidYMax', 'xMaxYMax'],
];

/** Shapes offered as image masks (all shapes except the plain square). */
const CLIP_SHAPES = SHAPES.filter((s) => s.key !== 'rect');

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Cross-platform confirm: window.confirm on web (Alert buttons are no-ops there). */
function confirmAsync(title: string, message: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

function noop() {}

// ─── Types ────────────────────────────────────────────────────────────────────

interface PlacedItem {
  id: string;
  itemId: string;
  /** 'item' (shop art / glyph), 'text', 'photo', 'doodle' (pen stroke), 'shape'. */
  kind?: 'item' | 'text' | 'photo' | 'doodle' | 'shape';
  glyph: string;
  tone: string;
  flowerAsset?: number | { uri: string };
  /** Shape key (kind === 'shape'): see SHAPES. `color` is the fill. */
  shape?: string;
  // Text-tool fields (kind === 'text')
  text?: string;
  fontKey?: string;
  color?: string;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Text: lettering size in spread units. */
  fontSize?: number;
  /** Legacy text sizing (font = h · TEXT_FILL · textScale); read only for boxes without fontSize. */
  textScale?: number;
  /**
   * Text: true = the box's width follows the text (longest typed line);
   * false = a paragraph, wrapping at the box's width. Unset on older boxes,
   * which also wrap at their width.
   */
  autoWidth?: boolean;
  // Doodle fields (kind === 'doodle'): stroke points in [0..srcW]×[0..srcH]
  points?: { x: number; y: number }[];
  srcW?: number;
  srcH?: number;
  /** Brush style key (see BRUSHES); legacy doodles default to 'fine'. */
  brush?: string;
  /** Base stroke width in spread px; legacy doodles default to DOODLE_STROKE. */
  stroke?: number;
  /** Paper-lift drop shadow toggle. */
  shadow?: boolean;
  /** Horizontal mirror toggle. */
  flipX?: boolean;
  /** Torn-paper edge style (see TORN_STYLES); undefined = clean rectangle. */
  tornEdge?: string;
  /** Geometric mask shape (see SHAPES) applied to an image; excludes tornEdge. */
  clipShape?: string;
  /** Which part of the artwork shows through the mask — a preserveAspectRatio align. */
  clipFocus?: string;
  /** Photo crop: the untouched original file. `flowerAsset` holds the cropped copy. */
  cropSource?: string;
  /** Photo crop: the frame, as fractions of `cropSource`. */
  cropRect?: CropRect;
  x: number;
  y: number;
  w: number;
  h: number;
  rotate: number;
  z: number;
}

interface PageState {
  items: PlacedItem[];
}

// ─── Flower assets ────────────────────────────────────────────────────────────

const FLOWER_ASSETS = [
  require('../../assets/flowers/01-cornflower-violet.png'),
  require('../../assets/flowers/02-poppy-red.png'),
  require('../../assets/flowers/03-cosmos-lavender.png'),
  require('../../assets/flowers/04-wildrose-pink.png'),
  require('../../assets/flowers/05-cherryblossom-cluster.png'),
  require('../../assets/flowers/06-zinnia-crimson.png'),
];

// ─── Drawer items catalogue ───────────────────────────────────────────────────

const DRAWER_ITEMS: Record<string, { id: string; glyph: string; tone: keyof typeof SHOP_TONES; flowerAsset?: number }[]> = {
  papers: [
    { id: 'pap-1', glyph: 'file-text', tone: 'cream' }, { id: 'pap-2', glyph: 'file-text', tone: 'sage' },
    { id: 'pap-3', glyph: 'file', tone: 'amber' }, { id: 'pap-4', glyph: 'file', tone: 'rose' },
    { id: 'pap-5', glyph: 'file-text', tone: 'mauve' }, { id: 'pap-6', glyph: 'file', tone: 'blue' },
  ],
  stickers: [
    { id: 'stk-1', glyph: 'disc', tone: 'oxblood' }, { id: 'stk-2', glyph: 'star', tone: 'amber' },
    { id: 'stk-3', glyph: 'heart', tone: 'rose' }, { id: 'stk-4', glyph: 'check', tone: 'sage' },
    { id: 'stk-5', glyph: 'arrow-right', tone: 'forest' }, { id: 'stk-6', glyph: 'star', tone: 'gold' },
  ],
  tape: [
    { id: 'tap-1', glyph: 'minus', tone: 'sage' }, { id: 'tap-2', glyph: 'minus', tone: 'rose' },
    { id: 'tap-3', glyph: 'minus', tone: 'amber' }, { id: 'tap-4', glyph: 'paperclip', tone: 'gold' },
    { id: 'tap-5', glyph: 'link', tone: 'mauve' },
  ],
  ephemera: [
    { id: 'eph-1', glyph: 'mail', tone: 'oxblood' }, { id: 'eph-2', glyph: 'credit-card', tone: 'mauve' },
    { id: 'eph-3', glyph: 'mail', tone: 'cream' }, { id: 'eph-4', glyph: 'credit-card', tone: 'amber' },
  ],
  frames: [
    { id: 'frm-1', glyph: 'circle', tone: 'gold' }, { id: 'frm-2', glyph: 'square', tone: 'gold' },
    { id: 'frm-3', glyph: 'tag', tone: 'cream' },
  ],
  type: [
    { id: 'typ-1', glyph: 'edit-3', tone: 'forest' }, { id: 'typ-2', glyph: 'hash', tone: 'oxblood' },
    { id: 'typ-3', glyph: 'type', tone: 'cream' },
  ],
  paint: [
    { id: 'pnt-1', glyph: 'droplet', tone: 'rose' }, { id: 'pnt-2', glyph: 'edit-2', tone: 'sage' },
    { id: 'pnt-3', glyph: 'edit-2', tone: 'mauve' },
  ],
  fabric: [
    { id: 'fab-1', glyph: 'layers', tone: 'sage' }, { id: 'fab-2', glyph: 'layers', tone: 'cream' },
    { id: 'fab-3', glyph: 'x', tone: 'rose' },
  ],
  photos: [
    { id: 'pho-1', glyph: 'image', tone: 'cream' }, { id: 'pho-2', glyph: 'copy', tone: 'blue' },
  ],
  details: [
    // Botanicals used to be their own category; they live here now.
    ...FLOWER_ASSETS.map((asset, i) => ({
      id: `flo-${i}`,
      glyph: 'feather',
      tone: (['mauve', 'oxblood', 'blue', 'rose', 'rose', 'oxblood'] as const)[i],
      flowerAsset: asset,
    })),
    { id: 'det-1', glyph: 'sun', tone: 'cream' }, { id: 'det-2', glyph: 'gift', tone: 'oxblood' },
    { id: 'det-3', glyph: 'gift', tone: 'rose' },
  ],
};

// ─── PlacedItemView ───────────────────────────────────────────────────────────

interface PlacedItemViewProps {
  item: PlacedItem;
  isSelected: boolean;
  spreadScale: number;
  /** null clears the selection — tapping the selected item lets it go. */
  onSelect: (id: string | null) => void;
  onMoveEnd: (id: string, x: number, y: number) => void;
  /** x/y: the new centre, when a one-sided stretch moved it (shapes). */
  onResizeEnd: (id: string, w: number, h: number, fontSize?: number, x?: number, y?: number) => void;
  /** Text box measured itself: the height (and, for auto-width boxes, the width) it needs. */
  onTextFit: (id: string, fit: { w?: number; h?: number }) => void;
  onRotateEnd: (id: string, rotate: number) => void;
  onRequestEdit: (id: string) => void;
  /** The topmost piece under a point on the spread, as a tap would find it. */
  pieceAt: (x: number, y: number) => PlacedItem | null;
}

function PlacedItemView({
  item,
  isSelected,
  spreadScale,
  onSelect,
  onMoveEnd,
  onResizeEnd,
  onTextFit,
  onRotateEnd,
  onRequestEdit,
  pieceAt,
}: PlacedItemViewProps) {
  const tx = useSharedValue(item.x);
  const ty = useSharedValue(item.y);
  const rot = useSharedValue(item.rotate);
  const itemW = useSharedValue(item.w);
  const itemH = useSharedValue(item.h);
  const { spreadW, spreadH } = useContext(PageGeomContext);
  // Text only: the lettering size. Scaled live by the resize gestures, and
  // set from the item whenever it changes (undo, edit, reopen).
  const fontSV = useSharedValue(textFontSize(item));
  const startFont = useSharedValue(textFontSize(item));

  // Sync when item prop changes from undo/redo or external updates. Position,
  // angle and size separately, so saving a new size can't reset an angle that
  // is still being turned.
  useEffect(() => {
    tx.value = item.x;
    ty.value = item.y;
  }, [item.x, item.y]);
  useEffect(() => {
    rot.value = item.rotate;
  }, [item.rotate]);
  useEffect(() => {
    itemW.value = item.w;
    itemH.value = item.h;
    fontSV.value = textFontSize(item);
  }, [item.w, item.h, item.fontSize, item.textScale]);

  const startX = useSharedValue(item.x);
  const startY = useSharedValue(item.y);
  const startW = useSharedValue(item.w);
  const startH = useSharedValue(item.h);
  const startRot = useSharedValue(item.rotate);
  /** How far the rotate knob is pushed up when there's no room beneath. */
  const rotateLift = useSharedValue(0);

  // Edge-based clamp: the item occupies [x - w/2, x + w/2]; at least MIN_VIS px
  // of it must stay inside the spread. Off the LEFT edge: x + w/2 >= MIN_VIS,
  // so x >= MIN_VIS - w/2. Off the RIGHT edge: x - w/2 <= spreadW - MIN_VIS,
  // so x <= spreadW - MIN_VIS + w/2. (Axis-aligned approximation; rotation
  // makes the exact visible-area math more complex than it is worth.)
  function clampX(x: number) {
    'worklet';
    return Math.max(
      MIN_VIS - itemW.value / 2,
      Math.min(spreadW - MIN_VIS + itemW.value / 2, x),
    );
  }

  function clampY(y: number) {
    'worklet';
    return Math.max(
      MIN_VIS - itemH.value / 2,
      Math.min(spreadH - MIN_VIS + itemH.value / 2, y),
    );
  }

  // Everything the gesture worklets below call has to exist BEFORE the
  // gestures are built: a worklet copies the values it uses at the moment it
  // is created, so one declared further down is captured as undefined and
  // throws on the UI thread at the first touch — a hard crash, not a JS error.
  // While a resize gesture runs, the text box is already scaling in step with
  // its font, so its own height reports are ignored until the gesture ends.
  const gestureBusy = useRef(false);
  const setGestureBusy = (v: boolean) => {
    gestureBusy.current = v;
  };
  const isTextItem = item.kind === 'text';
  // Text being stretched from the side re-wraps as it goes, so here (unlike a
  // corner resize) its height reports are followed live.
  const stretching = useRef(false);
  const measuredH = useRef<number | null>(null);
  const setStretching = (v: boolean) => {
    stretching.current = v;
    gestureBusy.current = v;
  };
  /** End of a side stretch: settle on the height last measured, top edge still. */
  const finishStretch = (w: number, h: number, fontSize: number, x: number, y: number) => {
    setStretching(false);
    const finalH = measuredH.current ?? h;
    const rad = (item.rotate * Math.PI) / 180;
    const grow = (finalH - h) / 2;
    onResizeEnd(item.id, w, finalH, fontSize, x - grow * Math.sin(rad), y + grow * Math.cos(rad));
  };

  /**
   * Move, pinch, twist and tap for this piece. Built twice: once on the piece
   * itself, and once (overSpread) on a clear sheet laid over the whole spread
   * while the piece is selected. Without the sheet, a touch goes to whichever
   * piece is on top at that spot, so a finger landing on a neighbour moved the
   * neighbour instead of the piece being worked on.
   */
  function makePieceGesture(overSpread: boolean) {
    // Positions within the sheet come in spread units on a device, but in screen
    // px on web.
    const touchScale = Platform.OS === 'web' ? spreadScale : 1;
    // runOnJS(true): run the callback directly on the JS thread so a mouse click
    // on web reliably re-selects the item.
    const tapGesture = Gesture.Tap()
      .maxDeltaX(8)
      .maxDeltaY(8)
      .runOnJS(true)
      .onEnd((e) => {
        const hit = overSpread ? pieceAt(e.x / touchScale, e.y / touchScale) : item;
        // Tapping the selected item again lets it go. Deselecting by finding bare
        // canvas is fiddly on a full page, and this is where the finger already is.
        onSelect(!hit || (isSelected && hit.id === item.id) ? null : hit.id);
      });

    // Double-tap opens the text editor for text items (Canva-style).
    const doubleTapGesture = Gesture.Tap()
      .numberOfTaps(2)
      .maxDeltaX(8)
      .maxDeltaY(8)
      .runOnJS(true)
      .onEnd((e) => {
        const hit = overSpread ? pieceAt(e.x / touchScale, e.y / touchScale) : item;
        if (hit?.kind === 'text') onRequestEdit(hit.id);
        else onSelect(!hit || (isSelected && hit.id === item.id) ? null : hit.id);
      });

    const panGesture = Gesture.Pan()
      .minDistance(6)
      .onTouchesDown((e, manager) => {
        if (!overSpread || e.numberOfTouches !== 1) return;
        // A drag that starts away from the selected piece moves nothing. Failing
        // it here also leaves a second finger free to turn it into a pinch.
        const rad = (rot.value * Math.PI) / 180;
        const dx = e.allTouches[0].x / touchScale - tx.value;
        const dy = e.allTouches[0].y / touchScale - ty.value;
        const margin = GRAB_MARGIN / spreadScale;
        const inside =
          Math.abs(dx * Math.cos(rad) + dy * Math.sin(rad)) <= itemW.value / 2 + margin &&
          Math.abs(-dx * Math.sin(rad) + dy * Math.cos(rad)) <= itemH.value / 2 + margin;
        if (!inside) manager.fail();
      })
      .onBegin(() => {
        startX.value = tx.value;
        startY.value = ty.value;
      })
      .onUpdate((e) => {
        tx.value = clampX(startX.value + e.translationX / spreadScale);
        ty.value = clampY(startY.value + e.translationY / spreadScale);
      })
      .onEnd(() => {
        runOnJS(onMoveEnd)(item.id, tx.value, ty.value);
      });

    // Two-finger pinch to resize (primary on touch); the corner handles are the
    // mouse-friendly path. Selecting on begin shows the frame as you pinch.
    const pinchGesture = Gesture.Pinch()
      .onBegin(() => {
        startW.value = itemW.value;
        startH.value = itemH.value;
        startFont.value = fontSV.value;
        runOnJS(setGestureBusy)(true);
        runOnJS(onSelect)(item.id);
      })
      .onUpdate((e) => {
        // One factor for both sides, clamped as a whole (like the corners), so a
        // pinch that hits the size limit stops rather than distorting the piece.
        // Text is limited by its lettering size, not the box's.
        const fMin = isTextItem
          ? TEXT_MIN_FONT / startFont.value
          : MIN_ITEM_SIZE / Math.min(startW.value, startH.value);
        const fMax = isTextItem
          ? Math.min(TEXT_MAX_FONT / startFont.value, MAX_ITEM_SIZE / startW.value)
          : MAX_ITEM_SIZE / Math.max(startW.value, startH.value);
        const f = Math.max(fMin, Math.min(fMax, e.scale));
        itemW.value = startW.value * f;
        itemH.value = startH.value * f;
        if (isTextItem) fontSV.value = startFont.value * f;
      })
      .onEnd(() => {
        runOnJS(onResizeEnd)(item.id, itemW.value, itemH.value, isTextItem ? fontSV.value : undefined);
      })
      .onFinalize(() => {
        runOnJS(setGestureBusy)(false);
      });

    const rotationGesture = Gesture.Rotation()
      .onBegin(() => {
        startRot.value = rot.value;
      })
      .onUpdate((e) => {
        const rawDeg = startRot.value + (e.rotation * 180) / Math.PI;
        const snapped = Math.round(rawDeg / 15) * 15;
        rot.value = Math.abs(rawDeg - snapped) < 3 ? snapped : rawDeg;
      })
      .onEnd(() => {
        runOnJS(onRotateEnd)(item.id, rot.value);
      });

    return Gesture.Race(
      Gesture.Simultaneous(pinchGesture, rotationGesture),
      Gesture.Simultaneous(Gesture.Exclusive(doubleTapGesture, tapGesture), panGesture),
    );
  }

  // ── Handle drag state (one drag at a time, so one pair is enough) ──────────
  // Start vector: handle position relative to the item center, in screen px.
  const startVX = useSharedValue(0);
  const startVY = useSharedValue(0);

  /**
   * Corner resize handle: proportional scale from the item center, so nothing
   * is ever squashed. These are the only resize handles.
   */
  function makeCornerGesture(hx: number, hy: number) {
    return Gesture.Pan()
      .onBegin(() => {
        startW.value = itemW.value;
        startH.value = itemH.value;
        startFont.value = fontSV.value;
        runOnJS(setGestureBusy)(true);
        const rad = (rot.value * Math.PI) / 180;
        const lx = (hx * itemW.value) / 2;
        const ly = (hy * itemH.value) / 2;
        // Rotate the local corner vector into screen space, then scale.
        startVX.value = (lx * Math.cos(rad) - ly * Math.sin(rad)) * spreadScale;
        startVY.value = (lx * Math.sin(rad) + ly * Math.cos(rad)) * spreadScale;
      })
      .onUpdate((e) => {
        const d0 = Math.sqrt(startVX.value * startVX.value + startVY.value * startVY.value);
        if (d0 < 1) return;
        const vx = startVX.value + e.translationX;
        const vy = startVY.value + e.translationY;
        const d = Math.sqrt(vx * vx + vy * vy);
        // Clamp the factor so both dimensions stay in range without breaking
        // aspect — for text, so the lettering stays readable and sane.
        const fMin = isTextItem
          ? TEXT_MIN_FONT / startFont.value
          : MIN_ITEM_SIZE / Math.min(startW.value, startH.value);
        const fMax = isTextItem
          ? Math.min(TEXT_MAX_FONT / startFont.value, MAX_ITEM_SIZE / startW.value)
          : MAX_ITEM_SIZE / Math.max(startW.value, startH.value);
        const f = Math.max(fMin, Math.min(fMax, d / d0));
        itemW.value = startW.value * f;
        itemH.value = startH.value * f;
        if (isTextItem) fontSV.value = startFont.value * f;
      })
      .onEnd(() => {
        runOnJS(onResizeEnd)(item.id, itemW.value, itemH.value, isTextItem ? fontSV.value : undefined);
      })
      .onFinalize(() => {
        runOnJS(setGestureBusy)(false);
      });
  }

  /**
   * Side handle for text: drags the left or right edge so the words re-wrap.
   * The lettering keeps its size, and the far edge and the top stay put.
   */
  function makeTextWidthGesture(hx: number) {
    const place = () => {
      'worklet';
      const rad = (rot.value * Math.PI) / 180;
      const shift = (hx * (itemW.value - startW.value)) / 2;
      const grow = (itemH.value - startH.value) / 2;
      tx.value = startX.value + shift * Math.cos(rad) - grow * Math.sin(rad);
      ty.value = startY.value + shift * Math.sin(rad) + grow * Math.cos(rad);
    };
    return Gesture.Pan()
      .onBegin(() => {
        startW.value = itemW.value;
        startH.value = itemH.value;
        startX.value = tx.value;
        startY.value = ty.value;
      })
      .onStart(() => {
        runOnJS(setStretching)(true);
      })
      .onUpdate((e) => {
        const rad = (rot.value * Math.PI) / 180;
        const along = (e.translationX * Math.cos(rad) + e.translationY * Math.sin(rad)) / spreadScale;
        itemW.value = Math.max(
          fontSV.value * PARA_MIN_W,
          Math.min(MAX_ITEM_SIZE, startW.value + hx * along),
        );
        place();
      })
      .onEnd(() => {
        place();
        runOnJS(finishStretch)(itemW.value, itemH.value, fontSV.value, tx.value, ty.value);
      })
      .onFinalize(() => {
        runOnJS(setStretching)(false);
      });
  }

  /**
   * Side handle (shapes only): free transform. Drags ONE edge along the
   * piece's own axis, so width and height change independently — a square
   * becomes a rectangle, a circle an oval. The opposite edge stays put, so the
   * centre shifts by half the change, along the rotated axis.
   */
  function makeSideGesture(hx: number, hy: number) {
    return Gesture.Pan()
      .onBegin(() => {
        startW.value = itemW.value;
        startH.value = itemH.value;
        startX.value = tx.value;
        startY.value = ty.value;
      })
      .onUpdate((e) => {
        const rad = (rot.value * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const dx = e.translationX / spreadScale;
        const dy = e.translationY / spreadScale;
        if (hx !== 0) {
          // Local x axis in spread space is (c, s).
          const along = dx * c + dy * s;
          const w = Math.max(MIN_ITEM_SIZE, Math.min(MAX_ITEM_SIZE, startW.value + hx * along));
          const shift = (hx * (w - startW.value)) / 2;
          itemW.value = w;
          tx.value = startX.value + shift * c;
          ty.value = startY.value + shift * s;
        } else {
          // Local y axis in spread space is (-s, c).
          const along = -dx * s + dy * c;
          const h = Math.max(MIN_ITEM_SIZE, Math.min(MAX_ITEM_SIZE, startH.value + hy * along));
          const shift = (hy * (h - startH.value)) / 2;
          itemH.value = h;
          tx.value = startX.value - shift * s;
          ty.value = startY.value + shift * c;
        }
      })
      .onEnd(() => {
        runOnJS(onResizeEnd)(item.id, itemW.value, itemH.value, undefined, tx.value, ty.value);
      });
  }

  /** Rotate handle: angle of the pointer around the item center, soft 15° snap. */
  const rotateHandleGesture = Gesture.Pan()
    .onBegin(() => {
      const dist = itemH.value / 2 + ROTATE_HANDLE_DIST - rotateLift.value;
      const rad = (rot.value * Math.PI) / 180;
      // Handle starts below the center: local vector (0, +dist) rotated into screen space.
      startVX.value = -dist * Math.sin(rad) * spreadScale;
      startVY.value = dist * Math.cos(rad) * spreadScale;
    })
    .onUpdate((e) => {
      const vx = startVX.value + e.translationX;
      const vy = startVY.value + e.translationY;
      // -90: the handle hangs below the item, atan2 of "down" is +90.
      const deg = (Math.atan2(vy, vx) * 180) / Math.PI - 90;
      const snapped = Math.round(deg / 15) * 15;
      rot.value = Math.abs(deg - snapped) < 3 ? snapped : deg;
    })
    .onEnd(() => {
      runOnJS(onRotateEnd)(item.id, rot.value);
    });

  // The item's committed geometry as a plain style, under the animated one.
  // The animated style moves the view on the UI thread, but React's own copy
  // of its props still held the position from when it mounted — and any
  // re-render (adding a piece re-renders the page) could commit that stale
  // copy, snapping the art back to where it first appeared while its controls
  // stayed put. Giving React the current geometry every render means a commit
  // can only ever restate where the piece really is.
  // Position is a TRANSFORM, not left/top. Layout props driven by Reanimated
  // can be overwritten by any React re-render that lands mid-drag or just
  // after it (the new architecture commits React's own values over the
  // animated ones), which showed as pieces jumping back and forth or vanishing.
  // Transforms are applied straight to the native view, so a re-render can't
  // snap them back. The view sits at 0,0 and is translated to its place; a
  // transform rotates about the view's centre, exactly as before.
  const baseGeom = {
    position: 'absolute' as const,
    left: 0,
    top: 0,
    width: item.w,
    height: item.h,
    transform: [
      { translateX: item.x - item.w / 2 },
      { translateY: item.y - item.h / 2 },
      { rotate: `${item.rotate}deg` },
    ],
  };

  const animStyle = useAnimatedStyle(() => ({
    width: itemW.value,
    height: itemH.value,
    transform: [
      { translateX: tx.value - itemW.value / 2 },
      { translateY: ty.value - itemH.value / 2 },
      { rotate: `${rot.value}deg` },
    ],
    // Plain depth. The selected item used to be lifted half a layer so its own
    // frame and handles would clear whatever sat beneath it — the controls are
    // a separate sibling layer now (see overlayStyle), so the art can simply
    // stay where the user put it.
    zIndex: item.z,
  }));

  /**
   * The selection controls track the item exactly, but render as a SIBLING of
   * it rather than a child. zIndex only orders views against their own
   * siblings, so controls nested inside the item could never rise above an
   * item stacked on top of it — selecting something buried left its handles
   * hidden under whatever covered it. As a sibling at SELECTION_Z they clear
   * every item, while the art itself keeps its real depth.
   */
  const overlayStyle = useAnimatedStyle(() => ({
    width: itemW.value,
    height: itemH.value,
    transform: [
      { translateX: tx.value - itemW.value / 2 },
      { translateY: ty.value - itemH.value / 2 },
      { rotate: `${rot.value}deg` },
    ],
    zIndex: SELECTION_Z,
  }));

  // Live font size for text items (scaled by the resize gestures).
  const textAnimStyle = useAnimatedStyle(() => {
    const fs = fontSV.value;
    return {
      fontSize: fs,
      // Script faces like Ballet carry tall ascenders and deep descenders that
      // sit outside the default line box, so iOS clipped the tops and tails.
      // An explicit, generous line height gives every face room; the box's
      // height is measured from what's actually rendered, so it follows along.
      lineHeight: fs * 1.42,
    };
  });

  const toneKey = item.tone as keyof typeof SHOP_TONES;
  const { bg, accent } = SHOP_TONES[toneKey] ?? SHOP_TONES.sage;
  const isText = item.kind === 'text';
  const textLook = {
    fontFamily: familyForFontKey(item.fontKey),
    color: item.color ?? theme.palette.charcoal,
    textAlign: item.align ?? ('center' as const),
    fontWeight: item.bold ? ('700' as const) : ('normal' as const),
    fontStyle: item.italic ? ('italic' as const) : ('normal' as const),
    textDecorationLine: item.underline ? ('underline' as const) : ('none' as const),
  };
  const isPhoto = item.kind === 'photo';
  const isDoodle = item.kind === 'doodle';
  const isShape = item.kind === 'shape';
  const liftShadow = item.shadow ? ITEM_SHADOW : undefined;

  const CORNERS = [
    { hx: -1, hy: -1 },
    { hx: 1, hy: -1 },
    { hx: 1, hy: 1 },
    { hx: -1, hy: 1 },
  ];
  // Edge midpoints: free-transform handles, shapes only.
  const SIDES = [
    { hx: 0, hy: -1 },
    { hx: 1, hy: 0 },
    { hx: 0, hy: 1 },
    { hx: -1, hy: 0 },
  ];

  /**
   * The spread clips its contents (styles.spreadInner), and the selection
   * controls sit OUTSIDE the item box — the corner dots straddle the corners,
   * the rotate knob hangs ROTATE_HANDLE_DIST below. Near an edge that puts them
   * past the clip, so they vanish exactly when the item is hardest to grab.
   *
   * Each control is nudged back inside instead. The nudge is computed from the
   * live shared values, so it holds during a drag, and rotation is ignored the
   * same way the position clamp above ignores it — an axis-aligned
   * approximation is enough to keep a control on screen.
   */
  const EDGE_PAD = 16;
  const nudgeInside = (v: number, lo: number, hi: number) => {
    'worklet';
    if (v < lo) return lo - v;
    if (v > hi) return hi - v;
    return 0;
  };

  const rotateWrapStyle = useAnimatedStyle(() => {
    // The knob hangs ROTATE_HANDLE_DIST + half its size below the item's bottom
    // edge; if that lands past the spread, pull it up by the overshoot (never
    // further than the item's own height, so it stays attached to its item).
    const knobY = ty.value + itemH.value / 2 + ROTATE_HANDLE_DIST + ROTATE_KNOB / 2;
    const over = knobY - (spreadH - 4);
    const lift = over > 0 ? Math.min(over, itemH.value + ROTATE_HANDLE_DIST) : 0;
    rotateLift.value = lift;
    return { transform: [{ translateY: -lift }] };
  });

  // Frame + handles live INSIDE the rotated container so they track rotation
  // (Canva-style). Handles sit as siblings of the content's GestureDetector so
  // their pans never compete with the move pan.
  return (
    <>
    <Animated.View style={[baseGeom, { zIndex: item.z }, animStyle]}>
      <GestureDetector gesture={makePieceGesture(false)}>
        <Animated.View
          style={[styles.itemFill, item.flipX && { transform: [{ scaleX: -1 }] }]}
        >
          {isText ? (
            <View style={styles.textItemInner}>
              <Animated.Text
                style={[
                  styles.textItem,
                  textLook,
                  textAnimStyle,
                ]}
                onLayout={(e) => {
                  // The box follows the text: its height is the lettering plus a
                  // little air. Skipped mid-gesture, where the box is already
                  // scaling in step with the font.
                  const target = Math.max(
                    TEXT_MIN_FONT,
                    e.nativeEvent.layout.height + textFontSize(item) * TEXT_AIR,
                  );
                  measuredH.current = target;
                  if (stretching.current) itemH.value = target;
                  if (gestureBusy.current) return;
                  if (Math.abs(target - item.h) > 1) onTextFit(item.id, { h: target });
                }}
              >
                {item.text || ' '}
              </Animated.Text>
              {item.autoWidth && (
                // A hidden, unwrapped copy of the text: its width is the
                // longest typed line, which is what the box should be.
                <View style={styles.textMeasure} pointerEvents="none">
                  <Animated.Text
                    style={[textLook, textAnimStyle]}
                    onLayout={(e) => {
                      if (gestureBusy.current) return;
                      const fs = textFontSize(item);
                      const target = Math.max(
                        fs * TEXT_MIN_W,
                        e.nativeEvent.layout.width + fs * TEXT_SIDE_AIR,
                      );
                      if (Math.abs(target - item.w) > 1) onTextFit(item.id, { w: target });
                    }}
                  >
                    {item.text || ' '}
                  </Animated.Text>
                </View>
              )}
            </View>
          ) : isPhoto ? (
            item.clipShape && item.flowerAsset != null ? (
              <View style={styles.tornFill}>
                <ShapeMaskImage source={resolveUploadSource(item.flowerAsset)} w={item.w} h={item.h} shape={item.clipShape} focus={item.clipFocus} id={item.id} />
              </View>
            ) : item.tornEdge && item.tornEdge !== 'none' && item.flowerAsset != null ? (
              <View style={styles.tornFill}>
                <TornImage source={resolveUploadSource(item.flowerAsset)} w={item.w} h={item.h} style={item.tornEdge} id={item.id} />
              </View>
            ) : (
              <View style={[styles.photoInner, liftShadow]}>
                <Image source={resolveUploadSource(item.flowerAsset) as any} style={styles.photoImage} resizeMode="cover" />
              </View>
            )
          ) : isDoodle ? (
            <Svg
              width="100%"
              height="100%"
              viewBox={`0 0 ${item.srcW ?? 1} ${item.srcH ?? 1}`}
              preserveAspectRatio="none"
            >
              <BrushStroke
                points={item.points ?? []}
                color={item.color ?? theme.palette.charcoal}
                width={item.stroke ?? DOODLE_STROKE}
                brush={item.brush ?? 'fine'}
              />
            </Svg>
          ) : isShape ? (
            <View style={[styles.itemFill, liftShadow]}>
              <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                <SvgPath d={shapePathFor(item.shape)} fill={item.color ?? theme.palette.forest} />
              </Svg>
            </View>
          ) : item.flowerAsset && item.clipShape ? (
            <View style={styles.tornFill}>
              <ShapeMaskImage source={resolveUploadSource(item.flowerAsset)} w={item.w} h={item.h} shape={item.clipShape} focus={item.clipFocus} id={item.id} />
            </View>
          ) : item.flowerAsset && item.tornEdge && item.tornEdge !== 'none' ? (
            <View style={styles.tornFill}>
              <TornImage source={resolveUploadSource(item.flowerAsset)} w={item.w} h={item.h} style={item.tornEdge} id={item.id} />
            </View>
          ) : (
            <View style={[styles.itemInner, !item.flowerAsset && { backgroundColor: bg }, !item.flowerAsset && liftShadow]}>
              {item.flowerAsset ? (
                // Shadow on the image itself so iOS shapes it to the cut-out art.
                //
                // The spread is laid out at spreadW × spreadH and magnified by
                // a transform, and React Native's Image decodes at the PRE-transform
                // size — so a page-sized paper was blown up from a small bitmap and
                // looked soft. expo-image with downscaling off keeps the pixels it
                // is given, and canvasSource asks for as many as the piece covers
                // on screen at the current zoom.
                <ExpoImage
                  source={canvasSource(
                    item.flowerAsset,
                    Math.max(item.w, item.h) * spreadScale * PixelRatio.get(),
                  ) as any}
                  style={[styles.itemImage, item.shadow && ITEM_IMG_SHADOW]}
                  contentFit="contain"
                  allowDownscaling={false}
                  cachePolicy="memory-disk"
                  recyclingKey={item.id}
                />
              ) : (
                <Feather name={item.glyph as any} size={Math.min(item.w, item.h) * 0.4} color={accent} />
              )}
            </View>
          )}
        </Animated.View>
      </GestureDetector>

    </Animated.View>

      {/* While selected, this piece owns every touch on the spread: a clear
          sheet above all the art and below the controls. Taps still pick
          whichever piece is under the finger. */}
      {isSelected && (
        <GestureDetector gesture={makePieceGesture(true)}>
          <Animated.View style={[StyleSheet.absoluteFill, { zIndex: SELECTION_Z - 1 }]} />
        </GestureDetector>
      )}

      {/* Controls, as a sibling of the item so they clear every other layer.
          box-none: only the handles themselves take touches, so a touch in the
          middle reaches the sheet beneath. */}
      {isSelected && (
        <Animated.View style={[baseGeom, { zIndex: SELECTION_Z }, overlayStyle]} pointerEvents="box-none">
          {/* Selection frame */}
          <View style={styles.selectionFrame} pointerEvents="none" />

          {/* Corner resize handles */}
          {CORNERS.map(({ hx, hy }) => (
            <CornerHandle
              key={`${hx},${hy}`}
              hx={hx}
              hy={hy}
              gesture={makeCornerGesture(hx, hy)}
              tx={tx}
              ty={ty}
              itemW={itemW}
              itemH={itemH}
              pad={EDGE_PAD}
            />
          ))}

          {/* Side handles: stretch width or height on its own (shapes) */}
          {isShape &&
            SIDES.map(({ hx, hy }) => (
              <CornerHandle
                key={`side-${hx},${hy}`}
                hx={hx}
                hy={hy}
                gesture={makeSideGesture(hx, hy)}
                tx={tx}
                ty={ty}
                itemW={itemW}
                itemH={itemH}
                pad={EDGE_PAD}
              />
            ))}

          {/* Side handles on text: change where the words wrap */}
          {isText &&
            item.h >= TEXT_SIDE_HANDLE_MIN_H &&
            [-1, 1].map((hx) => (
              <CornerHandle
                key={`text-${hx}`}
                hx={hx}
                hy={0}
                gesture={makeTextWidthGesture(hx)}
                tx={tx}
                ty={ty}
                itemW={itemW}
                itemH={itemH}
                pad={EDGE_PAD}
              />
            ))}

          {/* Rotate handle: stem + knob below the frame */}
          <Animated.View style={[styles.rotateHandleWrap, rotateWrapStyle]} pointerEvents="box-none">
            <View style={styles.rotateStem} />
            <GestureDetector gesture={rotateHandleGesture}>
              <View style={styles.rotateHandle}>
                <Feather name="rotate-cw" size={13} color={theme.palette.forest} />
              </View>
            </GestureDetector>
          </Animated.View>
        </Animated.View>
      )}
    </>
  );
}

/**
 * One corner resize handle, nudged back inside the spread when the item's
 * corner sits at or past the edge — otherwise the clip swallows it. Its own
 * component so the animated style is a normal hook rather than one created
 * inside a .map().
 */
function CornerHandle({
  hx,
  hy,
  gesture,
  tx,
  ty,
  itemW,
  itemH,
  pad,
}: {
  hx: number;
  hy: number;
  gesture: ReturnType<typeof Gesture.Pan>;
  tx: SharedValue<number>;
  ty: SharedValue<number>;
  itemW: SharedValue<number>;
  itemH: SharedValue<number>;
  pad: number;
}) {
  const { spreadW, spreadH } = useContext(PageGeomContext);
  const style = useAnimatedStyle(() => {
    const cornerX = tx.value + (hx * itemW.value) / 2;
    const cornerY = ty.value + (hy * itemH.value) / 2;
    const dx =
      cornerX < pad ? pad - cornerX : cornerX > spreadW - pad ? spreadW - pad - cornerX : 0;
    const dy =
      cornerY < pad ? pad - cornerY : cornerY > spreadH - pad ? spreadH - pad - cornerY : 0;
    return { transform: [{ translateX: dx }, { translateY: dy }] };
  });
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[
          styles.handleTouch,
          // 0 = an edge midpoint (side handle): centred on that edge.
          hx === 0 ? { left: '50%', marginLeft: -12 } : hx < 0 ? { left: -8 } : { right: -8 },
          hy === 0 ? { top: '50%', marginTop: -12 } : hy < 0 ? { top: -8 } : { bottom: -8 },
          style,
        ]}
      >
        <View
          style={
            hx === 0
              ? [styles.handleDot, styles.sideDotH]
              : hy === 0
                ? [styles.handleDot, styles.sideDotV]
                : styles.handleDot
          }
        />
      </Animated.View>
    </GestureDetector>
  );
}

// ─── LeatherCover ─────────────────────────────────────────────────────────────

function LeatherCover({ side }: { side: 'left' | 'right' }) {
  return (
    <View style={[styles.page, styles.leather, side === 'left' ? styles.pageLeft : styles.pageRight]}>
      <View style={styles.monogram}>
        <Text style={styles.monogramText}>P&P</Text>
      </View>
      <Text style={styles.leatherLabel}>{side === 'left' ? 'FRONT COVER · INSIDE' : 'BACK COVER · INSIDE'}</Text>
    </View>
  );
}

// ─── PaperPage ────────────────────────────────────────────────────────────────

const PAGE_PAPER = require('../../assets/brand/page_paper.jpg');

function PaperPage({ pageNo }: { pageNo: number }) {
  return (
    <View style={[styles.page, styles.paper]}>
      {/* Turned a different way on each of four pages in a row. Facing pages are
          half a turn apart, so they never mirror each other across the spine.
          Downscaling off for the same reason as placed pieces: the spread is
          magnified by a transform and would look soft. */}
      <ExpoImage
        source={PAGE_PAPER}
        style={[
          StyleSheet.absoluteFill,
          { transform: [{ scaleX: pageNo % 2 ? 1 : -1 }, { scaleY: pageNo % 4 === 3 || pageNo % 4 === 0 ? 1 : -1 }] },
        ]}
        contentFit="cover"
        allowDownscaling={false}
        cachePolicy="memory-disk"
        pointerEvents="none"
        accessible={false}
      />
      <Text style={styles.pageNo}>{pageNo}</Text>
    </View>
  );
}

// ─── ItemToolbar ──────────────────────────────────────────────────────────────

interface ItemToolbarProps {
  left: number;
  top: number;
  onBringForward: () => void;
  onSendBack: () => void;
  onDelete: () => void;
  onEditText?: () => void;
  onToggleShadow?: () => void;
  shadowOn?: boolean;
  onFlip?: () => void;
  flipOn?: boolean;
  onTornEdge?: () => void;
  tornOn?: boolean;
  onCrop?: () => void;
  cropOn?: boolean;
  /** What the pencil does for this item — "Edit text" or "Colour". */
  editLabel?: string;
}

function ItemToolbar({
  left,
  top,
  onBringForward,
  onSendBack,
  onDelete,
  onEditText,
  onToggleShadow,
  shadowOn,
  onFlip,
  flipOn,
  onTornEdge,
  tornOn,
  onCrop,
  cropOn,
  editLabel = 'Edit',
}: ItemToolbarProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  return (
    <View style={[styles.toolbar, { left, top }]}>
      {onEditText && (
        <>
          <ToolButton
            label={editLabel}
            icon="edit-2"
            onPress={onEditText}
            hovered={hovered}
            setHovered={setHovered}
          />
          <View style={styles.toolDivider} />
        </>
      )}
      {onToggleShadow && (
        <>
          <ToolButton
            label={shadowOn ? 'Remove shadow' : 'Add shadow'}
            icon="sun"
            active={shadowOn}
            onPress={onToggleShadow}
            hovered={hovered}
            setHovered={setHovered}
          />
          <View style={styles.toolDivider} />
        </>
      )}
      {onCrop && (
        <>
          <ToolButton
            label="Crop"
            icon="crop"
            active={cropOn}
            onPress={onCrop}
            hovered={hovered}
            setHovered={setHovered}
          />
          <View style={styles.toolDivider} />
        </>
      )}
      {onTornEdge && (
        <>
          <ToolButton
            label="Cut shape"
            icon="scissors"
            active={tornOn}
            onPress={onTornEdge}
            hovered={hovered}
            setHovered={setHovered}
          />
          <View style={styles.toolDivider} />
        </>
      )}
      {onFlip && (
        <>
          <ToolButton
            label="Flip"
            icon="repeat"
            active={flipOn}
            onPress={onFlip}
            hovered={hovered}
            setHovered={setHovered}
          />
          <View style={styles.toolDivider} />
        </>
      )}
      <ToolButton
        label="Bring forward"
        icon="chevrons-up"
        onPress={onBringForward}
        hovered={hovered}
        setHovered={setHovered}
      />
      <ToolButton
        label="Send back"
        icon="chevrons-down"
        onPress={onSendBack}
        hovered={hovered}
        setHovered={setHovered}
      />
      <View style={styles.toolDivider} />
      <ToolButton
        label="Delete"
        icon="trash-2"
        danger
        onPress={onDelete}
        hovered={hovered}
        setHovered={setHovered}
      />
    </View>
  );
}

/**
 * One toolbar button with a hover label. The icons alone aren't self-evident
 * (three of them are chevrons or arrows), so the name appears above the button
 * on hover — for a trackpad or mouse on iPad, and on the web build. Touch has
 * no hover, so nothing changes there and nothing blocks the tap.
 */
function ToolButton({
  label,
  icon,
  onPress,
  hovered,
  setHovered,
  active,
  danger,
}: {
  label: string;
  icon: keyof typeof Feather.glyphMap;
  onPress: () => void;
  hovered: string | null;
  setHovered: (v: string | null) => void;
  active?: boolean;
  danger?: boolean;
}) {
  const isHovered = hovered === label;
  return (
    <View>
      {isHovered && (
        <View style={styles.toolbarTip} pointerEvents="none">
          <Text style={styles.toolbarTipText} numberOfLines={1}>
            {label}
          </Text>
        </View>
      )}
      <Pressable
        style={[styles.toolBtn, active && styles.toolBtnActive, danger && styles.toolDanger]}
        onPress={onPress}
        hitSlop={4}
        accessibilityLabel={label}
        {...({
          onPointerEnter: () => setHovered(label),
          onPointerLeave: () => setHovered(null),
        } as any)}
      >
        <Feather
          name={icon}
          size={16}
          color={
            danger
              ? theme.palette.terracotta
              : active
                ? theme.palette.forest
                : theme.color.fg1
          }
        />
      </Pressable>
    </View>
  );
}

// ─── DrawerBody ───────────────────────────────────────────────────────────────

/** Visible categories in the editor drawer (DRAWER_CATEGORIES already excludes 'all'). */
const EDITOR_CATEGORIES = DRAWER_CATEGORIES;

interface DrawerBodyProps {
  shopItems: ShopItem[];
  drawerCat: string;
  setDrawerCat: (cat: string) => void;
  placeItem: (item: { id: string; glyph: string; tone: string; flowerAsset?: number | { uri: string } }) => void;
  pickUpload: () => void;
  placeUpload: (upload: Upload) => void;
  hoveredCategory: string | null;
  setHoveredCategory: (id: string | null) => void;
  /** Search text. Lives in the editor so the phone header can hold the box. */
  query: string;
  setQuery: (q: string) => void;
  /** Phone: the search box sits in the drawer header instead of above the grid. */
  searchInHeader?: boolean;
  /** Whether the drawer is on screen (it stays mounted while closed). */
  open: boolean;
  /** How many of each piece (item or upload id) were placed since it opened. */
  added: Record<string, number>;
}

/** Marks a drawer tile as placed, with a count once there is more than one. */
function AddedBadge({ count }: { count: number }) {
  return (
    <View style={styles.addedBadge} pointerEvents="none">
      <Feather name="check" size={10} color={theme.palette.cream} />
      {count > 1 && <Text style={styles.addedBadgeText}>{count}</Text>}
    </View>
  );
}

/** Feather's heart, drawn here because the icon font has no filled version. */
const HEART_PATH =
  'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z';

/** The heart on a drawer tile: filled once the piece is a favourite. */
function TileHeart({ itemId, name }: { itemId: string; name: string }) {
  const on = useAppStore((s) => s.favouriteItemIds.includes(itemId));
  const toggleFavourite = useAppStore((s) => s.toggleFavourite);
  return (
    <Pressable
      style={styles.tileHeart}
      onPress={() => {
        track(on ? 'item_unfavourited' : 'item_favourited');
        toggleFavourite(itemId);
      }}
      hitSlop={{ top: 4, left: 4, right: 3, bottom: 3 }}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={on ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
    >
      <Svg width={14} height={14} viewBox="0 0 24 24">
        <SvgPath
          d={HEART_PATH}
          fill={on ? theme.palette.terracotta : 'none'}
          stroke={on ? theme.palette.terracotta : theme.color.fg3}
          strokeWidth={2.2}
          strokeLinejoin="round"
        />
      </Svg>
    </Pressable>
  );
}

/** The drawer's search box. Above the grid on iPad, in the header on a phone. */
function DrawerSearch({ query, setQuery, favourites, style }: { query: string; setQuery: (q: string) => void; favourites: boolean; style?: object }) {
  return (
    <View style={[styles.drawerSearch, style]}>
      <Feather name="search" size={16} color={theme.color.fg3} />
      <TextInput
        style={styles.drawerSearchInput}
        value={query}
        onChangeText={setQuery}
        placeholder={favourites ? 'Search your favourites…' : 'Search your collection…'}
        placeholderTextColor={theme.color.fg4}
      />
      {query.length > 0 && (
        <Pressable onPress={() => setQuery('')} hitSlop={8}>
          <Feather name="x" size={14} color={theme.color.fg3} />
        </Pressable>
      )}
    </View>
  );
}

/** The virtual tab id for My Uploads — kept out of the shop categories. */
const UPLOADS_CAT = 'uploads';

/** Virtual tab for hearted pieces. First on the rail, so it never needs a scroll. */
const FAVOURITES_CAT = 'favourites';

/** The rail's upper group: favourites, then the shop categories. */
const RAIL_TABS: { id: string; label: string; icon: React.ComponentProps<typeof Feather>['name'] }[] = [
  { id: FAVOURITES_CAT, label: 'Favourites', icon: 'heart' },
  ...EDITOR_CATEGORIES,
];

/** Virtual tab for browsing by collection rather than by category. */
const COLLECTIONS_CAT = 'collections';

/** Tiles mounted per page in the item drawer (see visibleItems). */
const DRAWER_PAGE = 30;

/** Locked pieces, one from each collection in turn, newest collection first. */
function spreadByCollection(items: ShopItem[], collections: { id: string }[]): ShopItem[] {
  const groups = new Map<string, ShopItem[]>(collections.map((c) => [c.id, []]));
  items.forEach((it) => groups.get(it.collectionIds[0])?.push(it));
  const lists = [...groups.values()].filter((g) => g.length);
  const out: ShopItem[] = [];
  for (let i = 0; lists.some((g) => i < g.length); i++) lists.forEach((g) => g[i] && out.push(g[i]));
  return out;
}

function DrawerBody({ shopItems, drawerCat, setDrawerCat, placeItem, pickUpload, placeUpload, hoveredCategory, setHoveredCategory, query, setQuery, searchInHeader, open, added }: DrawerBodyProps) {
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const router = useRouter();
  const win = useWindowDimensions();
  /** The collection window opened from a locked piece. */
  const [lockedOpenId, setLockedOpenId] = useState<string | null>(null);
  const [purchasing, setPurchasing] = useState(false);
  const markCollectionOwned = useAppStore((s) => s.markCollectionOwned);
  // The category rail is taller than a phone in landscape. It scrolls, and a
  // chevron at the foot says so until the last tab is in view.
  const [railBox, setRailBox] = useState(0);
  const [railContent, setRailContent] = useState(0);
  const [railY, setRailY] = useState(0);
  const railMore = railContent > railBox + 1 && railY + railBox < railContent - 4;
  const [drawerShown, setDrawerShown] = useState(DRAWER_PAGE);
  const ownedCollections = useAppStore((s) => s.ownedCollections);
  const legacyOwnedItems = useAppStore((s) => s.legacyOwnedItems);
  const hasStudio = useAppStore((s) => s.hasStudio);
  // Recents as they were when the drawer opened. The drawer stays open while
  // pieces are placed, and a live list would reshuffle the grid under the
  // finger after every tap.
  const [recentItemIds, setRecentItemIds] = useState(() => useAppStore.getState().recentItemIds);
  useEffect(() => {
    if (open) setRecentItemIds(useAppStore.getState().recentItemIds);
  }, [open]);
  const uploads = useAppStore((s) => s.uploads);
  const removeUpload = useAppStore((s) => s.removeUpload);
  const uploadsMode = drawerCat === UPLOADS_CAT;
  const collectionsMode = drawerCat === COLLECTIONS_CAT;
  const favouritesMode = drawerCat === FAVOURITES_CAT;
  const favouriteItemIds = useAppStore((s) => s.favouriteItemIds);
  const collections = useAppStore((s) => s.collections);
  /** Which collection is open in the Collections tab; null = the list. */
  const [openCollectionId, setOpenCollectionId] = useState<string | null>(null);

  useEffect(() => {
    setDrawerShown(DRAWER_PAGE);
  }, [drawerCat, query, openCollectionId]);

  // Leaving the tab closes whatever collection was open, so coming back lands
  // on the list rather than wherever you happened to be.
  useEffect(() => {
    if (!collectionsMode) setOpenCollectionId(null);
  }, [collectionsMode]);

  const confirmRemoveUpload = (upload: Upload) => {
    confirmAsync(
      'Remove from My Uploads?',
      'This takes it out of your holding area. Copies already placed in a journal stay put.',
    ).then((ok) => {
      if (ok) {
        removeUpload(upload.id);
        // Reclaim the durable file now that nothing references it.
        deleteUploadFile(upload.uri);
      }
    });
  };

  // Only items the player can actually use show in the drawer: free items,
  // items in an owned collection, grandfathered one-time buys, or everything
  // when subscribed to Studio.
  const isOwned = (item: ShopItem) =>
    isItemUnlocked(item, ownedCollections, hasStudio, legacyOwnedItems);

  // Build a map from category key → ShopItem[], fallback to DRAWER_ITEMS if store is empty
  const itemsByCategory: Record<string, ShopItem[]> = shopItems.length > 0
    ? shopItems.reduce(
        (acc, item) => {
          if (!acc[item.category]) acc[item.category] = [];
          acc[item.category].push(item);
          return acc;
        },
        {} as Record<string, ShopItem[]>,
      )
    : Object.fromEntries(
        Object.entries(DRAWER_ITEMS).map(([cat, items]) => [
          cat,
          items.map((it) => ({
            id: it.id,
            category: cat,
            name: it.id,
            tone: it.tone as ShopItem['tone'],
            glyph: it.glyph as ShopItem['glyph'],
            flowerAsset: it.flowerAsset,
            desc: '',
            free: true,
            collectionIds: [],
            isNew: false,
          })),
        ]),
      );

  // Flat list of everything owned (excluding collections) for search + recents.
  const allOwned = Object.values(itemsByCategory)
    .flat()
    .filter((item) => item.category !== 'collections' && isOwned(item));

  /** Pieces belonging to a collection that the person can actually place. */
  const itemsInCollection = (collectionId: string) =>
    allOwned.filter((it) => it.collectionIds?.includes(collectionId));

  // Free collections count as owned here — their pieces are placeable too.
  const ownedCollectionList = collections.filter(
    (c) => c.free || hasStudio || ownedCollections[c.id],
  );
  const openCollection = openCollectionId
    ? ownedCollectionList.find((c) => c.id === openCollectionId) ?? null
    : null;
  const collectionItems = openCollection ? itemsInCollection(openCollection.id) : [];

  const q = query.trim().toLowerCase();
  // Paid pieces the person can't place yet. They carry straight on after the
  // ones they can use, with only a small lock to tell them apart: a divider or
  // heading reads as the end of the list. Not mixed in, because only ~1 piece
  // in 20 is free and those would be buried.
  const lockedItems = useMemo(() => {
    if (hasStudio || uploadsMode || collectionsMode || favouritesMode) return [];
    const words = searchWords(q);
    return spreadByCollection(
      shopItems.filter(
        (it) =>
          it.category !== 'collections' &&
          (q ? matchesWords(words, [it.name, it.category, ...(it.tags ?? [])]) : it.category === drawerCat) &&
          !isItemUnlocked(it, ownedCollections, hasStudio, legacyOwnedItems),
      ),
      collections,
    );
  }, [shopItems, collections, drawerCat, q, hasStudio, ownedCollections, legacyOwnedItems, uploadsMode, collectionsMode, favouritesMode]);
  // Hearted pieces the person can place now, newest heart first. One from a
  // collection that is no longer unlocked keeps its heart but isn't listed.
  const favouriteItems = favouritesMode
    ? favouriteItemIds
        .map((id) => allOwned.find((it) => it.id === id))
        .filter((it): it is ShopItem => !!it)
    : [];

  // Search spans the whole owned collection, or just the favourites from their
  // own tab; otherwise show the active category.
  const words = searchWords(q);
  const allVisibleItems = q
    ? (favouritesMode ? favouriteItems : allOwned).filter((item) => matchesWords(words, [item.name, item.category, ...(item.tags ?? [])]))
    : favouritesMode
      ? favouriteItems
      : (itemsByCategory[drawerCat] ?? []).filter(
          (item) => item.category !== 'collections' && isOwned(item),
        );
  const emptyState: { icon: React.ComponentProps<typeof Feather>['name']; text: string; hint: string } =
    favouritesMode && favouriteItems.length === 0
      ? favouriteItemIds.length === 0
        ? { icon: 'heart', text: 'No favourites yet', hint: 'Tap the heart on any piece to keep it here' }
        : {
            icon: 'heart',
            text: 'Your favourites are safe',
            hint: 'They will show here again when their collections are on your shelf',
          }
      : q
        ? { icon: 'search', text: 'Nothing matches that', hint: 'Try another word.' }
        : {
            icon: 'lock',
            text: 'No items owned here yet',
            hint: 'Visit the shop to add items to your collection',
          };
  // Owning a free collection can mean hundreds of pieces in one category, and
  // this is a plain ScrollView that mounts every tile it is handed.
  const visibleItems = allVisibleItems.slice(0, drawerShown);
  const visibleLocked = lockedItems.slice(0, drawerShown - visibleItems.length);
  const tileCount = allVisibleItems.length + lockedItems.length;

  // Recently used — only when not searching and we have history. Favourites
  // is already a short list, so it starts straight away.
  const recents = !q && !favouritesMode
    ? recentItemIds
        .map((id) => allOwned.find((it) => it.id === id))
        .filter((it): it is ShopItem => !!it)
        .slice(0, 8)
    : [];

  /** Collection names a piece belongs to, for its label. Free loose pieces have none. */
  const collectionNamesFor = (item: ShopItem) =>
    (item.collectionIds ?? [])
      .map((cid) => collections.find((c) => c.id === cid)?.name)
      .filter((n): n is string => !!n);

  const renderTile = (item: ShopItem, keyPrefix = '') => {
    const toneKey = item.tone as keyof typeof SHOP_TONES;
    const tone = SHOP_TONES[toneKey] ?? SHOP_TONES.sage;
    const isHovered = hoveredItemId === keyPrefix + item.id;
    return (
      // Lift the hovered tile above its grid siblings so its tooltip (which
      // overflows below the tile) paints on top of the following rows instead
      // of slipping underneath them.
      <View
        key={keyPrefix + item.id}
        style={[styles.tileWrapper, isHovered && styles.tileWrapperHovered]}
      >
        <Pressable
          style={[
            styles.tile,
            item.flowerAsset ? { backgroundColor: theme.palette.cream } : { backgroundColor: tone.bg },
            item.isNew && styles.tileNew,
          ]}
          onPress={() =>
            placeItem({ id: item.id, glyph: item.glyph, tone: item.tone, flowerAsset: item.flowerAsset })
          }
          // Touch has no hover: press and hold shows the same label, and
          // lifting the finger hides it without placing the piece.
          onLongPress={() => setHoveredItemId(keyPrefix + item.id)}
          delayLongPress={350}
          onPressOut={() =>
            setHoveredItemId((cur) => (cur === keyPrefix + item.id ? null : cur))
          }
          accessibilityLabel={
            collectionNamesFor(item).length
              ? `${item.name}, from ${collectionNamesFor(item).join(', ')}`
              : item.name
          }
          {...({
            onPointerEnter: () => setHoveredItemId(keyPrefix + item.id),
            onPointerLeave: () => setHoveredItemId(null),
          } as any)}
        >
          {item.flowerAsset ? (
            <ExpoImage
              source={drawerThumbSource(item.flowerAsset)}
              style={styles.tileFlower}
              contentFit="contain"
              cachePolicy="memory-disk"
              recyclingKey={item.id}
              transition={120}
            />
          ) : (
            <Feather name={item.glyph as any} size={28} color={tone.accent} />
          )}
          {item.isNew && (
            <View style={styles.tileNewTag}>
              <Text style={styles.tileNewText}>NEW</Text>
            </View>
          )}
          {!!added[item.id] && <AddedBadge count={added[item.id]} />}
        </Pressable>
        <TileHeart itemId={item.id} name={item.name} />
        {isHovered && (
          <View style={styles.itemTooltip} pointerEvents="none">
            <Text style={styles.tooltipText} numberOfLines={2}>{item.name}</Text>
            {collectionNamesFor(item).length > 0 && (
              <Text style={styles.tooltipSub} numberOfLines={2}>
                {collectionNamesFor(item).join(' · ')}
              </Text>
            )}
          </View>
        )}
      </View>
    );
  };

  const openLocked = (item: ShopItem) => {
    const id = item.collectionIds[0];
    track('locked_piece_opened', { itemId: item.id, collectionId: id });
    setLockedOpenId(id);
  };

  /** A row in the Collections tab. A locked one opens its collection window. */
  const renderCollectionRow = (c: Collection) => {
    const locked = !ownedCollectionList.includes(c);
    const count = locked ? c.pieceCount : itemsInCollection(c.id).length;
    return (
      <Pressable
        key={c.id}
        style={styles.colRow}
        onPress={() => {
          if (!locked) return setOpenCollectionId(c.id);
          track('locked_collection_opened', { collectionId: c.id });
          setLockedOpenId(c.id);
        }}
        accessibilityRole="button"
        accessibilityLabel={locked ? `${c.name}, locked. See the collection` : c.name}
      >
        <View style={styles.colRowThumb}>
          {c.cover ? (
            <Image source={thumbSource(c.cover)} style={styles.colRowImg} resizeMode="cover" />
          ) : (
            <Feather name="package" size={16} color={theme.color.fg3} />
          )}
        </View>
        <View style={styles.colRowText}>
          <Text style={styles.colRowName} numberOfLines={1}>{c.name}</Text>
          <Text style={styles.colRowCount}>{count} pieces</Text>
        </View>
        <Feather name={locked ? 'lock' : 'chevron-right'} size={locked ? 14 : 16} color={theme.color.fg3} />
      </Pressable>
    );
  };

  const buyLocked = async (c: Collection) => {
    setPurchasing(true);
    try {
      if (await purchaseCollection(c.id, c.productId)) {
        markCollectionOwned(c.id);
        track('collection_purchased', { collectionId: c.id, price: c.price, source: 'editor_drawer' });
        setLockedOpenId(null);
        Alert.alert('Added to your shelf', `${c.name} is yours. Its pieces are ready to use here.`);
      }
    } catch (e: any) {
      Alert.alert('Purchase unavailable', e?.message ?? 'Please try again in a moment.');
    } finally {
      setPurchasing(false);
    }
  };

  const renderLocked = (item: ShopItem) => (
    <Pressable
      key={'locked-' + item.id}
      style={[styles.tile, { backgroundColor: theme.palette.cream }]}
      onPress={() => openLocked(item)}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, locked. See the collection`}
    >
      {item.flowerAsset ? (
        <ExpoImage
          source={drawerThumbSource(item.flowerAsset)}
          style={styles.tileFlower}
          contentFit="contain"
          cachePolicy="memory-disk"
          recyclingKey={item.id}
          transition={120}
        />
      ) : (
        <Feather name={item.glyph as any} size={28} color={theme.color.fg3} />
      )}
      <View style={styles.lockedBadge} pointerEvents="none">
        <Feather name="lock" size={10} color={theme.palette.forest} />
      </View>
    </Pressable>
  );

  return (
    <View style={styles.drawerBody}>
      <CollectionDetail
        collection={collections.find((c) => c.id === lockedOpenId) ?? null}
        status="buy"
        purchasing={purchasing}
        narrow={win.width < 680}
        compact={win.width < 680 || win.height < 500}
        onClose={() => setLockedOpenId(null)}
        onBuy={buyLocked}
        onUnlockStudio={() => {
          setLockedOpenId(null);
          router.push('/studio');
        }}
      />
      {collectionsMode ? (
        // Browse by collection: pick a set, then its pieces. Same tiles
        // as everywhere else, grouped the way the shop sells them.
        <View style={styles.drawerLeft}>
          {openCollection ? (
            <>
              <Pressable style={styles.colBackRow} onPress={() => setOpenCollectionId(null)}>
                <Feather name="chevron-left" size={16} color={theme.palette.forest} />
                <Text style={styles.colBackText} numberOfLines={1}>{openCollection.name}</Text>
              </Pressable>
              <ScrollView>
                {collectionItems.length === 0 ? (
                  <View style={styles.drawerEmptyInner}>
                    <Text style={styles.drawerEmptyText}>Nothing in here yet</Text>
                  </View>
                ) : (
                  <>
                    <View style={styles.drawerGrid}>
                      {collectionItems.slice(0, drawerShown).map((it) => renderTile(it, 'col-'))}
                    </View>
                    {collectionItems.length > drawerShown && (
                      <Pressable
                        style={styles.drawerMore}
                        onPress={() => setDrawerShown((n) => n + DRAWER_PAGE)}
                      >
                        <Text style={styles.drawerMoreText}>
                          Show more · {collectionItems.length - drawerShown} left
                        </Text>
                        <Feather name="chevron-down" size={15} color={theme.palette.forest} />
                      </Pressable>
                    )}
                  </>
                )}
              </ScrollView>
            </>
          ) : (
            <ScrollView>
              {collections.length === 0 ? (
                <View style={styles.drawerEmptyInner}>
                  <Feather name="package" size={22} color={theme.color.fg4} />
                  <Text style={styles.drawerEmptyText}>No collections yet</Text>
                  <Text style={styles.drawerEmptyHint}>Check back when you’re online</Text>
                </View>
              ) : (
                // Every collection: the ones they can use first, then the rest.
                [
                  ...ownedCollectionList,
                  ...collections.filter((c) => !ownedCollectionList.includes(c)),
                ].map(renderCollectionRow)
              )}
            </ScrollView>
          )}
        </View>
      ) : !uploadsMode ? (
      <View style={styles.drawerLeft}>
        {/* Search (on a phone it's in the header, to give the grid the height) */}
        {!searchInHeader && <DrawerSearch query={query} setQuery={setQuery} favourites={favouritesMode} />}

        {/* Item grid */}
        <ScrollView contentContainerStyle={tileCount === 0 ? styles.drawerEmpty : undefined}>
          {/* Recently used */}
          {recents.length > 0 && (
            <>
              <Text style={styles.drawerSectionLabel}>RECENTLY USED</Text>
              <View style={styles.drawerGrid}>{recents.map((it) => renderTile(it, 'recent-'))}</View>
              <View style={styles.drawerSectionDivider} />
              <Text style={styles.drawerSectionLabel}>
                {EDITOR_CATEGORIES.find((c) => c.id === drawerCat)?.label?.toUpperCase()}
              </Text>
            </>
          )}

          {tileCount === 0 ? (
            <View style={styles.drawerEmptyInner}>
              <Feather name={emptyState.icon} size={22} color={theme.color.fg4} />
              <Text style={styles.drawerEmptyText}>{emptyState.text}</Text>
              <Text style={styles.drawerEmptyHint}>{emptyState.hint}</Text>
            </View>
          ) : (
            <>
              <View style={styles.drawerGrid}>
                {visibleItems.map((it) => renderTile(it))}
                {visibleLocked.map(renderLocked)}
              </View>
              {tileCount > drawerShown && (
                <Pressable
                  style={styles.drawerMore}
                  onPress={() => setDrawerShown((n) => n + DRAWER_PAGE)}
                >
                  <Text style={styles.drawerMoreText}>
                    Show more · {tileCount - drawerShown} left
                  </Text>
                  <Feather name="chevron-down" size={15} color={theme.palette.forest} />
                </Pressable>
              )}
            </>
          )}
        </ScrollView>
      </View>
      ) : (
        // My Uploads — the user's own files, stored globally and usable in any
        // journal. Deliberately plain: no search, categories, tones or tags.
        <View style={styles.drawerLeft}>
          <Text style={styles.uploadsIntro}>
            Your own photos and scraps, ready for any page in any journal.
          </Text>
          <ScrollView>
            <View style={styles.drawerGrid}>
              {/* Add is always first so importing is a single tap. */}
              <Pressable style={styles.uploadAddTile} onPress={pickUpload}>
                <Feather name="plus" size={22} color={theme.color.fg3} />
                <Text style={styles.uploadAddLabel}>Add file</Text>
              </Pressable>

              {uploads.map((u) => (
                <View key={u.id} style={styles.uploadTile}>
                  <Pressable style={styles.uploadTilePress} onPress={() => placeUpload(u)}>
                    <Image source={thumbSource({ uri: u.uri })} style={styles.uploadThumb} resizeMode="cover" />
                    {!!added[u.id] && <AddedBadge count={added[u.id]} />}
                  </Pressable>
                  <Pressable
                    style={styles.uploadRemove}
                    onPress={() => confirmRemoveUpload(u)}
                    hitSlop={6}
                  >
                    <Feather name="x" size={12} color={theme.palette.cream} />
                  </Pressable>
                </View>
              ))}
            </View>

            {uploads.length === 0 && (
              <View style={styles.uploadsEmpty}>
                <Text style={styles.drawerEmptyHint}>
                  Tap “Add file” to bring in your own photos.
                </Text>
              </View>
            )}
          </ScrollView>
        </View>
      )}

      {/* Category tabs on the right edge */}
      <View style={styles.tabRail}>
      <ScrollView
        contentContainerStyle={styles.tabRailContent}
        onLayout={(e) => setRailBox(e.nativeEvent.layout.height)}
        onContentSizeChange={(_w, h) => setRailContent(h)}
        onScroll={(e) => setRailY(e.nativeEvent.contentOffset.y)}
        scrollEventThrottle={32}
      >
        {RAIL_TABS.map((c) => {
          const isActive = c.id === drawerCat;
          return (
            <View key={c.id} style={styles.tabWrapper}>
              <Pressable
                style={[styles.tab, isActive && styles.tabActive]}
                onPress={() => setDrawerCat(c.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                accessibilityLabel={c.label}
                {...({
                  onPointerEnter: () => setHoveredCategory(c.id),
                  onPointerLeave: () => setHoveredCategory(null),
                } as any)}
              >
                <Feather
                  name={c.icon}
                  size={18}
                  color={isActive ? theme.palette.forest : theme.color.fg3}
                />
              </Pressable>
            </View>
          );
        })}

        {/* Collections and My Uploads — set apart from the shop categories. */}
        <View style={styles.tabRailDivider} />
        <View style={styles.tabWrapper}>
          <Pressable
            style={[styles.tab, collectionsMode && styles.tabActive]}
            onPress={() => setDrawerCat(COLLECTIONS_CAT)}
            {...({
              onPointerEnter: () => setHoveredCategory(COLLECTIONS_CAT),
              onPointerLeave: () => setHoveredCategory(null),
            } as any)}
          >
            <Feather
              name="package"
              size={18}
              color={collectionsMode ? theme.palette.forest : theme.color.fg3}
            />
          </Pressable>
        </View>
        <View style={styles.tabWrapper}>
          <Pressable
            style={[styles.tab, uploadsMode && styles.tabActive]}
            onPress={() => setDrawerCat(UPLOADS_CAT)}
            {...({
              onPointerEnter: () => setHoveredCategory(UPLOADS_CAT),
              onPointerLeave: () => setHoveredCategory(null),
            } as any)}
          >
            <Feather
              name="upload"
              size={18}
              color={uploadsMode ? theme.palette.forest : theme.color.fg3}
            />
          </Pressable>
        </View>
      </ScrollView>
      {railMore && (
        <View style={styles.tabRailMore} pointerEvents="none">
          <Feather name="chevron-down" size={14} color={theme.color.fg3} />
        </View>
      )}
      </View>

      {/* Category tooltip — sibling to both ScrollViews so it's never clipped */}
      {hoveredCategory && (() => {
        // The two virtual tabs sit below the categories and a ~13px divider,
        // in rail order: Collections, then My Uploads.
        const extraTabs = [
          { id: COLLECTIONS_CAT, label: 'Collections' },
          { id: UPLOADS_CAT, label: 'My Uploads' },
        ];
        const extra = extraTabs.findIndex((t) => t.id === hoveredCategory);
        if (extra >= 0) {
          const topOffset = 8 + RAIL_TABS.length * 38 + 13 + extra * 38 + 18;
          return (
            <View style={[styles.catTooltip, { top: topOffset, right: 44 }]} pointerEvents="none">
              <Text style={styles.tooltipText}>{extraTabs[extra].label}</Text>
            </View>
          );
        }
        const idx = RAIL_TABS.findIndex(c => c.id === hoveredCategory);
        const label = RAIL_TABS[idx]?.label;
        if (!label) return null;
        // top relative to drawerBody: 8px tabRail paddingTop + idx * 38 (tab 36 + gap 2) + 18 (half tab)
        const topOffset = 8 + idx * 38 + 18;
        return (
          <View
            style={[styles.catTooltip, { top: topOffset, right: 44 }]}
            pointerEvents="none"
          >
            <Text style={styles.tooltipText}>{label}</Text>
          </View>
        );
      })()}
    </View>
  );
}

// ─── Page flip (only the turning half rotates, hinged at the spine) ──────────

interface FlipState {
  dir: 'next' | 'prev';
  from: number;
  to: number;
  /** Phase A: current page lifts 0→±90. Phase B: destination page lands ∓90→0. */
  phase: 'A' | 'B';
}

/**
 * One half of a spread, clipped out of a full SpreadView render. Used for the
 * static base under a flip and for the faces of the turning page.
 */
function SpreadHalf({ pages, page, side }: { pages: PageState[]; page: number; side: 'left' | 'right' }) {
  const { pageW, spreadW, spreadH } = useContext(PageGeomContext);
  return (
    <View style={{ width: pageW, height: spreadH, overflow: 'hidden' }} pointerEvents="none">
      <View style={[{ width: spreadW, height: spreadH }, side === 'right' && { marginLeft: pageW - spreadW }]}>
        <SpreadView
          pages={pages}
          activePage={page}
          selectedId={null}
          spreadScale={1}
          onCanvasTap={noop}
          onSelect={noop}
          onMoveEnd={noop}
          onResizeEnd={noop}
          onTextFit={noop}
          onRotateEnd={noop}
          onRequestEdit={noop}
        />
      </View>
    </View>
  );
}

/**
 * The turning page: a page-sized layer over one half of the spread, rotating
 * in Y around the spine edge. The translateX sandwich moves the rotation axis
 * from the center to the spine-side edge. A dark overlay fades 0 → 0.18 → 0
 * as the page lifts.
 */
function FlipPage({
  side,
  rot,
  children,
}: {
  side: 'left' | 'right';
  rot: SharedValue<number>;
  children: React.ReactNode;
}) {
  const { pageW, spreadW, spreadH } = useContext(PageGeomContext);
  // Right half hinges on its LEFT edge; left half hinges on its RIGHT edge.
  const hinge = side === 'right' ? 1 : -1;
  const pageStyle = useAnimatedStyle(() => ({
    transform: [
      { perspective: 1200 },
      { translateX: -hinge * (pageW / 2) },
      { rotateY: `${rot.value}deg` },
      { translateX: hinge * (pageW / 2) },
    ],
  }));
  const shadeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(rot.value), [0, 90], [0, 0.18]),
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.flipPage,
        { width: pageW, height: spreadH, left: side === 'right' ? spreadW - pageW : 0 },
        pageStyle,
      ]}
    >
      {children}
      <Animated.View style={[StyleSheet.absoluteFill, styles.flipShade, shadeStyle]} />
    </Animated.View>
  );
}

/**
 * The two-phase page turn, shared by the editor and the reader. `setPage` is
 * called halfway through, once the turning page is edge-on.
 */
function usePageFlip(page: number, setPage: (page: number) => void) {
  const [flipState, setFlipState] = useState<FlipState | null>(null);
  const flipRot = useSharedValue(0);

  function finishFlip(to: number) {
    setPage(to);
    setFlipState(null);
  }

  function startFlipPhaseB(dir: 'next' | 'prev', from: number, to: number) {
    // Past 90° the turning page shows its back: the destination page landing.
    setPage(to);
    setFlipState({ dir, from, to, phase: 'B' });
    flipRot.value = dir === 'next' ? 90 : -90;
    flipRot.value = withTiming(0, { duration: FLIP_DURATION, easing: FLIP_EASING }, (finished) => {
      if (finished) runOnJS(finishFlip)(to);
    });
  }

  function flipTo(to: number) {
    if (to === page || flipState) return;
    const dir: 'next' | 'prev' = to > page ? 'next' : 'prev';
    const from = page;
    setFlipState({ dir, from, to, phase: 'A' });
    flipRot.value = 0;
    flipRot.value = withTiming(
      dir === 'next' ? -90 : 90,
      { duration: FLIP_DURATION, easing: FLIP_EASING },
      (finished) => {
        if (finished) runOnJS(startFlipPhaseB)(dir, from, to);
        else runOnJS(finishFlip)(to);
      },
    );
  }

  return { flipState, flipRot, flipTo };
}

/** A spread mid-turn: the static base with the turning page over it. */
function FlipStage({ pages, flip, rot }: { pages: PageState[]; flip: FlipState; rot: SharedValue<number> }) {
  const { spreadW, spreadH } = useContext(PageGeomContext);
  const size = { width: spreadW, height: spreadH };
  const side = (flip.dir === 'next') === (flip.phase === 'A') ? 'right' : 'left';
  return (
    <View style={size}>
      {/* Static base: the side being revealed already shows the destination
          spread; the other keeps the current one. */}
      <View style={[styles.spreadInner, size]}>
        <SpreadHalf pages={pages} page={flip.dir === 'next' ? flip.from : flip.to} side="left" />
        <SpreadHalf pages={pages} page={flip.dir === 'next' ? flip.to : flip.from} side="right" />
      </View>
      {/* The turning page, hinged at the spine */}
      <FlipPage side={side} rot={rot}>
        <SpreadHalf pages={pages} page={flip.phase === 'A' ? flip.from : flip.to} side={side} />
      </FlipPage>
    </View>
  );
}

// ─── SpreadView ───────────────────────────────────────────────────────────────

interface SpreadViewProps {
  pages: PageState[];
  activePage: number;
  selectedId: string | null;
  spreadScale: number;
  onCanvasTap: () => void;
  /** null clears the selection — tapping the selected item lets it go. */
  onSelect: (id: string | null) => void;
  onMoveEnd: (id: string, x: number, y: number) => void;
  /** x/y: the new centre, when a one-sided stretch moved it (shapes). */
  onResizeEnd: (id: string, w: number, h: number, fontSize?: number, x?: number, y?: number) => void;
  /** Text box measured itself: the height (and, for auto-width boxes, the width) it needs. */
  onTextFit: (id: string, fit: { w?: number; h?: number }) => void;
  onRotateEnd: (id: string, rotate: number) => void;
  onRequestEdit: (id: string) => void;
}

function SpreadView({
  pages,
  activePage,
  selectedId,
  spreadScale,
  onCanvasTap,
  onSelect,
  onMoveEnd,
  onResizeEnd,
  onTextFit,
  onRotateEnd,
  onRequestEdit,
}: SpreadViewProps) {
  const { spreadW, spreadH } = useContext(PageGeomContext);
  const isFirstPage = activePage === 1;
  const isLastPage = activePage === pages.length;
  const items = pages[activePage - 1]?.items ?? [];

  const pieceAt = (x: number, y: number) => {
    let top: PlacedItem | null = null;
    for (const it of items) {
      const rad = (it.rotate * Math.PI) / 180;
      const dx = x - it.x;
      const dy = y - it.y;
      const inside =
        Math.abs(dx * Math.cos(rad) + dy * Math.sin(rad)) <= it.w / 2 &&
        Math.abs(-dx * Math.sin(rad) + dy * Math.cos(rad)) <= it.h / 2;
      // Equal depths: the later piece is drawn on top.
      if (inside && (!top || it.z >= top.z)) top = it;
    }
    return top;
  };

  return (
    <View style={[styles.spreadInner, { width: spreadW, height: spreadH }]}>
      {/* Left page */}
      {isFirstPage ? (
        <LeatherCover side="left" />
      ) : (
        <PaperPage pageNo={activePage * 2 - 2} />
      )}
      {/* Spine shadow */}
      <View style={styles.spineShadow} />
      {/* Right page */}
      {isLastPage ? (
        <LeatherCover side="right" />
      ) : (
        <PaperPage pageNo={activePage * 2 - 1} />
      )}
      {/* Background tap-to-deselect — the lowest layer. It must NOT wrap the
          items: a parent Pressable's onPress can fire instead of (or race) a
          child's tap gesture, especially on web. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={onCanvasTap} />
      {/* Items layer — rendered after (above) the background as a sibling, so
          each item's own tap gesture wins; box-none lets clicks on empty
          space fall through to the deselect layer. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {items.map((item) => (
          <PlacedItemView
            key={item.id}
            item={item}
            isSelected={selectedId === item.id}
            spreadScale={spreadScale}
            onSelect={onSelect}
            onMoveEnd={onMoveEnd}
            onResizeEnd={onResizeEnd}
            onTextFit={onTextFit}
            onRotateEnd={onRotateEnd}
            onRequestEdit={onRequestEdit}
            pieceAt={pieceAt}
          />
        ))}
      </View>
    </View>
  );
}

// ─── JournalReader ────────────────────────────────────────────────────────────

/** Clear margin either side of the spread, where the arrows sit. */
const READER_RAIL = 60;
const READER_MAX_ZOOM = 3;
/** How long the arrows and page number stay before fading out. */
const READER_CONTROLS_MS = 3000;

/** The last spread with anything on it; reading stops there, not at the blanks. */
function lastFilledPage(pages: PageState[]): number {
  for (let i = pages.length; i > 1; i--) {
    if (pages[i - 1].items.length > 0) return i;
  }
  return 1;
}

/**
 * Read-only view of a journal: the spread, as large as it fits, and nothing
 * else. Swipe or tap either side to turn the page, pinch to look closer, tap
 * the middle to bring the arrows back. Nothing here can change a page.
 */
function JournalReader({
  pages,
  startPage,
  onClose,
}: {
  pages: PageState[];
  startPage: number;
  /** Called with the page that was open. */
  onClose: (page: number) => void;
}) {
  const { spreadW, spreadH } = useContext(PageGeomContext);
  const lastPage = lastFilledPage(pages);
  const isEmpty = pages.every((p) => p.items.length === 0);
  const [page, setPage] = useState(Math.min(startPage, lastPage));
  const { flipState, flipRot, flipTo } = usePageFlip(page, setPage);
  const [area, setArea] = useState<{ w: number; h: number } | null>(null);
  const areaW = area?.w ?? 0;
  const areaH = area?.h ?? 0;
  const scale = Math.max(
    0.2,
    Math.min((areaW - READER_RAIL * 2) / spreadW, (areaH - PHONE_GAP * 2) / spreadH),
  );

  // ── Controls: shown on arrival, then out of the way ───────────────────────
  const [controls, setControls] = useState(true);
  const controlsFade = useSharedValue(1);
  useEffect(() => {
    controlsFade.value = withTiming(controls ? 1 : 0, { duration: theme.motion.durBase });
    if (!controls) return;
    const t = setTimeout(() => setControls(false), READER_CONTROLS_MS);
    return () => clearTimeout(t);
  }, [controls, page]);
  const controlsStyle = useAnimatedStyle(() => ({ opacity: controlsFade.value }));
  // The way out never disappears completely.
  const closeStyle = useAnimatedStyle(() => ({ opacity: 0.35 + 0.65 * controlsFade.value }));

  // ── Zoom ──────────────────────────────────────────────────────────────────
  const zoom = useSharedValue(1);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const startZoom = useSharedValue(1);
  const startPanX = useSharedValue(0);
  const startPanY = useSharedValue(0);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: panX.value }, { translateY: panY.value }, { scale: zoom.value }],
  }));

  function turn(step: 1 | -1) {
    const to = page + step;
    if (to < 1 || to > lastPage || flipState) return;
    zoom.value = withTiming(1);
    panX.value = withTiming(0);
    panY.value = withTiming(0);
    flipTo(to);
  }

  // Declared before the gestures: worklets capture what they use when created.
  /** Keep a zoomed spread from being dragged off the screen. */
  function clampPan(v: number, size: number, areaSize: number) {
    'worklet';
    const max = Math.max(0, (size * scale * zoom.value - areaSize) / 2);
    return Math.max(-max, Math.min(max, v));
  }

  const swipe = Gesture.Pan()
    .maxPointers(1)
    .minDistance(10)
    .onBegin(() => {
      startPanX.value = panX.value;
      startPanY.value = panY.value;
    })
    .onUpdate((e) => {
      if (zoom.value <= 1) return;
      panX.value = clampPan(startPanX.value + e.translationX, spreadW, areaW);
      panY.value = clampPan(startPanY.value + e.translationY, spreadH, areaH);
    })
    .onEnd((e) => {
      if (zoom.value > 1) return;
      if (Math.abs(e.translationX) < 40 || Math.abs(e.translationX) < Math.abs(e.translationY)) return;
      runOnJS(turn)(e.translationX < 0 ? 1 : -1);
    });

  const pinch = Gesture.Pinch()
    .onStart((e) => {
      startZoom.value = zoom.value;
      startPanX.value = panX.value;
      startPanY.value = panY.value;
      focalX.value = e.focalX - areaW / 2;
      focalY.value = e.focalY - areaH / 2;
    })
    .onUpdate((e) => {
      const z = Math.max(1, Math.min(READER_MAX_ZOOM, startZoom.value * e.scale));
      const f = z / startZoom.value;
      zoom.value = z;
      // Keep whatever is between the fingers under them.
      panX.value = clampPan(
        e.focalX - areaW / 2 - (focalX.value - startPanX.value) * f, spreadW, areaW,
      );
      panY.value = clampPan(
        e.focalY - areaH / 2 - (focalY.value - startPanY.value) * f, spreadH, areaH,
      );
    })
    .onEnd(() => {
      // Almost back to full size: settle there, so swipes turn pages again.
      if (zoom.value >= 1.08) return;
      zoom.value = withTiming(1);
      panX.value = withTiming(0);
      panY.value = withTiming(0);
    });

  const tap = Gesture.Tap()
    .maxDistance(10)
    .runOnJS(true)
    .onEnd((e, success) => {
      if (!success) return;
      const atRest = zoom.value <= 1;
      if (atRest && e.x < areaW * 0.3 && page > 1) turn(-1);
      else if (atRest && e.x > areaW * 0.7 && page < lastPage) turn(1);
      else setControls((c) => !c);
    });

  return (
    <View
      style={styles.reader}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setArea({ w, h });
      }}
    >
      <View style={styles.readerStage} pointerEvents="none">
        {area && (
          <Animated.View style={zoomStyle}>
            <View style={{ width: spreadW * scale, height: spreadH * scale, alignItems: 'center', justifyContent: 'center' }}>
              <View style={[styles.spreadScaled, { width: spreadW, height: spreadH, transform: [{ scale }] }]}>
                {flipState ? (
                  <FlipStage pages={pages} flip={flipState} rot={flipRot} />
                ) : (
                  <SpreadView
                    pages={pages}
                    activePage={page}
                    selectedId={null}
                    spreadScale={scale}
                    onCanvasTap={noop}
                    onSelect={noop}
                    onMoveEnd={noop}
                    onResizeEnd={noop}
                    onTextFit={noop}
                    onRotateEnd={noop}
                    onRequestEdit={noop}
                  />
                )}
              </View>
            </View>
          </Animated.View>
        )}
      </View>

      {/* Touches land on this sheet over the page, never on the pieces, which
          still carry the editor's drag and pinch gestures. */}
      <GestureDetector gesture={Gesture.Simultaneous(pinch, swipe, tap)}>
        <View style={StyleSheet.absoluteFill} collapsable={false} />
      </GestureDetector>

      <Animated.View
        style={[StyleSheet.absoluteFill, controlsStyle]}
        pointerEvents={controls ? 'box-none' : 'none'}
      >
        {page > 1 && (
          <Pressable
            style={[styles.phoneBtn, styles.readerArrow, { left: 8 }]}
            onPress={() => turn(-1)}
            accessibilityLabel="Previous page"
          >
            <Feather name="chevron-left" size={24} color={theme.color.fg2} />
          </Pressable>
        )}
        {page < lastPage && (
          <Pressable
            style={[styles.phoneBtn, styles.readerArrow, { right: 8 }]}
            onPress={() => turn(1)}
            accessibilityLabel="Next page"
          >
            <Feather name="chevron-right" size={24} color={theme.color.fg2} />
          </Pressable>
        )}
        <View style={styles.readerCount} pointerEvents="none">
          <Text style={styles.phonePageNum}>{page}</Text>
          <Text style={styles.phonePageOf}>of {lastPage}</Text>
        </View>
      </Animated.View>

      {isEmpty && (
        <View style={styles.readerEmpty} pointerEvents="none">
          <Text style={styles.readerEmptyText}>Nothing in this journal yet</Text>
        </View>
      )}

      <Animated.View style={[styles.readerClose, closeStyle]}>
        <Pressable
          style={styles.phoneBtn}
          onPress={() => onClose(page)}
          hitSlop={8}
          accessibilityLabel="Stop reading"
        >
          <Feather name="x" size={20} color={theme.color.fg1} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

// ─── TextEditorModal ──────────────────────────────────────────────────────────

type TextPatch = Partial<
  Pick<PlacedItem, 'text' | 'fontKey' | 'color' | 'align' | 'bold' | 'italic' | 'underline' | 'fontSize'>
>;

interface TextEditorModalProps {
  /** Phone: fill the editor, words on the left and styling on the right. */
  full?: boolean;
  item: PlacedItem;
  onChange: (patch: TextPatch) => void;
  /** Switch between a line (width follows the words) and a wrapping paragraph. */
  onParagraph: (paragraph: boolean) => void;
  onClose: () => void;
}

function TextEditorModal({ item, onChange, onParagraph, onClose, full }: TextEditorModalProps) {
  const [text, setText] = useState(item.text ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const { pageW, spreadH } = useContext(PageGeomContext);
  const insets = useSafeAreaInsets();
  const fontKey = item.fontKey ?? JOURNAL_FONTS[0].key;
  const color = item.color ?? theme.palette.charcoal;
  const align = item.align ?? 'center';
  const { width: winW } = useWindowDimensions();
  /** Room for the words and the styling side by side. */
  const sideBySide = full || winW >= 900;
  const paragraph = !item.autoWidth;
  const fontSize = Math.round(textFontSize(item));
  const stepSize = (dir: 1 | -1) => {
    const step = fontSize + dir > 40 ? 4 : fontSize + dir > 24 ? 2 : 1;
    onChange({ fontSize: Math.max(TEXT_MIN_FONT, Math.min(TEXT_MAX_FONT, fontSize + dir * step)) });
  };
  const fitHint = !paragraph && item.w > pageW
    ? 'This line is wider than a page. Choose Paragraph and it will wrap for you.'
    : paragraph && item.h > spreadH - PARA_MARGIN
      ? 'This entry is taller than the page. Make the text smaller, or carry on in a second box.'
      : null;

  const input = (
        <TextInput
          style={[
            styles.textModalInput,
            sideBySide ? styles.textInputSide : styles.textInputStacked,
            full && styles.textInputPhone,
            {
              fontFamily: familyForFontKey(fontKey),
              color,
              textAlign: align,
              fontWeight: item.bold ? '700' : 'normal',
              fontStyle: item.italic ? 'italic' : 'normal',
              textDecorationLine: item.underline ? 'underline' : 'none',
            },
          ]}
          value={text}
          onChangeText={(t) => {
            setText(t);
            onChange({ text: t });
          }}
          placeholder="Type your words…"
          placeholderTextColor={theme.color.fg4}
          multiline
          autoFocus
        />
  );

  const controls = (
    <>
        {/* Style + alignment + size — one compact row of controls */}
        <View style={styles.textCtrlRow}>
          {/* Bold / italic / underline removed — the journalling faces carry
              their own character and the toggles fought with them. The item
              fields stay so text saved with them still renders as written. */}
          <View style={styles.textCtrlGroup}>
            {(['left', 'center', 'right'] as const).map((a) => (
              <Pressable
                key={a}
                style={[styles.textCtrlBtn, align === a && styles.textCtrlBtnActive]}
                onPress={() => onChange({ align: a })}
                hitSlop={4}
              >
                <Feather
                  name={a === 'left' ? 'align-left' : a === 'center' ? 'align-center' : 'align-right'}
                  size={15}
                  color={align === a ? theme.palette.cream : theme.color.fg1}
                />
              </Pressable>
            ))}
          </View>
          <View style={styles.textCtrlGroup}>
            <Pressable style={styles.textCtrlBtn} onPress={() => stepSize(-1)} hitSlop={4} accessibilityLabel="Smaller text">
              <Feather name="minus" size={15} color={theme.color.fg1} />
            </Pressable>
            <Text style={styles.textSizeValue}>{fontSize}</Text>
            <Pressable style={styles.textCtrlBtn} onPress={() => stepSize(1)} hitSlop={4} accessibilityLabel="Larger text">
              <Feather name="plus" size={15} color={theme.color.fg1} />
            </Pressable>
          </View>
        </View>

        {/* Line or paragraph: whether the words wrap */}
        <View style={styles.textCtrlGroup}>
          {[false, true].map((p) => (
            <Pressable
              key={String(p)}
              style={[styles.textModeBtn, paragraph === p && styles.textCtrlBtnActive]}
              onPress={() => paragraph !== p && onParagraph(p)}
              accessibilityState={{ selected: paragraph === p }}
            >
              <Text style={[styles.textModeLabel, paragraph === p && styles.textCtrlGlyphActive]}>
                {p ? 'Paragraph' : 'Single line'}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={[styles.textSizeHint, fitHint && styles.textFitHint]}>
          {fitHint ??
            (paragraph
              ? 'Words wrap inside the box. Drag its side handles on the page to make it wider or narrower.'
              : 'Press return to start a new line. For a longer entry, choose Paragraph.')}
        </Text>

        {/* Font picker */}
        <Text style={styles.textModalLabel}>FONT</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fontRow}>
          {JOURNAL_FONTS.map((f) => {
            const active = f.key === fontKey;
            return (
              <Pressable
                key={f.key}
                style={[styles.fontChip, active && styles.fontChipActive]}
                onPress={() => onChange({ fontKey: f.key })}
              >
                <Text style={[styles.fontChipSample, { fontFamily: f.family }]} numberOfLines={1}>
                  Ag
                </Text>
                <Text style={[styles.fontChipLabel, active && styles.fontChipLabelActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Colour picker */}
        <Text style={styles.textModalLabel}>COLOUR</Text>
        <View style={styles.colorRow}>
          {TEXT_COLORS.map((c) => {
            const active = c === color;
            return (
              <Pressable
                key={c}
                style={[
                  styles.colorSwatch,
                  { backgroundColor: c },
                  c === theme.palette.cream && styles.colorSwatchLight,
                  active && styles.colorSwatchActive,
                ]}
                onPress={() => onChange({ color: c })}
              />
            );
          })}
          {/* Custom colour — full picker (wheel + hex/RGB) */}
          <Pressable onPress={() => setPickerOpen(true)}>
            <LinearGradient
              colors={['#ff0000', '#ffd400', '#00c853', '#00b8d4', '#2962ff', '#d500f9']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[
                styles.colorSwatch,
                styles.customSwatch,
                !(TEXT_COLORS as readonly string[]).includes(color) && styles.colorSwatchActive,
              ]}
            >
              <Feather name="plus" size={15} color="#fff" />
            </LinearGradient>
          </Pressable>
        </View>

    </>
  );

  return (
    <View style={styles.textModalScrim}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        pointerEvents="box-none"
        style={
          full
            ? [
                styles.textFullCard,
                {
                  paddingLeft: insets.left + 24,
                  paddingRight: insets.right + 24,
                  paddingTop: insets.top + 14,
                  paddingBottom: insets.bottom + 14,
                },
              ]
            : [styles.textModalAvoid, { paddingTop: insets.top + 12 }]
        }
      >
        <View style={full ? styles.textFullInner : [styles.textModalCard, sideBySide && styles.textModalCardWide]}>
          <View style={styles.templateHeader}>
            <Text style={styles.textModalTitle}>Write something</Text>
            <Pressable style={styles.fullDone} onPress={onClose} hitSlop={8} accessibilityLabel="Done">
              <Text style={styles.fullDoneText}>Done</Text>
              <Feather name="x" size={18} color={theme.palette.cream} />
            </Pressable>
          </View>
          <View style={[sideBySide ? styles.textBodySide : styles.textBodyStacked, full && { flex: 1 }]}>
            {input}
            <ScrollView
              style={sideBySide ? styles.textFullSide : styles.textStackedControls}
              contentContainerStyle={{ gap: 10 }}
              keyboardShouldPersistTaps="handled"
            >
              {controls}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>

      <ColorPickerModal
        visible={pickerOpen}
        value={color}
        onChange={(hex) => onChange({ color: hex })}
        onClose={() => setPickerOpen(false)}
        presets={TEXT_COLORS}
      />
    </View>
  );
}

// ─── DoodleCanvas ─────────────────────────────────────────────────────────────

/**
 * Full-canvas capture layer while the pen tool is active. Points arrive in
 * container (zoomed) coordinates and are divided by spreadScale on commit so
 * strokes land in spread coordinates regardless of zoom.
 */
function DoodleCanvas({
  spreadScale,
  color,
  width,
  brush,
  onStroke,
}: {
  spreadScale: number;
  color: string;
  width: number;
  brush: string;
  onStroke: (points: { x: number; y: number }[]) => void;
}) {
  const [livePoints, setLivePoints] = useState<{ x: number; y: number }[]>([]);
  const pointsRef = useRef<{ x: number; y: number }[]>([]);

  const addPoint = (x: number, y: number) => {
    pointsRef.current = [...pointsRef.current, { x, y }];
    setLivePoints(pointsRef.current);
  };

  const commit = () => {
    const pts = pointsRef.current;
    pointsRef.current = [];
    setLivePoints([]);
    if (pts.length > 1) {
      onStroke(pts.map((p) => ({ x: p.x / spreadScale, y: p.y / spreadScale })));
    }
  };

  const pan = Gesture.Pan()
    .minDistance(0)
    .runOnJS(true)
    .onBegin((e) => {
      pointsRef.current = [{ x: e.x, y: e.y }];
      setLivePoints(pointsRef.current);
    })
    .onUpdate((e) => {
      addPoint(e.x, e.y);
    })
    .onEnd(() => {
      commit();
    })
    .onFinalize(() => {
      commit();
    });

  return (
    <GestureDetector gesture={pan}>
      <View style={StyleSheet.absoluteFill}>
        {livePoints.length > 1 && (
          <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
            <BrushStroke
              points={livePoints}
              color={color}
              width={width * spreadScale}
              brush={brush}
            />
          </Svg>
        )}
      </View>
    </GestureDetector>
  );
}

// ─── DeliveryOverlay ──────────────────────────────────────────────────────────

/**
 * The "your order has arrived" ritual: a parcel pops in, shakes, then bursts
 * open as the purchased pieces drift up — before the editor zooms the buyer to
 * the item drawer. Reuses the spread's reanimated stack.
 */
function DeliveryOverlay({ items, onDone }: { items: ShopItem[]; onDone: () => void }) {
  const scrim = useSharedValue(0);
  const boxScale = useSharedValue(0.6);
  const boxRot = useSharedValue(0);
  const boxOpacity = useSharedValue(0);
  const reveal = useSharedValue(0);
  const done = useRef(false);

  function finish() {
    if (done.current) return;
    done.current = true;
    onDone();
  }

  useEffect(() => {
    scrim.value = withTiming(1, { duration: 280 });
    boxOpacity.value = withTiming(1, { duration: 280 });
    boxScale.value = withTiming(1, { duration: 360, easing: FLIP_EASING });
    // Shake the parcel after it pops in.
    boxRot.value = withDelay(
      420,
      withRepeat(
        withSequence(
          withTiming(-5, { duration: 90 }),
          withTiming(5, { duration: 90 }),
        ),
        6,
        true,
      ),
    );
    // Burst open: the box lifts away as the contents drift up.
    const tOpen = setTimeout(() => {
      boxScale.value = withTiming(1.5, { duration: 440, easing: FLIP_EASING });
      boxOpacity.value = withTiming(0, { duration: 440 });
      reveal.value = withTiming(1, { duration: 520, easing: FLIP_EASING });
    }, 1600);
    // Zoom on to the drawer.
    const tDone = setTimeout(finish, 3300);
    return () => {
      clearTimeout(tOpen);
      clearTimeout(tDone);
    };
  }, []);

  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.value }));
  const boxStyle = useAnimatedStyle(() => ({
    opacity: boxOpacity.value,
    transform: [{ scale: boxScale.value }, { rotate: `${boxRot.value}deg` }],
  }));
  const revealStyle = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: (1 - reveal.value) * 28 }],
  }));

  return (
    <Pressable style={styles.deliveryScrimWrap} onPress={finish}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.deliveryBackdrop, scrimStyle]} />

      {/* Revealed contents */}
      <Animated.View style={[styles.deliveryReveal, revealStyle]} pointerEvents="none">
        <Text style={styles.deliveryEyebrow}>YOUR ORDER HAS ARRIVED</Text>
        <Text style={styles.deliveryTitle}>
          {items.length === 1 ? items[0].name : `${items.length} new pieces`}
        </Text>
        <View style={styles.deliveryItemRow}>
          {items.slice(0, 4).map((it) => {
            const tone = SHOP_TONES[it.tone as keyof typeof SHOP_TONES] ?? SHOP_TONES.sage;
            return (
              <View key={it.id} style={styles.deliveryTile}>
                <View
                  style={[
                    styles.deliveryTileArt,
                    { backgroundColor: it.flowerAsset ? theme.palette.cream : tone.bg },
                  ]}
                >
                  {it.flowerAsset ? (
                    <Image source={thumbSource(it.flowerAsset) as any} style={styles.deliveryTileImg} resizeMode="contain" />
                  ) : (
                    <Feather name={it.glyph as any} size={30} color={tone.accent} />
                  )}
                </View>
                <Text style={styles.deliveryTileLabel} numberOfLines={1}>{it.name}</Text>
              </View>
            );
          })}
        </View>
        <Text style={styles.deliverySub}>Added to your collection — nothing ever expires.</Text>
      </Animated.View>

      {/* The parcel */}
      <Animated.View style={[styles.deliveryBox, boxStyle]} pointerEvents="none">
        <View style={styles.deliveryBoxLid} />
        <View style={styles.deliveryBoxStringV} />
        <View style={styles.deliveryBoxStringH} />
        <View style={styles.deliveryBoxStamp}>
          <Text style={styles.deliveryBoxStampText}>P&P</Text>
        </View>
      </Animated.View>
    </Pressable>
  );
}

// ─── Export mark ──────────────────────────────────────────────────────────────

/**
 * "made with Paper & Petals" — drawn into the spread only while it is being
 * captured for export, so it never shows while editing. Bottom-right of the
 * right-hand page, on a soft cream pill so it reads on dark papers too.
 */
function ExportMark() {
  return (
    <View style={styles.exportMark} pointerEvents="none">
      <Text style={styles.exportMarkMadeWith}>made with</Text>
      <View style={styles.exportMarkRow}>
        <Text style={styles.exportMarkWord}>Paper</Text>
        <Text style={styles.exportMarkAmp}>&</Text>
        <Text style={styles.exportMarkWord}>Petals</Text>
      </View>
    </View>
  );
}

// ─── Main EditorScreen ────────────────────────────────────────────────────────

export default function EditorScreen() {
  const router = useRouter();
  // `mode=read` opens straight into the reader (the home shelf's Read button).
  const { id: journalId, mode } = useLocalSearchParams<{ id: string; mode?: string }>();
  const openedToRead = mode === 'read';
  const [reading, setReading] = useState(openedToRead);
  const journal = useAppStore((s) => s.journals.find((j) => j.id === journalId));
  const geom = pageGeom(journal?.pageSize);
  const { pageW, spreadW, spreadH } = geom;
  const renameJournal = useAppStore((s) => s.renameJournal);
  const shopItems = useAppStore((s) => s.shopItems);
  const setShopItems = useAppStore((s) => s.setShopItems);
  const setCollections = useAppStore((s) => s.setCollections);
  const pendingDelivery = useAppStore((s) => s.pendingDelivery);
  const clearPendingDelivery = useAppStore((s) => s.clearPendingDelivery);
  const noteRecentItem = useAppStore((s) => s.noteRecentItem);
  const addUpload = useAppStore((s) => s.addUpload);
  const hasStudio = useAppStore((s) => s.hasStudio);
  /** True only while a spread is being captured with the export mark. */
  const [showExportMark, setShowExportMark] = useState(false);

  const { width: screenW, height: screenH } = useWindowDimensions();

  useEffect(() => {
    screen('Editor', { journalId });
  }, [journalId]);

  // First-run tips — shown once, then remembered.
  useEffect(() => {
    hasSeenEditorTips().then((seen) => {
      if (!seen) setShowTips(true);
    });
  }, []);

  function dismissTips() {
    setShowTips(false);
    markEditorTipsSeen();
  }

  // Refresh live Sanity catalogue on mount (same as shop screen). Keep the
  // static fallback when a half is empty so the offline drawer stays usable.
  useEffect(() => {
    fetchCatalogue().then(({ items, collections, ok }) => {
      // Only trust the live catalogue when the backend answered, so an
      // unreachable Sanity keeps the offline drawer usable.
      if (!ok) return;
      setShopItems(items);
      setCollections(collections);
    });
  }, []);

  // ── Core state ───────────────────────────────────────────────────────────
  const [pages, setPages] = useState<PageState[]>(() =>
    Array.from({ length: 8 }, () => ({ items: [] })),
  );
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // Leaving the journal (back button or swipe) is when the push and review
  // prompts may be shown; see engagement.ts.
  useEffect(() => {
    return () => {
      onJournalClosed(pagesRef.current.reduce((n, p) => n + p.items.length, 0));
    };
  }, []);
  const [activePage, setActivePage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1.0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** Pieces placed since the drawer opened: counts by item or upload id. */
  const [drawerAdded, setDrawerAdded] = useState<Record<string, number>>({});
  const drawerAddedTotal = Object.values(drawerAdded).reduce((n, c) => n + c, 0);
  /** Where those pieces landed, so the next one can find some space. */
  const drawerSpots = useRef<{ x: number; y: number }[]>([]);
  const [drawerCat, setDrawerCat] = useState('papers');
  const [drawerQuery, setDrawerQuery] = useState('');
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [layerPanelOpen, setLayerPanelOpen] = useState(false);
  const [clipboard, setClipboard] = useState<PlacedItem | null>(null);
  const [textEditorId, setTextEditorId] = useState<string | null>(null);
  /** Something changed since the text editor opened, so closing it is an undo step. */
  const textEdited = useRef(false);
  const [tornPickerId, setTornPickerId] = useState<string | null>(null);
  const [cropEditId, setCropEditId] = useState<string | null>(null);
  const [penMode, setPenMode] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [shapePickerOpen, setShapePickerOpen] = useState(false);
  const [shapeColor, setShapeColor] = useState<string>(theme.palette.terracotta);
  const [shapeColorPickerOpen, setShapeColorPickerOpen] = useState(false);
  /** Id of a shape whose colour is being edited via the toolbar pencil. */
  const [colorEditId, setColorEditId] = useState<string | null>(null);
  const [showTips, setShowTips] = useState(false);
  // What the first-run tour points at (measured, not guessed).
  const tourRefs: TourRefs = {
    fab: useRef<View>(null),
    firstTool: useRef<View>(null),
    lastTool: useRef<View>(null),
    strip: useRef<View>(null),
    name: useRef<View>(null),
    topRight: useRef<View>(null),
  };
  // On iPhone a spread is far too small upright, so the editor turns the phone
  // sideways and lets go again on the way out. iPad keeps every orientation.
  useEffect(() => {
    if (Platform.OS !== 'ios' || Platform.isPad) return;
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    return () => {
      ScreenOrientation.unlockAsync().catch(() => {});
    };
  }, []);
  const [showSoundPanel, setShowSoundPanel] = useState(false);
  /** A soundscape is playing — the top-bar button stays lit while it does. */
  const [soundPlaying, setSoundPlaying] = useState(false);
  const [penColor, setPenColor] = useState<string>(theme.palette.charcoal);
  const [penColorPickerOpen, setPenColorPickerOpen] = useState(false);
  const [penWidth, setPenWidth] = useState(4);
  /** Set when a text refit changed `pages`, so the save uses the merged result. */
  const fitDirty = useRef(false);
  const penTrackW = useRef(0);
  const penTrackX = useRef(0);
  const penSizeFromX = useCallback((x: number) => {
    const w = penTrackW.current || 1;
    const t = Math.max(0, Math.min(1, x / w));
    setPenWidth(Math.round(PEN_MIN + t * (PEN_MAX - PEN_MIN)));
  }, []);
  const penSizePan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => penSizeFromX(e.nativeEvent.locationX),
        onPanResponderMove: (e, g) => penSizeFromX(g.x0 - penTrackX.current + g.dx),
        onPanResponderTerminationRequest: () => false,
      }),
    [penSizeFromX],
  );
  const penBrush = 'fine'; // fineliner only — other BRUSHES remain for legacy doodles
  const spreadShotRef = useRef<View>(null);
  const [history, setHistory] = useState<PageState[][]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [journalName, setJournalName] = useState(journal?.name ?? 'My Journal');
  const [editingName, setEditingName] = useState(false);

  // ── Layout ────────────────────────────────────────────────────────────────
  const canvasW = screenW - 80;
  const canvasH = screenH - 64;
  // A phone on its side (short screen): no top bar or page strip — everything
  // folds into floating buttons and the spread takes the whole height. It is
  // sized from the measured canvas, which already excludes the notch/home bar.
  const phoneLayout = screenH < 500;
  const [areaBox, setAreaBox] = useState<{ w: number; h: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pagePickerOpen, setPagePickerOpen] = useState(false);
  // iPad is sized from the measured canvas too. It used to be sized from the
  // whole screen less a guess for the chrome, which in landscape on most iPads
  // made the spread taller than the area it scrolls in (by 10-20pt), so the
  // canvas scroll view had something to scroll and the page could shift under
  // a drag. CANVAS_PAD matches canvasScrollHContent's padding.
  const baseScale = areaBox
    ? phoneLayout
      ? Math.max(
          0.2,
          Math.min((areaBox.w - PHONE_RAIL * 2) / spreadW, (areaBox.h - PHONE_GAP * 2) / spreadH),
        )
      : Math.max(
          0.2,
          Math.min(
            (areaBox.w - CANVAS_PAD * 2) / spreadW,
            (areaBox.h - CANVAS_PAD * 2) / spreadH,
          ) * 0.96,
        )
    : Math.min(canvasW / spreadW, canvasH / spreadH) * 0.9;
  const spreadScale = baseScale * zoom;

  // ── Page flip animation ───────────────────────────────────────────────────
  const { flipState, flipRot, flipTo } = usePageFlip(activePage, setActivePage);

  // ── Drawer animation ──────────────────────────────────────────────────────
  const drawerX = useSharedValue(420);
  const drawerAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: drawerX.value }],
  }));

  // Where the closed drawer waits: just off the right edge. On a phone the
  // drawer is the full width, so that is the screen width.
  const drawerOff = phoneLayout ? screenW + 40 : 420;
  const insets = useSafeAreaInsets();
  /** Full-screen phone panels: keep their contents clear of the notch and home bar. */
  const safePad = {
    paddingLeft: insets.left + 24,
    paddingRight: insets.right + 24,
    paddingTop: insets.top + 14,
    paddingBottom: insets.bottom + 14,
  };
  useEffect(() => {
    // The editor turns the phone sideways after opening, so the width changes
    // under a closed drawer — keep it out of sight.
    if (!drawerOpen) drawerX.value = drawerOff;
  }, [drawerOff]);

  const toggleDrawer = (open: boolean) => {
    // Picking up any other tool puts the pen down, so nobody has to find the
    // pen button again to get out of drawing mode.
    if (open) {
      setPenMode(false);
      setDrawerAdded({});
      drawerSpots.current = [];
    }
    setDrawerOpen(open);
    drawerX.value = withTiming(open ? 0 : drawerOff, { duration: 320, easing: Easing.bezier(0.32, 0.72, 0.32, 1) });
  };

  // ── Load + save ─────────────────────────────────────────────────────────────
  const saveTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Saves are blocked until the journal's saved spreads have loaded, so a fast
  // first edit can never overwrite stored work with the blank starter pages.
  const loadedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    // Seed the blank starter book and allow saving. Runs immediately when the
    // backend isn't configured, and as the fallback if the load errors/rejects.
    const seedBlank = () => {
      if (cancelled) return;
      setHistory((h) => (h.length === 0 ? [pagesRef.current] : h));
      setHistoryIdx((i) => (i < 0 ? 0 : i));
      loadedRef.current = true;
    };

    const adopt = (saved: PageState[]) => {
      if (cancelled) return;
      // Washi tape strips were retired; drop any a journal still holds rather
      // than render a kind the editor no longer knows.
      const loaded = saved.map((p) => ({
        ...p,
        items: p.items.filter((it) => (it.kind as string) !== 'tape'),
      }));
      setPages(loaded);
      setHistory([loaded]);
      setHistoryIdx(0);
      loadedRef.current = true;
    };

    (async () => {
      // Local-first: the device copy is authoritative and loads instantly,
      // offline. Once a journal has a local copy, that wins on this device.
      const local = await loadLocalSpreads<PageState>(journalId);
      if (cancelled) return;
      if (local && local.length > 0) {
        adopt(local);
        return;
      }

      // No local copy yet: start a fresh book. There is no cloud copy to restore
      // from — journals live on the device until accounts exist, because a
      // journal id is only unique per device and can't address anyone's data.
      seedBlank();
    })();
    return () => {
      cancelled = true;
    };
  }, [journalId]);

  // A refit changes `pages` through a functional update, so the save has to
  // run off the committed value rather than whatever the handler could see.
  useEffect(() => {
    if (!fitDirty.current) return;
    fitDirty.current = false;
    scheduleSave(pages);
  }, [pages]);

  function scheduleSave(pgs: PageState[]) {
    if (!loadedRef.current) return;
    if (pgs.some((p) => p.items.length > 0)) logFirstPage();
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    saveTimeout.current = setTimeout(() => {
      saveLocalSpreads(journalId, pgs);
    }, 1200);
  }

  // ── History helpers ───────────────────────────────────────────────────────
  function pushHistory(newPages: PageState[]) {
    // Straight away, not on the next render: a pinch with a twist ends as two
    // commits in a row (size, then angle), and the second has to build on the
    // first or the new size is thrown away.
    pagesRef.current = newPages;
    setHistory((prevHistory) => {
      const trimmed = prevHistory.slice(0, historyIdx + 1);
      const next = [...trimmed, newPages].slice(-60);
      setHistoryIdx(next.length - 1);
      return next;
    });
    setPages(newPages);
  }

  function undo() {
    if (historyIdx <= 0) return;
    const idx = historyIdx - 1;
    setHistoryIdx(idx);
    setPages(history[idx]);
    scheduleSave(history[idx]);
  }

  function redo() {
    if (historyIdx >= history.length - 1) return;
    const idx = historyIdx + 1;
    setHistoryIdx(idx);
    setPages(history[idx]);
    scheduleSave(history[idx]);
  }

  // ── Item placement ────────────────────────────────────────────────────────
  /**
   * Where the next piece from the drawer lands. The first goes to its usual
   * spot. The drawer stays open for more, and those would pile up on it, so
   * each later one takes the roomiest of a few random places on the same page.
   */
  function nextDrawerSpot(first: { x: number; y: number }) {
    const taken = drawerSpots.current;
    let best = first;
    if (taken.length > 0) {
      let bestGap = -1;
      for (let n = 0; n < 16; n++) {
        const x = pageW * (0.2 + Math.random() * 0.62);
        const y = spreadH * (0.18 + Math.random() * 0.64);
        const gap = Math.min(...taken.map((t) => Math.hypot(t.x - x, t.y - y)));
        if (gap > bestGap) {
          bestGap = gap;
          best = { x, y };
        }
      }
    }
    drawerSpots.current = [...taken, best];
    return best;
  }

  /** Count a placed piece, so the drawer can show it went on the page. */
  function noteDrawerAdded(id: string) {
    setDrawerAdded((cur) => ({ ...cur, [id]: (cur[id] ?? 0) + 1 }));
  }

  function placeItem(shopItem: { id: string; glyph: string; tone: string; flowerAsset?: number | { uri: string } }) {
    const currentItems = pages[activePage - 1].items;
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);

    const newItem: PlacedItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      itemId: shopItem.id,
      glyph: shopItem.glyph,
      tone: shopItem.tone,
      flowerAsset: shopItem.flowerAsset,
      ...nextDrawerSpot({
        x: pageW * 0.7 + (Math.random() - 0.5) * pageW * 0.4,
        y: spreadH * 0.3 + Math.random() * spreadH * 0.4,
      }),
      w: DEFAULT_ITEM_SIZE,
      h: DEFAULT_ITEM_SIZE,
      rotate: 0,
      z: maxZ + 1,
    };

    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    setSelectedId(newItem.id);
    noteRecentItem(shopItem.id);
    noteDrawerAdded(shopItem.id);
    track('item_placed', { category: drawerCat });
  }

  // ── Item handlers ─────────────────────────────────────────────────────────
  function handleMoveEnd(id: string, x: number, y: number) {
    const newPages = pagesRef.current.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, x, y } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleResizeEnd(id: string, w: number, h: number, fontSize?: number, x?: number, y?: number) {
    const newPages = pagesRef.current.map((p, i) =>
      i === activePage - 1
        ? {
            ...p,
            items: p.items.map((it) =>
              it.id === id
                ? {
                    ...it,
                    w,
                    h,
                    ...(fontSize ? { fontSize } : {}),
                    ...(x !== undefined && y !== undefined ? { x, y } : {}),
                    // A side stretch sets where text wraps: it's a paragraph now.
                    ...(it.kind === 'text' && x !== undefined ? { autoWidth: false } : {}),
                  }
                : it,
            ),
          }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  /**
   * A text box reporting the size it needs. This is derived layout, not an
   * edit the user made, so it saves but never adds an undo step — otherwise
   * simply opening a journal would fill the history with refits.
   *
   * A width change keeps the text's anchored edge still (left-aligned text
   * grows to the right, right-aligned to the left, centred both ways), the way
   * a line grows on paper. A paragraph's top edge stays still, so it grows
   * down the page; while it is being written it also slides up rather than run
   * off the bottom.
   */
  function handleTextFit(id: string, fit: { w?: number; h?: number }) {
    // Functional update: several text boxes can report at once (opening a
    // journal measures them all), and a stale closure would let the last one
    // wipe out the others' fits.
    setPages((prev) => {
      const pageIdx = activePage - 1;
      const current = prev[pageIdx]?.items.find((it) => it.id === id);
      if (!current) return prev;
      const next = { ...current };
      if (fit.h != null && Math.abs(current.h - fit.h) >= 1) {
        next.h = fit.h;
        // Boxes from before fontSize existed derive it from their height. Pin it
        // on the first fit, or wrapped text feeds its own height and balloons.
        next.fontSize = textFontSize(current);
        if (current.autoWidth === false) {
          const rad = (current.rotate * Math.PI) / 180;
          const grow = (fit.h - current.h) / 2;
          next.x = current.x - grow * Math.sin(rad);
          next.y = current.y + grow * Math.cos(rad);
          if (id === textEditorId && Math.abs(current.rotate) < 1) {
            const lowest = spreadH - PARA_MARGIN - fit.h / 2;
            const highest = PARA_MARGIN + fit.h / 2;
            if (next.y > lowest) next.y = Math.max(lowest, highest);
          }
        }
      }
      if (fit.w != null && Math.abs(current.w - fit.w) >= 1) {
        const w = fit.w;
        const oldL = current.x - current.w / 2;
        const oldR = current.x + current.w / 2;
        const align = current.align ?? 'center';
        next.w = w;
        next.x = align === 'left' ? oldL + w / 2 : align === 'right' ? oldR - w / 2 : current.x;
      }
      if (next.w === current.w && next.h === current.h) return prev;
      fitDirty.current = true;
      return prev.map((p, i) =>
        i === pageIdx
          ? { ...p, items: p.items.map((it) => (it.id === id ? next : it)) }
          : p,
      );
    });
  }

  function handleRotateEnd(id: string, rotate: number) {
    const newPages = pagesRef.current.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, rotate } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleBringForward(id: string) {
    const pageItems = pages[activePage - 1].items;
    const item = pageItems.find((it) => it.id === id);
    if (!item) return;
    const above = pageItems.filter((it) => it.z > item.z).sort((a, b) => a.z - b.z)[0];
    if (!above) return;
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? {
            ...p,
            items: p.items.map((it) =>
              it.id === id ? { ...it, z: above.z } : it.id === above.id ? { ...it, z: item.z } : it,
            ),
          }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleSendBack(id: string) {
    const pageItems = pages[activePage - 1].items;
    const item = pageItems.find((it) => it.id === id);
    if (!item) return;
    const below = pageItems.filter((it) => it.z < item.z).sort((a, b) => b.z - a.z)[0];
    if (!below) return;
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? {
            ...p,
            items: p.items.map((it) =>
              it.id === id ? { ...it, z: below.z } : it.id === below.id ? { ...it, z: item.z } : it,
            ),
          }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  /**
   * Apply a whole new stacking order. `orderedIds` is TOP-FIRST, as the layers
   * panel shows it; z is reassigned so the last entry sits at the bottom.
   */
  function reorderLayers(orderedIds: string[]) {
    const pageItems = pages[activePage - 1].items;
    const zPool = pageItems.map((it) => it.z).sort((a, b) => a - b);
    const zFor = new Map<string, number>();
    orderedIds.forEach((id, i) => {
      // top-first list ↔ highest z first
      zFor.set(id, zPool[zPool.length - 1 - i] ?? i);
    });
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (zFor.has(it.id) ? { ...it, z: zFor.get(it.id)! } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleDeleteSelected() {
    if (!selectedId) return;
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: p.items.filter((it) => it.id !== selectedId) } : p,
    );
    setSelectedId(null);
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  // ── Copy / paste ──────────────────────────────────────────────────────────
  function copySelected() {
    const item = pages[activePage - 1]?.items.find((it) => it.id === selectedId);
    if (item) setClipboard(item);
  }

  function pasteClipboard() {
    if (!clipboard) return;
    setPenMode(false);
    const currentItems = pages[activePage - 1]?.items ?? [];
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
    const pasted: PlacedItem = {
      ...clipboard,
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      x: Math.min(clipboard.x + 24, spreadW - MIN_VIS),
      y: Math.min(clipboard.y + 24, spreadH - MIN_VIS),
      z: maxZ + 1,
    };
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, pasted] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    setSelectedId(pasted.id);
  }

  // Keyboard shortcuts (web only)
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === 'c') { e.preventDefault(); copySelected(); }
      if (e.key === 'v') { e.preventDefault(); pasteClipboard(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, clipboard, pages, activePage]);

  // ── Text tool ─────────────────────────────────────────────────────────────
  function addText() {
    setPenMode(false);
    const currentItems = pages[activePage - 1].items;
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
    const newItem: PlacedItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      itemId: 'text',
      kind: 'text',
      glyph: 'type',
      tone: 'sage',
      text: '',
      fontKey: JOURNAL_FONTS[0].key,
      color: theme.palette.charcoal,
      x: pageW * 0.7 + (Math.random() - 0.5) * pageW * 0.3,
      y: spreadH * 0.4 + Math.random() * spreadH * 0.2,
      w: NEW_TEXT_W,
      h: NEW_TEXT_H,
      fontSize: NEW_TEXT_FONT,
      autoWidth: true,
      rotate: 0,
      z: maxZ + 1,
    };
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
    );
    // The undo step is recorded when the editor closes, with the words in it.
    setPages(newPages);
    setSelectedId(newItem.id);
    openTextEditor(newItem.id);
    track('text_added');
  }

  // Typing updates the page live but records ONE undo step, when the editor
  // closes. A step per letter would push everything else out of the history
  // partway through a long entry.
  function openTextEditor(id: string) {
    textEdited.current = false;
    setTextEditorId(id);
  }

  function updateTextItem(id: string, patch: Partial<PlacedItem>) {
    textEdited.current = true;
    fitDirty.current = true; // saves once committed
    setPages((prev) =>
      prev.map((p, i) =>
        i === activePage - 1
          ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) }
          : p,
      ),
    );
  }

  /** Turn a text box into a wrapping paragraph, or back into a line. */
  function setTextParagraph(item: PlacedItem, paragraph: boolean) {
    const size = textFontSize(item);
    if (!paragraph) {
      updateTextItem(item.id, {
        autoWidth: true,
        fontSize: size === PARA_FONT ? NEW_TEXT_FONT : size,
      });
      return;
    }
    // Sit it squarely on the page it's on (the first and last spreads have
    // only one; the other half is the cover).
    const onRight = activePage === 1 || (activePage !== pages.length && item.x >= pageW);
    updateTextItem(item.id, {
      autoWidth: false,
      // Title-sized lettering leaves room for a few words a line, so an
      // untouched size drops to a writing size. A chosen size is kept.
      fontSize: size === NEW_TEXT_FONT ? PARA_FONT : size,
      align: item.align ?? 'left',
      w: pageW - PARA_SIDES,
      x: onRight ? pageW * 1.5 : pageW / 2,
    });
  }

  // ── Shapes tool ───────────────────────────────────────────────────────────
  function addShape(shapeKey: string, aspect?: number) {
    // aspect = width / height, for the photo-proportion rectangles.
    const w = aspect ? (aspect >= 1 ? PHOTO_RECT_LONG : PHOTO_RECT_LONG * aspect) : 140;
    const h = aspect ? (aspect >= 1 ? PHOTO_RECT_LONG / aspect : PHOTO_RECT_LONG) : 140;
    const currentItems = pages[activePage - 1].items;
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
    const newItem: PlacedItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      itemId: 'shape',
      kind: 'shape',
      shape: shapeKey,
      glyph: 'square',
      tone: 'sage',
      color: shapeColor,
      x: pageW * 0.7 + (Math.random() - 0.5) * pageW * 0.3,
      y: spreadH * 0.4 + Math.random() * spreadH * 0.2,
      w,
      h,
      rotate: 0,
      z: maxZ + 1,
    };
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    setSelectedId(newItem.id);
    setShapePickerOpen(false);
    track('shape_added', { shape: shapeKey, ...(aspect ? { aspect: Math.round(aspect * 100) / 100 } : {}) });
  }

  // Live-update a shape's fill colour while the picker is open (no history churn),
  // then record a single history entry when the picker closes.
  function updateItemColorLive(id: string, color: string) {
    const newPages = pagesRef.current.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, color } : it)) }
        : p,
    );
    setPages(newPages);
    scheduleSave(newPages);
  }
  function commitColorEdit() {
    if (colorEditId) pushHistory(pagesRef.current);
    setColorEditId(null);
  }

  function closeTextEditor() {
    const current = pagesRef.current;
    const item = current[activePage - 1]?.items.find((it) => it.id === textEditorId);
    // Drop a text item that was never given any words.
    const blank = item?.kind === 'text' && !(item.text ?? '').trim();
    const finished = blank
      ? current.map((p, i) =>
          i === activePage - 1 ? { ...p, items: p.items.filter((it) => it.id !== textEditorId) } : p,
        )
      : current;
    if (blank) setSelectedId(null);
    if (textEdited.current) pushHistory(finished);
    else if (blank) setPages(finished);
    if (textEdited.current || blank) scheduleSave(finished);
    textEdited.current = false;
    setTextEditorId(null);
  }

  // ── Doodle pen ────────────────────────────────────────────────────────────
  function addDoodle(points: { x: number; y: number }[]) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    // Wide brushes (watercolour ~2.8×, spray scatter ~2.2×) paint past the
    // path, so the bounding box needs matching breathing room.
    const pad = Math.ceil(penWidth * 3) + 2;
    const minX = Math.min(...xs) - pad;
    const minY = Math.min(...ys) - pad;
    const maxX = Math.max(...xs) + pad;
    const maxY = Math.max(...ys) + pad;
    const w = Math.max(DOODLE_MIN_BOX, maxX - minX);
    const h = Math.max(DOODLE_MIN_BOX, maxY - minY);
    const currentItems = pages[activePage - 1].items;
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
    const newItem: PlacedItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      itemId: 'doodle',
      kind: 'doodle',
      glyph: 'edit-3',
      tone: 'sage',
      color: penColor,
      brush: penBrush,
      stroke: penWidth,
      points: points.map((p) => ({ x: p.x - minX, y: p.y - minY })),
      srcW: w,
      srcH: h,
      x: minX + w / 2,
      y: minY + h / 2,
      w,
      h,
      rotate: 0,
      z: maxZ + 1,
    };
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    track('doodle_added');
  }

  // ── Templates ─────────────────────────────────────────────────────────────
  function applyTemplate(tpl: JournalTemplate) {
    const baseZ = pages[activePage - 1].items.reduce((m, i) => Math.max(m, i.z), 0);
    const stamp = Date.now();
    const newItems: PlacedItem[] = tpl.items.map((t, idx) => ({
      id: `${stamp}-${idx}-${Math.random().toString(36).slice(2)}`,
      itemId: t.kind ?? 'item',
      kind: t.kind ?? 'item',
      glyph: t.glyph ?? 'square',
      tone: t.tone ?? 'sage',
      text: t.text,
      fontKey: t.fontKey,
      color: t.color,
      shadow: t.shadow,
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      rotate: t.rotate ?? 0,
      z: baseZ + 1 + idx,
    }));
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, ...newItems] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    setTemplatePickerOpen(false);
    setSelectedId(null);
    track('template_applied', { templateId: tpl.id });
  }

  // ── Export & share ────────────────────────────────────────────────────────
  async function exportSpread() {
    if (exporting) return;
    setExporting(true);
    // Hide selection chrome before the snapshot.
    setSelectedId(null);
    setLayerPanelOpen(false);
    // Free exports always carry the mark; Studio members can switch it off.
    const prefs = await loadPrefs().catch(() => null);
    const withMark = !hasStudio || (prefs?.exportMark ?? true);
    setShowExportMark(withMark);
    await new Promise((r) => setTimeout(r, 120));
    try {
      const uri = await captureRef(spreadShotRef, {
        format: 'png',
        quality: 1,
        result: 'tmpfile',
        width: spreadW * 2,
        height: spreadH * 2,
      });
      if (Platform.OS === 'web') {
        const a = document.createElement('a');
        a.href = uri;
        a.download = `${(journal?.name ?? 'journal').replace(/\s+/g, '-').toLowerCase()}-page-${activePage}.png`;
        a.click();
      } else if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, {
          mimeType: 'image/png',
          dialogTitle: 'Share your spread',
        });
      }
      track('spread_exported', { journalId, page: activePage, mark: withMark });
    } catch (e) {
      Alert.alert('Export failed', 'We couldn’t capture this page — please try again.');
    } finally {
      setShowExportMark(false);
      setExporting(false);
    }
  }

  // ── Shadow toggle ─────────────────────────────────────────────────────────
  function handleToggleShadow(id: string) {
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, shadow: !it.shadow } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleFlipSelected(id: string) {
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, flipX: !it.flipX } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleSetTorn(id: string, style: string) {
    const tornEdge = style === 'none' ? undefined : style;
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? {
            ...p,
            // Torn paper and shape masks are mutually exclusive cuts.
            items: p.items.map((it) => (it.id === id ? { ...it, tornEdge, clipShape: undefined } : it)),
          }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleSetClipShape(id: string, shape: string | undefined) {
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? {
            ...p,
            items: p.items.map((it) =>
              it.id === id
                ? { ...it, clipShape: shape, tornEdge: undefined, clipFocus: it.clipFocus ?? 'xMidYMid' }
                : it,
            ),
          }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  function handleSetClipFocus(id: string, focus: string) {
    const newPages = pages.map((p, i) =>
      i === activePage - 1
        ? { ...p, items: p.items.map((it) => (it.id === id ? { ...it, clipFocus: focus } : it)) }
        : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  // ── Photo crop ────────────────────────────────────────────────────────────
  // Bakes the crop into a new file (so masks, torn edges and export all just
  // work) and keeps the original beside it so the crop can be changed later.
  // The piece keeps its centre and roughly its area, taking the new shape.
  async function applyCrop(id: string, rect: CropRect) {
    const item = pages[activePage - 1].items.find((it) => it.id === id);
    if (!item || !item.flowerAsset || typeof item.flowerAsset !== 'object') {
      setCropEditId(null);
      return;
    }
    try {
      const original = await keepOriginal(resolveUploadUri(item.cropSource ?? item.flowerAsset.uri));
      let uri = original;
      let aspect: number;
      if (isFullCrop(rect)) {
        const size = await new Promise<{ w: number; h: number }>((res, rej) =>
          Image.getSize(original, (w, h) => res({ w, h }), rej),
        );
        aspect = size.w / size.h;
      } else {
        const out = await cropPhoto(original, rect);
        uri = out.uri;
        aspect = out.aspect;
      }
      // What's left of the picture stays the same size and in the same place
      // on the page, so cropping never makes the photo jump.
      const prev = item.cropRect ?? { x: 0, y: 0, w: 1, h: 1 };
      const sx = item.w / prev.w;
      const sy = item.h / prev.h;
      let w = sx * rect.w;
      let h = sy * rect.h;
      if (Math.abs(w / h - aspect) > 0.02) h = w / aspect; // e.g. a piece stretched out of shape
      const fit = Math.min(1, MAX_ITEM_SIZE / Math.max(w, h));
      w = Math.max(MIN_ITEM_SIZE, w * fit);
      h = Math.max(MIN_ITEM_SIZE, h * fit);
      let dxl = (rect.x + rect.w / 2 - (prev.x + prev.w / 2)) * sx;
      const dyl = (rect.y + rect.h / 2 - (prev.y + prev.h / 2)) * sy;
      if (item.flipX) dxl = -dxl;
      const rad = (item.rotate * Math.PI) / 180;
      const x = item.x + dxl * Math.cos(rad) - dyl * Math.sin(rad);
      const y = item.y + dxl * Math.sin(rad) + dyl * Math.cos(rad);
      const full = isFullCrop(rect);
      const newPages = pages.map((p, i) =>
        i === activePage - 1
          ? {
              ...p,
              items: p.items.map((it) =>
                it.id === id
                  ? {
                      ...it,
                      flowerAsset: { uri },
                      cropSource: full ? undefined : original,
                      cropRect: full ? undefined : rect,
                      w,
                      h,
                      x,
                      y,
                    }
                  : it,
              ),
            }
          : p,
      );
      pushHistory(newPages);
      scheduleSave(newPages);
      setCropEditId(null);
      track(full ? 'photo_crop_reset' : 'photo_cropped');
    } catch (e) {
      console.warn('Crop failed', e);
      Alert.alert('Could not crop photo', 'Something went wrong cropping that picture. Please try again.');
    }
  }

  // ── Photo import ──────────────────────────────────────────────────────────
  async function addPhoto() {
    setPenMode(false);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Photos access needed', 'Allow photo access in Settings to add your own pictures.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const aspect = asset.width && asset.height ? asset.width / asset.height : 1;
      const h = 180;
      const w = Math.max(MIN_ITEM_SIZE, Math.min(MAX_ITEM_SIZE, h * aspect));
      const currentItems = pages[activePage - 1].items;
      const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
      const newItem: PlacedItem = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        itemId: 'photo',
        kind: 'photo',
        glyph: 'image',
        tone: 'cream',
        flowerAsset: { uri: asset.uri },
        x: pageW * 0.7 + (Math.random() - 0.5) * pageW * 0.3,
        y: spreadH * 0.4 + Math.random() * spreadH * 0.2,
        w,
        h,
        rotate: 0,
        z: maxZ + 1,
      };
      const newPages = pages.map((p, i) =>
        i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
      );
      pushHistory(newPages);
      scheduleSave(newPages);
      setSelectedId(newItem.id);
      track('photo_added');
    } catch (e) {
      Alert.alert('Could not add photo', 'Something went wrong picking that image.');
    }
  }

  // ── My Uploads ────────────────────────────────────────────────────────────
  // Import a file into the holding area (does not place it yet). The same
  // uploads are reusable on every spread of every journal.
  async function pickUpload() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Photos access needed', 'Allow photo access in Settings to bring in your own files.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const aspect = asset.width && asset.height ? asset.width / asset.height : 1;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      // Copy out of the picker cache into durable storage before recording it.
      const uri = await persistUploadFile(asset.uri, id);
      addUpload({ id, uri, aspect, addedAt: Date.now() });
      track('upload_added');
    } catch (e) {
      Alert.alert('Could not add file', 'Something went wrong picking that file.');
    }
  }

  // Place a held upload onto the current spread, at its true proportions.
  function placeUpload(upload: Upload) {
    const currentItems = pages[activePage - 1].items;
    const maxZ = currentItems.reduce((m, i) => Math.max(m, i.z), 0);
    const h = 180;
    const w = Math.max(MIN_ITEM_SIZE, Math.min(MAX_ITEM_SIZE, h * (upload.aspect || 1)));
    const newItem: PlacedItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      itemId: 'upload',
      kind: 'photo',
      glyph: 'image',
      tone: 'cream',
      flowerAsset: { uri: upload.uri },
      ...nextDrawerSpot({
        x: pageW * 0.7 + (Math.random() - 0.5) * pageW * 0.3,
        y: spreadH * 0.4 + Math.random() * spreadH * 0.2,
      }),
      w,
      h,
      rotate: 0,
      z: maxZ + 1,
    };
    const newPages = pages.map((p, i) =>
      i === activePage - 1 ? { ...p, items: [...p.items, newItem] } : p,
    );
    pushHistory(newPages);
    scheduleSave(newPages);
    setSelectedId(newItem.id);
    noteDrawerAdded(upload.id);
    track('upload_placed');
  }

  // ── Page navigation ───────────────────────────────────────────────────────
  function goToPage(newPage: number, pageCount = pages.length) {
    if (newPage < 1 || newPage > pageCount || newPage === activePage || flipState) return;
    setSelectedId(null);
    flipTo(newPage);
  }

  function addPage() {
    if (pages.length >= MAX_PAGES) return;
    const newPages = [...pages, { items: [] }];
    pushHistory(newPages);
    scheduleSave(newPages);
    goToPage(newPages.length, newPages.length);
    track('page_added');
  }

  async function handleDeletePage() {
    if (!canDeletePage) return;
    const ok = await confirmAsync('Delete this page?', 'Items on it will be removed.');
    if (!ok) return;
    const newPages = pages.filter((_, i) => i !== activePage - 1);
    setSelectedId(null);
    setActivePage(Math.min(activePage, newPages.length));
    pushHistory(newPages);
    scheduleSave(newPages);
  }

  // ── Reading ───────────────────────────────────────────────────────────────
  function startReading() {
    if (flipState) return;
    if (editingName) commitName();
    setSelectedId(null);
    setPenMode(false);
    setLayerPanelOpen(false);
    setShowSoundPanel(false);
    setMenuOpen(false);
    setReading(true);
    track('journal_read', { journalId, from: 'editor' });
  }

  function stopReading(page: number) {
    if (openedToRead) {
      // Came from the shelf, so go back there rather than into the editor.
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
      return;
    }
    setActivePage(page);
    setReading(false);
  }

  // ── Name editing ──────────────────────────────────────────────────────────
  function commitName() {
    setEditingName(false);
    const name = journalName.trim();
    if (name && journal) renameJournal(journal.id, name);
    else setJournalName(journal?.name ?? 'My Journal');
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  const currentPageItems = pages[activePage - 1]?.items ?? [];
  const selectedItem = selectedId ? currentPageItems.find((it) => it.id === selectedId) : null;
  const editingTextItem = textEditorId ? currentPageItems.find((it) => it.id === textEditorId) : null;
  const tornPickerItem = tornPickerId ? currentPageItems.find((it) => it.id === tornPickerId) : null;
  const cropEditItem = cropEditId ? currentPageItems.find((it) => it.id === cropEditId) : null;
  const cropEditOriginal =
    cropEditItem && cropEditItem.flowerAsset && typeof cropEditItem.flowerAsset === 'object'
      ? resolveUploadUri(cropEditItem.cropSource ?? cropEditItem.flowerAsset.uri)
      : null;
  const canUndo = historyIdx > 0;
  const canRedo = historyIdx < history.length - 1;
  const isPhone = screenW < theme.layout.phoneBreakpoint;
  const isCoverSpread = activePage === 1 || activePage === pages.length;
  const canDeletePage = !isCoverSpread && pages.length - 2 > 1; // first & last spreads carry the covers

  // Wrapper sized to the ZOOMED spread so the surrounding ScrollViews know the
  // real content size; the spread is laid out at full size and scaled in place
  // around its center, which exactly fills this box.
  const containerW = spreadW * spreadScale;
  // Opening sounds or layers from the phone menu tucks the menu away again.
  useEffect(() => {
    if (showSoundPanel || layerPanelOpen) setMenuOpen(false);
  }, [showSoundPanel, layerPanelOpen]);
  const containerH = spreadH * spreadScale;

  // Toolbar position in (unscaled) container coords, from item spread coords.
  // Toolbar size used only to keep it clamped fully within the canvas.
  const TB_W = 300;
  const TB_H = 52;
  const rawLeft = selectedItem
    ? containerW / 2 + (selectedItem.x - spreadW / 2) * spreadScale - 56
    : 0;
  const toolbarLeft = selectedItem
    ? Math.max(8, Math.min(rawLeft, containerW - TB_W - 8))
    : 0;
  // Prefer just above the item; if that would clip off the top of the canvas,
  // flip the toolbar to just below the item instead, then clamp so it never
  // sits off the bottom (or top) of the visible canvas.
  const toolbarAbove = selectedItem
    ? containerH / 2 + (selectedItem.y - selectedItem.h / 2 - spreadH / 2) * spreadScale - 56
    : 0;
  // Below the piece, the rotate knob hangs first — clear it, or the toolbar
  // sits right on top of it.
  const toolbarBelow = selectedItem
    ? containerH / 2 +
      (selectedItem.y + selectedItem.h / 2 + ROTATE_STEM + ROTATE_KNOB - spreadH / 2) * spreadScale +
      12
    : 0;
  // No room above, and below would be pushed back up over the rotate knob
  // (a piece that fills the page): sit just inside the piece's top edge
  // instead, well clear of the knob at its bottom.
  const noRoomBelow = toolbarBelow > containerH - TB_H - 8;
  const toolbarInside = selectedItem
    ? containerH / 2 + (selectedItem.y - selectedItem.h / 2 - spreadH / 2) * spreadScale + 16
    : 0;
  const rawTop =
    toolbarAbove >= 4 ? toolbarAbove : noRoomBelow ? toolbarInside : toolbarBelow;
  const toolbarTop = selectedItem
    ? Math.max(8, Math.min(rawTop, containerH - TB_H - 8))
    : 0;

  // The top bar's buttons — in the bar on iPad, in the ••• menu on a phone.
  const topControls = (
    <>
            {/* Read — the journal on its own, no tools */}
            <Pressable
              style={[styles.layersBtn, styles.soundBtn]}
              onPress={startReading}
              accessibilityLabel="Read this journal"
            >
              <Feather name="book-open" size={16} color={theme.palette.forest} />
              {/* Icon only on an upright iPad mini, to leave the name room. */}
              {(phoneLayout || screenW >= 820) && <Text style={styles.layersText}>Read</Text>}
            </Pressable>
            {/* Soundscapes — in the top bar, with a label, so it isn't
                forgotten among the side tools. Lit while a sound plays. */}
{!phoneLayout && (
            <Pressable
              style={[styles.layersBtn, styles.soundBtn, (showSoundPanel || soundPlaying) && styles.soundBtnActive]}
              onPress={() => setShowSoundPanel((v) => !v)}
              accessibilityLabel="Soundscapes"
            >
              <Feather
                name="music"
                size={16}
                color={showSoundPanel || soundPlaying ? theme.palette.cream : theme.palette.forest}
              />
              <Text style={[styles.layersText, (showSoundPanel || soundPlaying) && styles.soundTextActive]}>
                Sounds
              </Text>
            </Pressable>
            )}
            {/* Undo */}
            <Pressable
              style={[styles.iconBtn, !canUndo && styles.dimmed]}
              onPress={undo}
              disabled={!canUndo}
            >
              <Feather name="rotate-ccw" size={18} color={canUndo ? theme.color.fg1 : theme.color.fg3} />
            </Pressable>
            {/* Redo */}
            <Pressable
              style={[styles.iconBtn, !canRedo && styles.dimmed]}
              onPress={redo}
              disabled={!canRedo}
            >
              <Feather name="rotate-cw" size={18} color={canRedo ? theme.color.fg1 : theme.color.fg3} />
            </Pressable>
            {/* Copy */}
            <Pressable
              style={[styles.iconBtn, !selectedId && styles.dimmed]}
              onPress={copySelected}
              disabled={!selectedId}
            >
              <Feather name="copy" size={18} color={selectedId ? theme.color.fg1 : theme.color.fg3} />
            </Pressable>
            {/* Paste */}
            <Pressable
              style={[styles.iconBtn, !clipboard && styles.dimmed]}
              onPress={pasteClipboard}
              disabled={!clipboard}
            >
              <Feather name="clipboard" size={18} color={clipboard ? theme.color.fg1 : theme.color.fg3} />
            </Pressable>
            {/* Zoom out */}
            <Pressable
              style={[styles.iconBtn, zoom <= 0.5 && styles.dimmed]}
              onPress={() => setZoom((z) => Math.max(0.5, z - 0.1))}
              disabled={zoom <= 0.5}
            >
              <Feather name="zoom-out" size={18} color={theme.color.fg1} />
            </Pressable>
            {/* Zoom indicator */}
            <View style={styles.zoomBadge}>
              <Text style={styles.zoomText}>{Math.round(zoom * 100)}%</Text>
            </View>
            {/* Zoom in */}
            <Pressable
              style={[styles.iconBtn, zoom >= 2.0 && styles.dimmed]}
              onPress={() => setZoom((z) => Math.min(2.0, z + 0.1))}
              disabled={zoom >= 2.0}
            >
              <Feather name="zoom-in" size={18} color={theme.color.fg1} />
            </Pressable>
            {/* Layer count */}
            <Pressable
              style={[styles.layersBtn, layerPanelOpen && styles.layersBtnActive]}
              onPress={() => { setPenMode(false); setLayerPanelOpen((o) => !o); }}
            >
              <Feather name="layers" size={16} color={theme.color.fg1} />
              <Text style={styles.layersText}>{currentPageItems.length}</Text>
            </Pressable>
            {/* Share / export */}
            <Pressable
              style={[styles.iconBtn, exporting && styles.dimmed]}
              onPress={exportSpread}
              disabled={exporting}
            >
              <Feather name="share" size={18} color={theme.color.fg1} />
            </Pressable>
    </>
  );

  return (
    <PageGeomContext.Provider value={geom}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* While reading, a swipe from the screen's edge turns the page; it must
          not also leave the journal. */}
      <Stack.Screen options={{ gestureEnabled: !reading }} />
      {reading && <StatusBar hidden />}
      <Screen texture={false} style={styles.root}>
        {/* ── Reader — replaces every editing control ──────────────── */}
        {/* history fills once the saved pages have loaded */}
        {reading && history.length > 0 && (
          <JournalReader pages={pages} startPage={activePage} onClose={stopReading} />
        )}

        {/* ── Top bar (tablet) ────────────────────────────────────────── */}
        {!reading && !phoneLayout && (
        <View style={styles.topbar}>
          <Pressable style={styles.iconBtn} onPress={() => router.back()}>
            <Feather name="arrow-left" size={20} color={theme.color.fg1} />
          </Pressable>

          {editingName ? (
            <TextInput
              style={styles.nameInput}
              value={journalName}
              onChangeText={setJournalName}
              onBlur={commitName}
              onSubmitEditing={commitName}
              autoFocus
            />
          ) : (
            <Pressable ref={tourRefs.name} style={styles.nameWrap} onPress={() => setEditingName(true)}>
              <Text style={styles.name} numberOfLines={1}>
                {journal?.name ?? journalName}
              </Text>
              <Feather name="edit-2" size={14} color={theme.color.fg3} />
            </Pressable>
          )}

          <View ref={tourRefs.topRight} style={styles.topRight}>
            {topControls}
          </View>
        </View>
        )}

        {!reading && (
        <View style={styles.body}>
          {/* ── Page strip ───────────────────────────────────────────── */}
          {!phoneLayout && (
          <View ref={tourRefs.strip} style={styles.strip}>
            <ScrollView contentContainerStyle={styles.stripScroll}>
              {pages.map((_, i) => {
                const p = i + 1;
                return (
                  <Pressable
                    key={p}
                    style={[styles.thumb, p === activePage && styles.thumbActive]}
                    onPress={() => goToPage(p)}
                  >
                    <Text style={[styles.thumbNum, p === activePage && styles.thumbNumActive]}>
                      {p}
                    </Text>
                    {(p === 1 || p === pages.length) && (
                      <Text style={[styles.thumbTag, p === activePage && styles.thumbNumActive]}>
                        {p === 1 ? 'FIRST' : 'LAST'}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
              <Pressable
                style={[styles.thumbAdd, pages.length >= MAX_PAGES && styles.dimmed]}
                onPress={addPage}
                disabled={pages.length >= MAX_PAGES}
              >
                <Feather name="plus" size={18} color={theme.color.fg2} />
                <Text style={styles.thumbCount}>
                  {pages.length}/{MAX_PAGES}
                </Text>
              </Pressable>
            </ScrollView>
          </View>
          )}

          {/* ── Canvas ───────────────────────────────────────────────── */}
          <View
            style={styles.canvasArea}
            onLayout={(e) => {
              const { width: w, height: h } = e.nativeEvent.layout;
              setAreaBox((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
            }}
          >
            {/* Nested ScrollViews: vertical outer + horizontal inner, so the
                zoomed spread can be scrolled with wheel/scrollbars on web and
                never paints over the page strip, top bar, or toolbar (the
                canvas area clips). The spread centers itself when it is
                smaller than the viewport (flexGrow + center). */}
            <ScrollView
              style={styles.canvasScroll}
              contentContainerStyle={styles.canvasScrollVContent}
              // Only scroll when zoomed in with nothing selected; otherwise the
              // ScrollView would swallow two-finger pinch-to-resize on an item.
              scrollEnabled={zoom > 1 && !selectedId}
            >
              <ScrollView
                horizontal
                contentContainerStyle={[styles.canvasScrollHContent, phoneLayout && { padding: 0 }]}
                scrollEnabled={zoom > 1 && !selectedId}
              >
                <View style={[styles.spreadContainer, { width: containerW, height: containerH }]}>
                  {/* The spread, laid out at full size and scaled in place around
                      its center — exactly filling the zoom-sized wrapper. */}
                  <View
                    ref={spreadShotRef}
                    collapsable={false}
                    style={[
                      styles.spreadScaled,
                      { width: spreadW, height: spreadH, transform: [{ scale: spreadScale }] },
                    ]}
                  >
                    {flipState ? (
                      <FlipStage pages={pages} flip={flipState} rot={flipRot} />
                    ) : (
                      <SpreadView
                        pages={pages}
                        activePage={activePage}
                        selectedId={selectedId}
                        spreadScale={spreadScale}
                        onCanvasTap={() => setSelectedId(null)}
                        onSelect={setSelectedId}
                        onMoveEnd={handleMoveEnd}
                        onResizeEnd={handleResizeEnd}
                        onTextFit={handleTextFit}
                        onRotateEnd={handleRotateEnd}
                        onRequestEdit={(id) => { setSelectedId(id); openTextEditor(id); }}
                      />
                    )}
                    {showExportMark && !flipState && <ExportMark />}
                  </View>

                  {/* Doodle capture layer — container coords, converted to spread
                      coords on commit. Sits above items while the pen is active. */}
                  {penMode && !flipState && (
                    <View style={[StyleSheet.absoluteFill, styles.penLayer]}>
                      <DoodleCanvas
                        spreadScale={spreadScale}
                        color={penColor}
                        width={penWidth}
                        brush={penBrush}
                        onStroke={addDoodle}
                      />
                    </View>
                  )}

                  {/* Item toolbar — OUTSIDE the scaled spread (canvas coords) so it
                      keeps its size at any zoom and stays clickable on top. */}
                  {selectedItem && !flipState && (
                    <View style={styles.toolbarLayer} pointerEvents="box-none">
                      <ItemToolbar
                        left={toolbarLeft}
                        top={toolbarTop}
                        onBringForward={() => handleBringForward(selectedItem.id)}
                        onSendBack={() => handleSendBack(selectedItem.id)}
                        onDelete={handleDeleteSelected}
                        onEditText={
                          selectedItem.kind === 'text'
                            ? () => openTextEditor(selectedItem.id)
                            : selectedItem.kind === 'shape'
                              ? () => setColorEditId(selectedItem.id)
                              : undefined
                        }
                        editLabel={selectedItem.kind === 'shape' ? 'Colour' : 'Edit text'}
                        onToggleShadow={
                          selectedItem.kind !== 'text' &&
                          selectedItem.kind !== 'doodle' &&
                          selectedItem.kind !== 'shape'
                            ? () => handleToggleShadow(selectedItem.id)
                            : undefined
                        }
                        shadowOn={!!selectedItem.shadow}
                        onFlip={
                          selectedItem.kind !== 'text' && selectedItem.kind !== 'shape'
                            ? () => handleFlipSelected(selectedItem.id)
                            : undefined
                        }
                        flipOn={!!selectedItem.flipX}
                        // Cut-out retired. Existing items keep their tornEdge /
                        // clipShape and still render; there's just no way to
                        // apply one any more.
                        onTornEdge={undefined}
                        tornOn={!!selectedItem.tornEdge && selectedItem.tornEdge !== 'none'}
                        onCrop={
                          selectedItem.kind === 'photo' &&
                          selectedItem.flowerAsset != null &&
                          typeof selectedItem.flowerAsset === 'object'
                            ? () => setCropEditId(selectedItem.id)
                            : undefined
                        }
                        cropOn={!isFullCrop(selectedItem.cropRect)}
                      />
                    </View>
                  )}
                </View>
              </ScrollView>
            </ScrollView>

            {/* Page nav affordances */}
            <Pressable
              style={[styles.pageNav, phoneLayout ? styles.pageNavPhoneLeft : { left: 8 }, activePage <= 1 && styles.hidden]}
              onPress={() => goToPage(activePage - 1)}
            >
              <Feather name="chevron-left" size={24} color={theme.color.fg2} />
            </Pressable>
            <Pressable
              style={[styles.pageNav, phoneLayout ? styles.pageNavPhoneRight : { right: 80 }, activePage >= pages.length && styles.hidden]}
              onPress={() => goToPage(activePage + 1)}
            >
              <Feather name="chevron-right" size={24} color={theme.color.fg2} />
            </Pressable>

            {/* ── Phone: floating back / ••• and the page button ─────── */}
            {phoneLayout && (
              <>
                <View style={styles.phoneRail}>
                  <Pressable style={styles.phoneBtn} onPress={() => router.back()} accessibilityLabel="Back">
                    <Feather name="arrow-left" size={19} color={theme.color.fg1} />
                  </Pressable>
                  <Pressable
                    ref={tourRefs.topRight}
                    style={[styles.phoneBtn, menuOpen && styles.phoneBtnActive]}
                    onPress={() => { setPagePickerOpen(false); setMenuOpen((o) => !o); }}
                    accessibilityLabel="Menu"
                  >
                    <Feather name="more-horizontal" size={20} color={menuOpen ? theme.palette.cream : theme.color.fg1} />
                  </Pressable>
                  {/* Sounds gets its own button on a phone too — inside the
                      menu it would be forgotten again. Lit while one plays. */}
                  <Pressable
                    style={[styles.phoneBtn, (showSoundPanel || soundPlaying) && styles.phoneBtnActive]}
                    onPress={() => { setMenuOpen(false); setShowSoundPanel((v) => !v); }}
                    accessibilityLabel="Soundscapes"
                  >
                    <Feather name="music" size={18} color={showSoundPanel || soundPlaying ? theme.palette.cream : theme.palette.forest} />
                  </Pressable>
                </View>

                {menuOpen && (
                  <View style={styles.phoneMenu}>
                    <View style={styles.phoneMenuName}>
              {editingName ? (
                <TextInput
                  style={styles.nameInput}
                  value={journalName}
                  onChangeText={setJournalName}
                  onBlur={commitName}
                  onSubmitEditing={commitName}
                  autoFocus
                />
              ) : (
                <Pressable style={styles.nameWrap} onPress={() => setEditingName(true)}>
                  <Text style={styles.name} numberOfLines={1}>
                    {journal?.name ?? journalName}
                  </Text>
                  <Feather name="edit-2" size={14} color={theme.color.fg3} />
                </Pressable>
              )}
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.phoneMenuRow}>
                      {topControls}
                    </ScrollView>
                  </View>
                )}

                <Pressable
                  ref={tourRefs.strip}
                  style={[styles.phonePageBtn, pagePickerOpen && styles.phoneBtnActive]}
                  onPress={() => { setMenuOpen(false); setPagePickerOpen((o) => !o); }}
                  accessibilityLabel={`Page ${activePage} of ${pages.length}`}
                >
                  <Text style={[styles.phonePageNum, pagePickerOpen && { color: theme.palette.cream }]}>{activePage}</Text>
                  <Text style={[styles.phonePageOf, pagePickerOpen && { color: theme.palette.cream }]}>of {pages.length}</Text>
                </Pressable>

                {pagePickerOpen && (
                  <View style={styles.phonePicker}>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.phonePickerRow}>
                      {pages.map((_, i) => {
                        const pg = i + 1;
                        const on = pg === activePage;
                        return (
                          <Pressable
                            key={pg}
                            style={[styles.phonePickerChip, on && styles.thumbActive]}
                            onPress={() => { setPagePickerOpen(false); goToPage(pg); }}
                          >
                            <Text style={[styles.thumbNum, on && styles.thumbNumActive]}>{pg}</Text>
                          </Pressable>
                        );
                      })}
                      <Pressable
                        style={[styles.phonePickerChip, styles.phonePickerAdd, pages.length >= MAX_PAGES && styles.dimmed]}
                        onPress={() => { setPagePickerOpen(false); addPage(); }}
                        disabled={pages.length >= MAX_PAGES}
                        accessibilityLabel="Add a page"
                      >
                        <Feather name="plus" size={16} color={theme.color.fg2} />
                      </Pressable>
                    </ScrollView>
                    {!isCoverSpread && (
                      <Pressable
                        style={[styles.phonePickerDelete, !canDeletePage && styles.dimmed]}
                        onPress={() => { setPagePickerOpen(false); handleDeletePage(); }}
                        disabled={!canDeletePage}
                        accessibilityLabel="Delete this page"
                      >
                        <Feather name="trash-2" size={15} color={canDeletePage ? theme.palette.danger : theme.color.fg4} />
                      </Pressable>
                    )}
                  </View>
                )}
              </>
            )}

            {/* Floating add button */}
            <Pressable ref={tourRefs.fab} style={styles.fab} onPress={() => toggleDrawer(true)}>
              <Feather name="plus" size={26} color={theme.palette.cream} />
            </Pressable>

            {/* Add text */}
            <Pressable ref={tourRefs.firstTool} style={[styles.miniFab, { top: 84 }]} onPress={addText}>
              <Feather name="type" size={20} color={theme.palette.forest} />
            </Pressable>

            {/* Add photo */}
            <Pressable style={[styles.miniFab, { top: 134 }]} onPress={addPhoto}>
              <Feather name="image" size={20} color={theme.palette.forest} />
            </Pressable>

            {/* Doodle pen — toggles draw mode */}
            <Pressable
              style={[styles.miniFab, { top: 184 }, penMode && styles.miniFabActive]}
              onPress={() => { setPenMode((m) => !m); setSelectedId(null); }}
            >
              <Feather name="edit-3" size={20} color={penMode ? theme.palette.cream : theme.palette.forest} />
            </Pressable>

            {/* Starter templates — hidden until the template set is finished
                (TEMPLATES_ENABLED); the picker and apply logic stay put. */}
            {TEMPLATES_ENABLED && (
              <Pressable style={[styles.miniFab, { top: 234 }]} onPress={() => { setPenMode(false); setTemplatePickerOpen(true); }}>
                <Feather name="grid" size={20} color={theme.palette.forest} />
              </Pressable>
            )}

            {/* Shapes */}
            <Pressable ref={tourRefs.lastTool} style={[styles.miniFab, { top: TEMPLATES_ENABLED ? 284 : 234 }]} onPress={() => { setPenMode(false); setShapePickerOpen(true); }}>
              <Feather name="hexagon" size={20} color={theme.palette.forest} />
            </Pressable>

            {/* Pen options — brush, size, colour */}
            {penMode && (
              <View style={styles.penPanel}>
                {/* Size: drag the track or type an exact px value. */}
                <View style={styles.penSizeRow}>
                  <Text style={styles.penSizeLabel}>SIZE</Text>
                  <View
                    style={styles.penSizeTrack}
                    onLayout={(e) => {
                      penTrackW.current = e.nativeEvent.layout.width;
                      e.currentTarget.measure?.((_x, _y, _w, _h, pageX) => { penTrackX.current = pageX; });
                    }}
                    {...penSizePan.panHandlers}
                  >
                    <View style={[styles.penSizeFill, { width: `${((penWidth - PEN_MIN) / (PEN_MAX - PEN_MIN)) * 100}%` }]} />
                    <View
                      pointerEvents="none"
                      style={[styles.penSizeKnob, { left: `${((penWidth - PEN_MIN) / (PEN_MAX - PEN_MIN)) * 100}%` }]}
                    />
                  </View>
                  <TextInput
                    style={styles.penSizeInput}
                    value={String(penWidth)}
                    onChangeText={(t) => {
                      const n = parseInt(t.replace(/[^0-9]/g, '') || '0', 10);
                      if (!Number.isNaN(n)) setPenWidth(Math.max(PEN_MIN, Math.min(PEN_MAX, n)));
                    }}
                    keyboardType="number-pad"
                    maxLength={2}
                    selectTextOnFocus
                  />
                  <Text style={styles.penSizeLabel}>PX</Text>
                </View>
                <View style={styles.penOptRow}>
                  {TEXT_COLORS.map((c) => {
                    const active = c === penColor;
                    return (
                      <Pressable
                        key={c}
                        style={[
                          styles.penSwatch,
                          { backgroundColor: c },
                          c === theme.palette.cream && styles.penSwatchLight,
                          active && styles.penSwatchActive,
                        ]}
                        onPress={() => setPenColor(c)}
                      />
                    );
                  })}
                  {/* Custom colour — full picker */}
                  <Pressable onPress={() => setPenColorPickerOpen(true)}>
                    <LinearGradient
                      colors={['#ff0000', '#ffd400', '#00c853', '#00b8d4', '#2962ff', '#d500f9']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={[
                        styles.penSwatch,
                        styles.penCustomSwatch,
                        !(TEXT_COLORS as readonly string[]).includes(penColor) && styles.penSwatchActive,
                      ]}
                    >
                      <Feather name="plus" size={11} color="#fff" />
                    </LinearGradient>
                  </Pressable>
                </View>
                <Text style={styles.penHintText}>Draw on the page · tap the pen again to finish</Text>
              </View>
            )}
            <ColorPickerModal
              visible={penColorPickerOpen}
              value={penColor}
              onChange={setPenColor}
              onClose={() => setPenColorPickerOpen(false)}
              presets={TEXT_COLORS}
            />

            {/* Delete page — quiet affordance at the canvas bottom */}
            {!isCoverSpread && !phoneLayout && (
              <Pressable
                style={[styles.deletePageBtn, !canDeletePage && styles.dimmed]}
                onPress={handleDeletePage}
                disabled={!canDeletePage}
              >
                <Feather
                  name="trash-2"
                  size={13}
                  color={canDeletePage ? theme.palette.danger : theme.color.fg4}
                />
                <Text
                  style={[styles.deletePageText, canDeletePage && { color: theme.palette.danger }]}
                >
                  Delete page
                </Text>
              </Pressable>
            )}
          </View>
        </View>
        )}

        {/* ── Layers panel ──────────────────────────────────────────── */}
        {layerPanelOpen && (
          <>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setLayerPanelOpen(false)} />
            <View style={[styles.layerPanel, phoneLayout && styles.layerPanelPhone]}>
              <View style={styles.layerPanelHeader}>
                <Text style={styles.layerPanelTitle}>Layers</Text>
                <Text style={styles.layerPanelHint}>top of the list is on top</Text>
                <Pressable onPress={() => setLayerPanelOpen(false)} hitSlop={8}>
                  <Feather name="x" size={16} color={theme.color.fg2} />
                </Pressable>
              </View>
              <ScrollView>
                {(() => {
                  const stacked = [...currentPageItems].sort((a, b) => b.z - a.z);
                  return stacked.map((item, idx) => {
                  const toneKey = item.tone as keyof typeof SHOP_TONES;
                  const tone = SHOP_TONES[toneKey] ?? SHOP_TONES.sage;
                  const isSelected = item.id === selectedId;
                  const itemName =
                    item.kind === 'text'
                      ? (item.text || 'Text').trim() || 'Text'
                      : item.kind === 'photo'
                        ? 'Photo'
                        : item.kind === 'doodle'
                          ? 'Doodle'
                          : shopItems.find((s) => s.id === item.itemId)?.name ?? item.glyph;
                  // Move one step up (towards the top of the stack) or down.
                  // Buttons rather than drag-to-reorder: a tap can't be lost
                  // to the list's scrolling the way a drag gesture was.
                  const move = (step: -1 | 1) => {
                    const to = idx + step;
                    if (to < 0 || to >= stacked.length) return;
                    const ids = stacked.map((it) => it.id);
                    [ids[idx], ids[to]] = [ids[to], ids[idx]];
                    reorderLayers(ids);
                  };
                  return (
                    // The row is a plain View: only its left part selects the
                    // piece, so pressing an arrow never also selects it.
                    <View
                      key={item.id}
                      style={[styles.layerRow, isSelected && styles.layerRowActive]}
                    >
                      <Pressable
                        style={styles.layerRowPress}
                        onPress={() => { setSelectedId(item.id); setLayerPanelOpen(false); }}
                      >
                        <View style={[styles.layerThumb, { backgroundColor: item.flowerAsset ? theme.palette.cream : tone.bg }]}>
                          {item.flowerAsset ? (
                            <Image source={thumbSource(item.flowerAsset) as any} style={styles.layerThumbImg} resizeMode="contain" />
                          ) : (
                            <Feather name={item.glyph as any} size={13} color={tone.accent} />
                          )}
                        </View>
                        <Text style={styles.layerName} numberOfLines={1}>{itemName}</Text>
                      </Pressable>
                      {/* Restack: up brings it forward, down sends it back. */}
                      <Pressable
                        style={[styles.layerHandle, idx === 0 && styles.dimmed]}
                        onPress={() => move(-1)}
                        disabled={idx === 0}
                        hitSlop={4}
                        accessibilityLabel="Move up a layer"
                      >
                        <Feather name="chevron-up" size={20} color={theme.color.fg2} />
                      </Pressable>
                      <Pressable
                        style={[styles.layerHandle, idx === stacked.length - 1 && styles.dimmed]}
                        onPress={() => move(1)}
                        disabled={idx === stacked.length - 1}
                        hitSlop={4}
                        accessibilityLabel="Move down a layer"
                      >
                        <Feather name="chevron-down" size={20} color={theme.color.fg2} />
                      </Pressable>
                    </View>
                  );
                  });
                })()}
                {currentPageItems.length === 0 && (
                  <View style={styles.layerEmpty}>
                    <Text style={styles.layerEmptyText}>No items on this page</Text>
                  </View>
                )}
              </ScrollView>
            </View>
          </>
        )}

        {/* ── Collection drawer ─────────────────────────────────────── */}
        {drawerOpen && (
          <Pressable style={styles.drawerScrim} onPress={() => toggleDrawer(false)} />
        )}
        {!reading && (
        <Animated.View
          style={[
            styles.drawer,
            isPhone && styles.drawerCompact,
            phoneLayout && styles.drawerFull,
            phoneLayout && { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom },
            drawerAnimStyle,
          ]}
        >
          <View style={[styles.drawerHeader, phoneLayout && styles.drawerHeaderPhone]}>
            <View style={phoneLayout ? styles.drawerHeaderTitlePhone : undefined}>
              <Text style={styles.drawerEyebrow}>
                {drawerCat === UPLOADS_CAT
                  ? 'YOUR FILES'
                  : drawerCat === COLLECTIONS_CAT
                    ? 'YOUR COLLECTIONS'
                    : 'YOUR COLLECTION'}
              </Text>
              <Text style={styles.drawerTitle}>
                {drawerCat === UPLOADS_CAT
                  ? 'My Uploads'
                  : drawerCat === COLLECTIONS_CAT
                    ? 'Collections'
                    : RAIL_TABS.find((c) => c.id === drawerCat)?.label}
              </Text>
            </View>
            {/* Phone landscape is short: search and the shop button share the
                title row so the item grid gets the height. */}
            {phoneLayout && (
              drawerCat !== UPLOADS_CAT && drawerCat !== COLLECTIONS_CAT ? (
                <DrawerSearch query={drawerQuery} setQuery={setDrawerQuery} favourites={drawerCat === FAVOURITES_CAT} style={styles.drawerSearchHeader} />
              ) : (
                <View style={{ flex: 1 }} />
              )
            )}
            {phoneLayout && (
              <Button
                title="Browse the Shop"
                variant="secondary"
                style={styles.drawerShopHeader}
                textStyle={styles.drawerShopHeaderText}
                onPress={() => {
                  toggleDrawer(false);
                  router.push('/(tabs)/shop');
                }}
              />
            )}
            <View style={styles.drawerClose}>
              {drawerAddedTotal > 0 && (
                <Text style={styles.drawerAddedText} accessibilityLiveRegion="polite">
                  {drawerAddedTotal} added
                </Text>
              )}
              <Pressable
                style={styles.drawerCloseBtn}
                onPress={() => toggleDrawer(false)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Feather name="x" size={18} color={theme.palette.forest} />
              </Pressable>
            </View>
          </View>

          <DrawerBody
            open={drawerOpen}
            added={drawerAdded}
            shopItems={shopItems}
            drawerCat={drawerCat}
            setDrawerCat={setDrawerCat}
            placeItem={placeItem}
            pickUpload={pickUpload}
            placeUpload={placeUpload}
            hoveredCategory={hoveredCategory}
            setHoveredCategory={setHoveredCategory}
            query={drawerQuery}
            setQuery={setDrawerQuery}
            searchInHeader={phoneLayout}
          />

          {/* Shop CTA — more papers, stickers & seasonal packs (in the header on a phone) */}
          {!phoneLayout && (
          <View style={styles.drawerFooter}>
            <Button
              title="Browse the Shop"
              variant="secondary"
              onPress={() => {
                toggleDrawer(false);
                router.push('/(tabs)/shop');
              }}
            />
          </View>
          )}
        </Animated.View>
        )}

        {/* ── Text editor ───────────────────────────────────────────── */}
        {editingTextItem && (
          <TextEditorModal
            full={phoneLayout}
            item={editingTextItem}
            onChange={(patch) => updateTextItem(editingTextItem.id, patch)}
            onParagraph={(on) => setTextParagraph(editingTextItem, on)}
            onClose={closeTextEditor}
          />
        )}

        {/* ── Photo cropper ─────────────────────────────────────────── */}
        {cropEditItem && cropEditOriginal && (
          <PhotoCropper
            uri={cropEditOriginal}
            initial={cropEditItem.cropRect}
            flipped={!!cropEditItem.flipX}
            onCancel={() => setCropEditId(null)}
            onDone={(rect) => applyCrop(cropEditItem.id, rect)}
          />
        )}

        {/* ── Torn-edge picker ──────────────────────────────────────── */}
        {tornPickerItem && (
          <View style={styles.textModalScrim}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setTornPickerId(null)} />
            <View style={styles.tornCard}>
              <Text style={styles.textModalTitle}>Cut out</Text>
              <ScrollView contentContainerStyle={styles.cutScroll}>
                {/* Shape masks */}
                <Text style={styles.textModalLabel}>CUT TO A SHAPE</Text>
                <View style={styles.tornGrid}>
                  {CLIP_SHAPES.map((s) => {
                    const active = tornPickerItem.clipShape === s.key;
                    return (
                      <Pressable
                        key={s.key}
                        style={[styles.tornChip, active && styles.tornChipActive]}
                        onPress={() =>
                          handleSetClipShape(tornPickerItem.id, active ? undefined : s.key)
                        }
                      >
                        <View style={styles.tornPreview}>
                          {tornPickerItem.flowerAsset != null ? (
                            <ShapeMaskImage
                              source={tornPickerItem.flowerAsset}
                              w={80}
                              h={60}
                              shape={s.key}
                              focus={tornPickerItem.clipFocus}
                              id={`clipprev-${s.key}`}
                            />
                          ) : (
                            <Svg width={44} height={44} viewBox="0 0 100 100" preserveAspectRatio="none">
                              <SvgPath d={s.path} fill={theme.color.fg3} />
                            </Svg>
                          )}
                        </View>
                        <Text style={[styles.tornChipLabel, active && styles.tornChipLabelActive]}>
                          {s.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {/* Focal grid — only when a shape mask is active */}
                {tornPickerItem.clipShape && (
                  <>
                    <Text style={styles.textModalLabel}>MOVE THE ARTWORK — TAP WHAT SHOWS</Text>
                    <View style={styles.focusGrid}>
                      {CLIP_FOCI.map((row, ri) => (
                        <View key={ri} style={styles.focusRow}>
                          {row.map((f) => {
                            const active = (tornPickerItem.clipFocus ?? 'xMidYMid') === f;
                            return (
                              <Pressable
                                key={f}
                                style={[styles.focusCell, active && styles.focusCellActive]}
                                onPress={() => handleSetClipFocus(tornPickerItem.id, f)}
                              >
                                {tornPickerItem.flowerAsset != null && (
                                  <ShapeMaskImage
                                    source={tornPickerItem.flowerAsset}
                                    w={54}
                                    h={54}
                                    shape={tornPickerItem.clipShape as string}
                                    focus={f}
                                    id={`focus-${f}`}
                                  />
                                )}
                              </Pressable>
                            );
                          })}
                        </View>
                      ))}
                    </View>
                  </>
                )}

                {/* Torn paper edges */}
                <Text style={styles.textModalLabel}>OR A TORN PAPER EDGE</Text>
                <View style={styles.tornGrid}>
                  {TORN_STYLES.map((s) => {
                    const active =
                      !tornPickerItem.clipShape &&
                      ((tornPickerItem.tornEdge ?? 'none') === s.key ||
                        (s.key === 'none' && !tornPickerItem.tornEdge));
                    return (
                      <Pressable
                        key={s.key}
                        style={[styles.tornChip, active && styles.tornChipActive]}
                        onPress={() => handleSetTorn(tornPickerItem.id, s.key)}
                      >
                        {tornPickerItem.flowerAsset != null && s.key !== 'none' ? (
                          <View style={styles.tornPreview}>
                            <TornImage
                              source={tornPickerItem.flowerAsset}
                              w={80}
                              h={60}
                              style={s.key}
                              id={`prev-${s.key}`}
                            />
                          </View>
                        ) : (
                          <View style={[styles.tornPreview, styles.tornPreviewNone]}>
                            <Feather name="square" size={22} color={theme.color.fg3} />
                          </View>
                        )}
                        <Text style={[styles.tornChipLabel, active && styles.tornChipLabelActive]}>
                          {s.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </ScrollView>
              <View style={styles.textModalActions}>
                <Button title="Done" onPress={() => setTornPickerId(null)} />
              </View>
            </View>
          </View>
        )}

        {/* ── Template picker ───────────────────────────────────────── */}
        {templatePickerOpen && (
          <View style={styles.textModalScrim}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setTemplatePickerOpen(false)} />
            <View style={styles.templateCard}>
              <View style={styles.templateHeader}>
                <View>
                  <Text style={styles.drawerEyebrow}>START FROM A LAYOUT</Text>
                  <Text style={styles.textModalTitle}>Starter templates</Text>
                </View>
                <Pressable onPress={() => setTemplatePickerOpen(false)} hitSlop={8}>
                  <Feather name="x" size={20} color={theme.color.fg2} />
                </Pressable>
              </View>
              <Text style={styles.templateHint}>
                Drops editable pieces onto this page — move, restyle, or delete anything.
              </Text>
              <ScrollView contentContainerStyle={styles.templateGrid}>
                {JOURNAL_TEMPLATES.map((tpl) => {
                  const tone = SHOP_TONES[tpl.tone as keyof typeof SHOP_TONES] ?? SHOP_TONES.sage;
                  return (
                    <Pressable key={tpl.id} style={styles.templateTile} onPress={() => applyTemplate(tpl)}>
                      <View style={[styles.templateThumb, { backgroundColor: tone.bg }]}>
                        <Feather name={tpl.icon as any} size={30} color={tone.accent} />
                      </View>
                      <Text style={styles.templateName}>{tpl.name}</Text>
                      <Text style={styles.templateBlurb} numberOfLines={2}>{tpl.blurb}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        )}

        {/* ── Shape picker ─────────────────────────────────────────── */}
        {shapePickerOpen && (
          <View style={styles.textModalScrim}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setShapePickerOpen(false)} />
            <View style={[styles.templateCard, phoneLayout && styles.fullCard, phoneLayout && safePad]}>
              <View style={styles.templateHeader}>
                <View>
                  <Text style={styles.drawerEyebrow}>SOLID SHAPES</Text>
                  <Text style={styles.textModalTitle}>Add a shape</Text>
                </View>
                <Pressable onPress={() => setShapePickerOpen(false)} hitSlop={8}>
                  <Feather name="x" size={20} color={theme.color.fg2} />
                </Pressable>
              </View>

              {/* Fill colour for the shape */}
              <View style={styles.colorRow}>
                {TEXT_COLORS.map((c) => (
                  <Pressable
                    key={c}
                    style={[
                      styles.colorSwatch,
                      { backgroundColor: c },
                      c === theme.palette.cream && styles.colorSwatchLight,
                      c === shapeColor && styles.colorSwatchActive,
                    ]}
                    onPress={() => setShapeColor(c)}
                  />
                ))}
                <Pressable onPress={() => setShapeColorPickerOpen(true)}>
                  <LinearGradient
                    colors={['#ff0000', '#ffd400', '#00c853', '#00b8d4', '#2962ff', '#d500f9']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={[
                      styles.colorSwatch,
                      styles.customSwatch,
                      !(TEXT_COLORS as readonly string[]).includes(shapeColor) && styles.colorSwatchActive,
                    ]}
                  >
                    <Feather name="plus" size={15} color="#fff" />
                  </LinearGradient>
                </Pressable>
              </View>

              <ScrollView style={phoneLayout ? { flex: 1 } : undefined} contentContainerStyle={styles.shapeGrid}>
                {SHAPES.map((s) => (
                  <Pressable key={s.key} style={styles.shapeTile} onPress={() => addShape(s.key)}>
                    <Svg width={52} height={52} viewBox="0 0 100 100" preserveAspectRatio="none">
                      <SvgPath d={s.path} fill={shapeColor} />
                    </Svg>
                    <Text style={styles.shapeLabel}>{s.label}</Text>
                  </Pressable>
                ))}
                {PHOTO_RECTS.map((r) => (
                  <Pressable key={r.key} style={styles.shapeTile} onPress={() => addShape('rect', r.aspect)}>
                    <View style={styles.photoRectSlot}>
                      <Svg
                        width={r.aspect >= 1 ? 52 : 52 * r.aspect}
                        height={r.aspect >= 1 ? 52 / r.aspect : 52}
                        viewBox="0 0 100 100"
                        preserveAspectRatio="none"
                      >
                        <SvgPath d={shapePathFor('rect')} fill={shapeColor} />
                      </Svg>
                    </View>
                    <Text style={styles.shapeLabel}>{r.label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <Text style={styles.shapeHint}>
                Tip: select a shape and drag the bars on its sides to stretch it wider or taller.
              </Text>
            </View>
          </View>
        )}

        {/* Shape fill colour — custom picker from the shape panel */}
        <ColorPickerModal
          visible={shapeColorPickerOpen}
          value={shapeColor}
          onChange={setShapeColor}
          onClose={() => setShapeColorPickerOpen(false)}
          presets={TEXT_COLORS as unknown as string[]}
        />

        {/* Recolour a placed shape — from the toolbar pencil */}
        {colorEditId && (
          <ColorPickerModal
            visible
            value={pages[activePage - 1]?.items.find((i) => i.id === colorEditId)?.color ?? theme.palette.forest}
            onChange={(hex) => updateItemColorLive(colorEditId, hex)}
            onClose={commitColorEdit}
            presets={TEXT_COLORS as unknown as string[]}
          />
        )}

        {/* ── Soundscape player ────────────────────────────────────── */}
        <SoundscapeBar
          visible={showSoundPanel}
          onClose={() => setShowSoundPanel(false)}
          onPlayingChange={setSoundPlaying}
        />

        {/* ── First-run tour — steps through each feature ──────────── */}
        {showTips && !reading && <Tour steps={editorTour(tourRefs, phoneLayout)} onDone={dismissTips} />}

        {/* ── Purchase arrival ──────────────────────────────────────── */}
        {pendingDelivery.length > 0 && !reading && (
          <DeliveryOverlay
            items={pendingDelivery}
            onDone={() => {
              const first = pendingDelivery[0];
              const cat = EDITOR_CATEGORIES.find((c) => c.id === first?.category);
              if (cat) setDrawerCat(cat.id);
              clearPendingDelivery();
              toggleDrawer(true);
            }}
          />
        )}
      </Screen>
    </GestureHandlerRootView>
    </PageGeomContext.Provider>
  );
}

// ─── Soundscape bar ───────────────────────────────────────────────────────────

function SoundscapeBar({
  visible,
  onClose,
  onPlayingChange,
}: {
  visible: boolean;
  onClose: () => void;
  onPlayingChange?: (playing: boolean) => void;
}) {
  const [activeId, setActiveId] = useState<SoundscapeId | null>(null);
  useEffect(() => {
    onPlayingChange?.(activeId !== null);
  }, [activeId]);
  const player = useAudioPlayer(null);

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true }).catch(() => {});
  }, []);

  const pick = (id: SoundscapeId) => {
    const sc = SOUNDSCAPES.find((s) => s.id === id);
    if (!sc) return;
    if (activeId === id) {
      player.pause();
      setActiveId(null);
    } else {
      player.replace(sc.src);
      player.loop = true;
      player.play();
      setActiveId(id);
    }
  };

  const stop = () => {
    player.pause();
    setActiveId(null);
  };

  return (
    <View style={[soundStyles.wrap, !visible && { display: 'none' }]} pointerEvents={visible ? 'box-none' : 'none'}>
      <View style={soundStyles.bar}>
        <Text style={soundStyles.label}>Ambience</Text>
        <View style={soundStyles.buttons}>
          {SOUNDSCAPES.map((sc) => {
            const isActive = activeId === sc.id;
            return (
              <Pressable
                key={sc.id}
                style={[soundStyles.chip, isActive && soundStyles.chipActive]}
                onPress={() => pick(sc.id)}
              >
                <Feather name={sc.icon as any} size={15} color={isActive ? theme.palette.cream : theme.palette.forest} />
                <Text style={[soundStyles.chipLabel, isActive && soundStyles.chipLabelActive]}>{sc.label}</Text>
              </Pressable>
            );
          })}
          {activeId && (
            <Pressable style={soundStyles.stopBtn} onPress={stop}>
              <Feather name="volume-x" size={15} color={theme.palette.terracotta} />
            </Pressable>
          )}
        </View>
        <Pressable style={soundStyles.closeBtn} onPress={onClose}>
          <Feather name="x" size={14} color={theme.color.fg3} />
        </Pressable>
      </View>
    </View>
  );
}

const soundStyles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    bottom: 72,
    left: 64,
    right: 16,
    zIndex: 50,
    alignItems: 'center',
    pointerEvents: 'box-none',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    paddingHorizontal: 16,
    paddingVertical: 10,
    ...theme.shadow.lift,
  },
  label: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.4,
    color: theme.color.fg3,
    textTransform: 'uppercase',
    marginRight: 4,
  },
  buttons: { flexDirection: 'row', gap: 8, flex: 1 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.color.bg2,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  chipActive: {
    backgroundColor: theme.palette.forest,
    borderColor: theme.palette.forest,
  },
  chipLabel: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '500',
    color: theme.palette.forest,
  },
  chipLabelActive: { color: theme.palette.cream },
  stopBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: theme.color.bg2,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { backgroundColor: theme.color.bg2 },

  // Top bar
  topbar: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    backgroundColor: theme.color.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.color.bg1,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dimmed: { opacity: 0.45 },
  hidden: { opacity: 0 },
  nameWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  name: {
    fontFamily: theme.font.display,
    fontSize: 20,
    color: theme.color.fg1,
  },
  nameInput: {
    fontFamily: theme.font.display,
    fontSize: 20,
    color: theme.color.fg1,
    borderBottomWidth: 1.5,
    borderBottomColor: theme.palette.forest,
    paddingVertical: 2,
    minWidth: 160,
  },
  topRight: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  zoomBadge: {
    height: 28,
    paddingHorizontal: 10,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.color.bg1,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomText: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    fontWeight: '600',
    color: theme.color.fg2,
  },
  layersBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.color.bg1,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  soundBtn: { borderColor: theme.palette.forest },
  soundBtnActive: { backgroundColor: theme.palette.forest },
  soundTextActive: { color: theme.palette.cream },
  layersText: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '600',
    color: theme.color.fg1,
  },
  layersBtnActive: {
    backgroundColor: 'rgba(78,102,82,0.12)',
  },

  // Layers panel
  layerPanelPhone: { top: 8, maxHeight: '94%' },
  layerPanel: {
    position: 'absolute',
    top: 60,
    right: 0,
    width: 260,
    maxHeight: 420,
    backgroundColor: theme.color.surface,
    borderLeftWidth: 1,
    borderLeftColor: theme.palette.hairline,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairline,
    borderBottomLeftRadius: theme.radius.md,
    ...theme.shadow.card,
    zIndex: 150,
    elevation: 10,
  },
  layerPanelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  layerPanelTitle: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '600',
    color: theme.color.fg1,
  },
  layerRow: {
    height: LAYER_ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  layerRowActive: {
    backgroundColor: 'rgba(78,102,82,0.08)',
  },
  // Collections tab in the drawer
  colBackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  colBackText: {
    flex: 1,
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '700',
    color: theme.palette.forest,
  },
  colRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  colRowThumb: {
    width: 38,
    height: 38,
    borderRadius: theme.radius.xs,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.palette.cream,
    overflow: 'hidden',
  },
  colRowImg: { width: '100%', height: '100%' },
  colRowText: { flex: 1 },
  colRowName: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '600',
    color: theme.color.fg1,
  },
  colRowCount: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg3,
    marginTop: 1,
  },
  layerPanelHint: {
    flex: 1,
    fontSize: 10,
    color: theme.color.fg4,
    marginLeft: 8,
  },
  layerRowPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  layerHandle: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  layerThumb: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.xs,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  layerThumbImg: {
    width: '80%',
    height: '80%',
  },
  layerName: {
    flex: 1,
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg1,
  },
  layerActions: {
    flexDirection: 'row',
    gap: 2,
    flexShrink: 0,
  },
  layerBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  layerEmpty: {
    padding: 20,
    alignItems: 'center',
  },
  layerEmptyText: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
  },

  // Body layout
  body: { flex: 1, flexDirection: 'row' },

  // Page strip
  strip: {
    width: 68,
    borderRightWidth: 1,
    borderRightColor: theme.palette.hairlineSoft,
    backgroundColor: theme.color.bg1,
  },
  stripScroll: { padding: 10, gap: 8, alignItems: 'center' },
  thumb: {
    width: 46,
    height: 58,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbActive: {
    backgroundColor: theme.palette.forest,
    borderColor: theme.palette.forestDeep,
  },
  thumbNum: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    fontWeight: '600',
    color: theme.color.fg2,
  },
  thumbNumActive: { color: theme.palette.cream },
  thumbTag: {
    fontFamily: theme.font.ui,
    fontSize: 7,
    letterSpacing: 1,
    color: theme.color.fg4,
    marginTop: 2,
  },
  thumbAdd: {
    width: 46,
    height: 58,
    borderRadius: theme.radius.xs,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  thumbCount: {
    fontFamily: theme.font.ui,
    fontSize: 9,
    color: theme.color.fg4,
  },

  // Canvas area — clips the zoomed spread so it can never overlap the page
  // strip, top bar, or toolbar; scrolling lives in the nested ScrollViews.
  canvasArea: {
    flex: 1,
    overflow: 'hidden',
  },
  canvasScroll: { flex: 1 },
  canvasScrollVContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  canvasScrollHContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: CANVAS_PAD,
  },
  spreadContainer: {
    // Fixed layout box (SPREAD × baseScale); zoom only changes the transform.
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
  spreadScaled: {
    // Default transform origin (center): scaling keeps the spread centered.
    ...theme.shadow.card,
  },
  exportMark: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    paddingHorizontal: 8,
    paddingTop: 2,
    paddingBottom: 3,
    borderRadius: 10,
    backgroundColor: 'rgba(250,245,236,0.75)',
    alignItems: 'flex-end',
    zIndex: 50,
  },
  exportMarkMadeWith: {
    fontFamily: 'Caveat',
    fontSize: 9,
    lineHeight: 10,
    color: theme.color.fg2,
  },
  exportMarkRow: { flexDirection: 'row', alignItems: 'baseline', gap: 2 },
  exportMarkWord: {
    fontFamily: theme.font.display,
    fontSize: 10,
    lineHeight: 12,
    color: theme.color.fg1,
  },
  exportMarkAmp: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 11,
    lineHeight: 12,
    color: theme.palette.terracotta,
  },
  toolbarLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'visible',
    zIndex: 100,
    elevation: 10,
  },
  spreadInner: {
    flexDirection: 'row',
    borderRadius: theme.radius.sm,
    overflow: 'hidden',
  },

  // Pages
  page: { flex: 1, overflow: 'hidden', position: 'relative' },
  pageLeft: {},
  pageRight: {},
  // The average colour of page_paper.jpg, so nothing flashes while it loads.
  paper: { backgroundColor: '#F6EEDD' },
  leather: {
    backgroundColor: '#5A3D26',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  spineShadow: {
    width: 3,
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
  monogram: {
    width: 84,
    height: 84,
    borderRadius: 42,
    borderWidth: 2,
    borderColor: 'rgba(255,253,246,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monogramText: {
    fontFamily: theme.font.display,
    fontSize: 26,
    color: 'rgba(255,253,246,0.65)',
  },
  leatherLabel: {
    fontFamily: theme.font.ui,
    fontSize: 9,
    letterSpacing: 2.4,
    color: 'rgba(255,253,246,0.45)',
  },
  pageNo: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg4,
  },

  // Placed items
  itemFill: { flex: 1 },
  itemInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.xs,
  },
  itemImage: {
    width: '96%',
    height: '96%',
  },

  // Selection frame + handles (Canva-style)
  selectionFrame: {
    position: 'absolute',
    top: -3,
    left: -3,
    right: -3,
    bottom: -3,
    borderWidth: 1.5,
    borderColor: theme.palette.forest,
    borderRadius: 3,
  },
  handleTouch: {
    // 24px touch target centered on the frame corner; visible dot is 12px.
    position: 'absolute',
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
    cursor: 'pointer',
  },
  handleDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: theme.palette.cream,
    borderWidth: 1.5,
    borderColor: theme.palette.forest,
    ...theme.shadow.tape,
  },
  /** Side handles are pills along their edge, so they read as "stretch". */
  sideDotH: { width: 20, height: 8, borderRadius: 4 },
  sideDotV: { width: 8, height: 20, borderRadius: 4 },
  rotateHandleWrap: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 20,
  },
  rotateStem: {
    width: 1.5,
    height: ROTATE_STEM,
    backgroundColor: theme.palette.forest,
  },
  rotateHandle: {
    width: ROTATE_KNOB,
    height: ROTATE_KNOB,
    borderRadius: ROTATE_KNOB / 2,
    backgroundColor: theme.color.surface,
    borderWidth: 1.5,
    borderColor: theme.palette.forest,
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    ...theme.shadow.paper,
  },

  // Page flip
  flipPage: {
    position: 'absolute',
    top: 0,
    backfaceVisibility: 'hidden',
    zIndex: 10,
    ...theme.shadow.card,
  },
  flipShade: {
    backgroundColor: theme.palette.charcoal,
  },

  // Item toolbar
  toolbar: {
    position: 'absolute',
    flexDirection: 'row',
    backgroundColor: theme.color.surface,
    borderRadius: 20,
    padding: 4,
    gap: 2,
    ...theme.shadow.card,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  toolBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
  },
  toolbarTip: {
    position: 'absolute',
    bottom: '100%',
    marginBottom: 6,
    alignSelf: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(43,38,33,0.92)',
    zIndex: 50,
  },
  toolbarTipText: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    fontWeight: '600',
    color: theme.palette.cream,
  },
  toolDivider: {
    width: 1,
    height: 24,
    backgroundColor: theme.palette.hairlineSoft,
    alignSelf: 'center',
    marginHorizontal: 2,
  },
  toolDanger: {},

  // Page nav
  pageNavPhoneLeft: { left: 14, top: 'auto', bottom: 10, marginTop: 0 },
  pageNavPhoneRight: { right: 24, top: 'auto', bottom: 10, marginTop: 0 },

  // Phone layout — floating controls instead of the top bar and page strip
  phoneRail: { position: 'absolute', top: 10, left: 14, gap: 10, zIndex: 40 },
  phoneBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,253,246,0.94)',
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadow.paper,
  },
  phoneBtnActive: { backgroundColor: theme.palette.forest, borderColor: 'transparent' },
  phoneMenu: {
    position: 'absolute',
    top: 10,
    left: 68,
    right: 88,
    zIndex: 160,
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    paddingVertical: 8,
    gap: 6,
    ...theme.shadow.lift,
  },
  phoneMenuName: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, minHeight: 32 },
  phoneMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10 },
  phonePageBtn: {
    position: 'absolute',
    left: 14,
    bottom: 64,
    zIndex: 40,
    width: 44,
    height: 50,
    borderRadius: 14,
    backgroundColor: 'rgba(255,253,246,0.94)',
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadow.paper,
  },
  phonePageNum: { fontFamily: theme.font.ui, fontSize: 15, fontWeight: '700', color: theme.color.fg1 },
  phonePageOf: { fontFamily: theme.font.ui, fontSize: 9, color: theme.color.fg3, marginTop: -1 },

  // Reader
  reader: { flex: 1 },
  readerStage: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  readerArrow: { position: 'absolute', top: '50%', marginTop: -22 },
  readerCount: { position: 'absolute', left: 8, top: 10, width: 44, alignItems: 'center' },
  readerClose: { position: 'absolute', right: 8, top: 10 },
  readerEmpty: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 24,
    alignItems: 'center',
  },
  readerEmptyText: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 17,
    color: theme.color.fg1,
    backgroundColor: 'rgba(255,253,246,0.94)',
    borderRadius: theme.radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 8,
    overflow: 'hidden',
  },

  phonePicker: {
    position: 'absolute',
    left: 68,
    right: 88,
    bottom: 10,
    zIndex: 160,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    padding: 8,
    gap: 8,
    ...theme.shadow.lift,
  },
  phonePickerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  phonePickerChip: {
    width: 40,
    height: 46,
    borderRadius: theme.radius.xs,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phonePickerAdd: { borderStyle: 'dashed', borderWidth: 1.5 },
  phonePickerDelete: {
    width: 40,
    height: 46,
    borderRadius: theme.radius.xs,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: 1,
    borderLeftColor: theme.palette.hairlineSoft,
  },
  pageNav: {
    position: 'absolute',
    top: '50%',
    marginTop: -22,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,253,246,0.92)',
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Delete page
  deletePageBtn: {
    position: 'absolute',
    bottom: 14,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: theme.radius.pill,
    backgroundColor: 'rgba(255,253,246,0.85)',
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  deletePageText: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: theme.color.fg4,
  },

  // FAB
  fab: {
    position: 'absolute',
    top: 18,
    right: 18,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: theme.palette.forest,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadow.lift,
  },

  // Drawer
  drawerScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(43,42,40,0.35)',
  },
  drawer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 408,
    backgroundColor: theme.color.surface,
    borderLeftWidth: 1,
    borderLeftColor: theme.palette.hairline,
    ...theme.shadow.lift,
  },
  drawerCompact: { width: 340 },
  // Phone: the drawer covers the whole editor, closed with its ✕.
  // Pinned to BOTH edges: a percentage width is measured inside the safe-area
  // margins on a notched iPhone, which left a strip uncovered on the right.
  drawerFull: { left: 0, right: 0, width: 'auto', borderLeftWidth: 0, zIndex: 200 },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 18,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  // Phone: one slim row holds the title, search, shop button and ✕.
  drawerHeaderPhone: { paddingVertical: 8, paddingHorizontal: 14, gap: 12 },
  drawerHeaderTitlePhone: { flexShrink: 0 },
  drawerClose: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 0 },
  drawerCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerAddedText: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    fontWeight: '600',
    color: theme.palette.forest,
  },
  drawerSearchHeader: { flex: 1, margin: 0, marginBottom: 0 },
  drawerShopHeader: { minHeight: 38, paddingVertical: 0, paddingHorizontal: 16 },
  drawerShopHeaderText: { fontSize: 13 },
  drawerEyebrow: {
    fontFamily: theme.font.ui,
    fontSize: 9,
    letterSpacing: 2.2,
    color: theme.color.fg3,
    fontWeight: '600',
  },
  drawerTitle: {
    fontFamily: theme.font.display,
    fontSize: 19,
    color: theme.color.fg1,
    marginTop: 2,
  },
  drawerBody: { flex: 1, flexDirection: 'row', alignItems: 'stretch' },
  drawerLeft: { flex: 1, minWidth: 0 },
  drawerSearch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    margin: 12,
    marginBottom: 6,
    paddingHorizontal: 12,
    height: 38,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.color.bg1,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  drawerSearchInput: {
    flex: 1,
    fontFamily: theme.font.ui,
    fontSize: 13,
    color: theme.color.fg1,
    paddingVertical: 0,
  },
  drawerSectionLabel: {
    fontFamily: theme.font.ui,
    fontSize: 9,
    letterSpacing: 2,
    fontWeight: '600',
    color: theme.color.fg3,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 4,
  },
  drawerSectionDivider: {
    height: 1,
    backgroundColor: theme.palette.hairlineSoft,
    marginHorizontal: 14,
    marginTop: 8,
  },
  drawerGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    padding: 14,
  },
  drawerEmpty: { flexGrow: 1 },
  lockedBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(255,253,246,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerMore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'center',
    marginTop: 10,
    marginBottom: 4,
    paddingVertical: 9,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.palette.hairlineSoft,
    backgroundColor: theme.palette.cream,
  },
  drawerMoreText: {
    fontSize: 12,
    fontWeight: '600',
    color: theme.palette.forest,
  },
  drawerEmptyInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 8,
  },
  drawerEmptyText: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '600',
    color: theme.color.fg3,
    textAlign: 'center',
  },
  drawerEmptyHint: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg4,
    textAlign: 'center',
  },
  tile: {
    width: 78,
    height: 92,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tileNew: {
    borderWidth: 2,
    borderColor: theme.palette.terracotta,
  },
  // Bottom corner: NEW and the upload tile's ✕ already use the top right.
  addedBadge: {
    position: 'absolute',
    bottom: 4,
    right: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minWidth: 18,
    height: 18,
    justifyContent: 'center',
    paddingHorizontal: 4,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.palette.forest,
  },
  addedBadgeText: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    fontWeight: '700',
    color: theme.palette.cream,
  },
  // Top left, the one corner NEW and the placed tick leave free.
  tileHeart: {
    position: 'absolute',
    top: 3,
    left: 3,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(255,253,246,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileFlower: { width: '92%', height: '92%' },
  tileNewTag: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: theme.palette.terracotta,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  tileNewText: {
    fontFamily: theme.font.ui,
    fontSize: 7,
    letterSpacing: 1,
    color: theme.palette.cream,
    fontWeight: '700',
  },
  tabRail: {
    width: 44,
    flexGrow: 0,
    flexShrink: 0,
    borderLeftWidth: 1,
    borderLeftColor: theme.palette.hairlineSoft,
  },
  tabRailContent: { paddingVertical: 8, alignItems: 'center', gap: 2 },
  // "More below" hint at the foot of the rail when it doesn't all fit.
  tabRailMore: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.surface,
    opacity: 0.92,
  },
  tabWrapper: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tab: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabActive: { backgroundColor: 'rgba(78,102,82,0.12)' },
  tabRailDivider: {
    width: 20,
    height: 1,
    backgroundColor: theme.palette.hairlineSoft,
    marginVertical: 6,
  },
  // ── My Uploads ──────────────────────────────────────────────────────────
  uploadsIntro: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
    lineHeight: 17,
    paddingHorizontal: 14,
    paddingTop: 12,
  },
  uploadsEmpty: { paddingHorizontal: 24, paddingBottom: 20, alignItems: 'center' },
  // Plainer than a shop tile: neutral surface, thin border, no tone or tags.
  uploadTile: {
    width: 78,
    height: 92,
    borderRadius: theme.radius.sm,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    backgroundColor: theme.color.surface,
    overflow: 'hidden',
  },
  uploadTilePress: { flex: 1 },
  uploadThumb: { width: '100%', height: '100%' },
  uploadRemove: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(43,38,33,0.66)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  uploadAddTile: {
    width: 78,
    height: 92,
    borderRadius: theme.radius.sm,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  uploadAddLabel: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    color: theme.color.fg3,
    fontWeight: '600',
  },
  // Tile wrapper for item tooltip positioning
  tileWrapper: {
    position: 'relative',
  },
  // Hovered tile floats above its neighbours so the tooltip isn't covered.
  tileWrapperHovered: {
    zIndex: 200,
    elevation: 20,
  },
  // Category tooltip (appears to the LEFT of the tab rail icon)
  catTooltip: {
    position: 'absolute',
    right: 40,
    top: '50%',
    marginTop: -13,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: theme.radius.sm,
    ...theme.shadow.card,
    zIndex: 200,
    whiteSpace: 'nowrap',
  } as any,
  // Item name tooltip (appears BELOW the tile)
  itemTooltip: {
    position: 'absolute',
    top: '100%',
    left: '50%',
    marginLeft: -70,
    width: 140,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: theme.radius.sm,
    ...theme.shadow.card,
    zIndex: 200,
    alignItems: 'center',
    marginTop: 4,
  },
  tooltipText: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg1,
  },
  // Collection name under the item name in the item tooltip.
  tooltipSub: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg3,
    textAlign: 'center',
    marginTop: 2,
  },
  drawerFooter: {
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: theme.palette.hairlineSoft,
    backgroundColor: theme.color.surface,
  },

  // Text items
  textItemInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    // The box follows the text, but during a resize the two are briefly out of
    // step — better to spill for a frame than to clip a letter.
    overflow: 'visible',
  },
  textItem: {
    textAlign: 'center',
    width: '100%',
  },
  // Invisible, laid out wide so nothing wraps except at a typed return.
  textMeasure: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: TEXT_MEASURE_W,
    alignItems: 'flex-start',
    opacity: 0,
  },

  // Photo items
  photoInner: {
    flex: 1,
    borderRadius: theme.radius.xs,
    overflow: 'hidden',
    backgroundColor: theme.palette.cream,
  },
  photoImage: {
    width: '100%',
    height: '100%',
  },
  tornFill: {
    flex: 1,
  },
  tornCard: {
    width: '86%',
    maxWidth: 460,
    maxHeight: '86%',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    padding: 18,
    ...theme.shadow.lift,
  },
  cutScroll: { gap: 4, paddingBottom: 4 },
  focusGrid: { gap: 4, marginTop: 8, alignSelf: 'flex-start' },
  focusRow: { flexDirection: 'row', gap: 4 },
  focusCell: {
    width: 54,
    height: 54,
    borderRadius: theme.radius.xs,
    overflow: 'hidden',
    backgroundColor: theme.color.bg2,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  focusCellActive: { borderColor: theme.palette.forest },
  tornGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 8,
  },
  tornChip: {
    width: '30%',
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: theme.radius.sm,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  tornChipActive: {
    borderColor: theme.palette.forest,
    backgroundColor: theme.color.bg1,
  },
  tornPreview: {
    width: 80,
    height: 60,
    borderRadius: theme.radius.xs,
    overflow: 'hidden',
    backgroundColor: theme.color.bg2,
  },
  tornPreviewNone: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  tornChipLabel: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg2,
    marginTop: 5,
    textAlign: 'center',
  },
  tornChipLabelActive: {
    color: theme.palette.forest,
    fontWeight: '700',
  },

  // Mini floating tools (text / photo / pen) stacked under the FAB
  miniFab: {
    position: 'absolute',
    right: 23,
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadow.card,
  },
  miniFabActive: {
    backgroundColor: theme.palette.forest,
    borderColor: theme.palette.forestDeep,
  },
  penLayer: {
    zIndex: 120,
    elevation: 12,
  },
  penPanel: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    backgroundColor: 'rgba(43,42,40,0.88)',
    borderRadius: theme.radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    maxWidth: 520,
  },
  penOptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  penOptDivider: {
    width: 1,
    height: 18,
    backgroundColor: 'rgba(255,253,246,0.25)',
    marginHorizontal: 2,
  },
  penSwatch: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  penSwatchLight: {
    borderWidth: 1,
    borderColor: 'rgba(43,42,40,0.3)',
  },
  penSwatchActive: {
    borderWidth: 2,
    borderColor: theme.palette.cream,
  },
  penCustomSwatch: { alignItems: 'center', justifyContent: 'center' },
  penSizeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  penSizeLabel: {
    fontSize: 9,
    letterSpacing: 1,
    color: theme.color.fg2,
    fontWeight: '700',
  },
  penSizeTrack: {
    flex: 1,
    height: 26,
    justifyContent: 'center',
    borderRadius: 13,
    backgroundColor: 'rgba(43,38,33,0.08)',
    overflow: 'visible',
  },
  penSizeFill: {
    position: 'absolute',
    left: 0,
    top: 11,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.palette.forest,
  },
  penSizeKnob: {
    position: 'absolute',
    width: 18,
    height: 18,
    marginLeft: -9,
    borderRadius: 9,
    backgroundColor: theme.palette.cream,
    borderWidth: 2,
    borderColor: theme.palette.forest,
  },
  penSizeInput: {
    width: 44,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(43,38,33,0.15)',
    backgroundColor: theme.palette.cream,
    textAlign: 'center',
    fontSize: 13,
    color: theme.color.fg1,
    paddingVertical: 0,
  },
  penHintText: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: 'rgba(255,253,246,0.7)',
    textAlign: 'center',
  },
  toolBtnActive: {
    backgroundColor: 'rgba(78,102,82,0.12)',
  },

  // Text editor modal
  textModalScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(43,42,40,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 300,
    elevation: 20,
  },
  /** Fills the screen above the keyboard, so the card always fits beside it. */
  textModalAvoid: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 12,
  },
  textModalCard: {
    width: 560,
    maxWidth: '92%',
    flexShrink: 1,
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    padding: 20,
    gap: 10,
    ...theme.shadow.lift,
  },
  textModalTitle: {
    fontFamily: theme.font.display,
    fontSize: 20,
    color: theme.color.fg1,
  },
  textModalCardWide: { width: 860 },
  textModalInput: {
    fontSize: 20,
    textAlignVertical: 'top',
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.bg1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  textModalLabel: {
    fontFamily: theme.font.ui,
    fontSize: 9,
    letterSpacing: 2,
    fontWeight: '600',
    color: theme.color.fg3,
    marginTop: 4,
  },
  textSizeHint: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
    lineHeight: 17,
    marginTop: 2,
  },
  textFitHint: { color: theme.palette.terracotta, fontWeight: '600' },
  textSizeValue: {
    minWidth: 26,
    textAlign: 'center',
    alignSelf: 'center',
    fontFamily: theme.font.ui,
    fontSize: 14,
    color: theme.color.fg1,
  },
  textModeBtn: {
    flex: 1,
    height: 34,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    borderColor: theme.color.bg3,
    backgroundColor: theme.color.bg1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textModeLabel: { fontFamily: theme.font.ui, fontSize: 13, color: theme.color.fg1 },
  textCtrlRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  textCtrlGroup: {
    flexDirection: 'row',
    gap: 6,
  },
  textCtrlBtn: {
    width: 34,
    height: 30,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    borderColor: theme.color.bg3,
    backgroundColor: theme.color.bg1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCtrlBtnActive: {
    backgroundColor: theme.palette.forest,
    borderColor: theme.palette.forest,
  },
  textCtrlGlyph: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    color: theme.color.fg1,
  },
  textCtrlGlyphActive: {
    color: theme.palette.cream,
  },
  sizeChip: {
    paddingHorizontal: 12,
    height: 30,
    borderRadius: theme.radius.xs,
    borderWidth: 1,
    borderColor: theme.color.bg3,
    backgroundColor: theme.color.bg1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  sizeChipLabel: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg1,
  },
  fontRow: {
    gap: 8,
    paddingVertical: 2,
  },
  fontChip: {
    width: 64,
    paddingVertical: 8,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    backgroundColor: theme.color.bg1,
    alignItems: 'center',
    gap: 2,
  },
  fontChipActive: {
    borderColor: theme.palette.forest,
    backgroundColor: 'rgba(78,102,82,0.10)',
  },
  fontChipSample: {
    fontSize: 22,
    color: theme.color.fg1,
    lineHeight: 26,
  },
  fontChipLabel: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    color: theme.color.fg3,
  },
  fontChipLabelActive: {
    color: theme.palette.forest,
    fontWeight: '700',
  },
  colorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  colorSwatch: {
    width: 30,
    height: 30,
    borderRadius: 15,
  },
  colorSwatchLight: {
    borderWidth: 1,
    borderColor: theme.palette.hairline,
  },
  colorSwatchActive: {
    borderWidth: 3,
    borderColor: theme.palette.forest,
  },
  customSwatch: { alignItems: 'center', justifyContent: 'center' },
  textFullCard: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: theme.color.surface,
    paddingHorizontal: 24,
    paddingVertical: 14,
    gap: 10,
  },
  textFullInner: { flex: 1, gap: 10 },
  textBodySide: { flexDirection: 'row', gap: 18, height: 360, flexShrink: 1 },
  textBodyStacked: { gap: 10, flexShrink: 1 },
  textInputSide: { flex: 1 },
  textInputStacked: { height: 280, minHeight: 80, flexShrink: 1 },
  textInputPhone: { fontSize: 18 },
  textStackedControls: { flexGrow: 0, flexShrink: 0 },
  textFullSide: { width: 300, flexGrow: 0 },
  fullDone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.palette.forest,
  },
  fullDoneText: { fontFamily: theme.font.ui, fontSize: 14, fontWeight: '600', color: theme.palette.cream },
  textModalActions: {
    marginTop: 8,
  },

  // First-run tips
  tipsCard: {
    width: 420,
    maxWidth: '92%',
    maxHeight: '88%',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    padding: 22,
    gap: 6,
    ...theme.shadow.lift,
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
  },
  tipIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(78,102,82,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipLabel: {
    flex: 1,
    fontFamily: theme.font.ui,
    fontSize: 13,
    color: theme.color.fg2,
    lineHeight: 18,
  },

  // Template picker
  /** Phone: a panel that fills the editor (inside the safe area). */
  fullCard: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 'auto',
    maxWidth: '100%',
    height: 'auto',
    maxHeight: '100%',
    borderRadius: 0,
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  templateCard: {
    width: 560,
    maxWidth: '92%',
    maxHeight: '84%',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    padding: 20,
    ...theme.shadow.lift,
  },
  templateHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  templateHint: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
    marginTop: 6,
    marginBottom: 12,
  },
  templateGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  templateTile: {
    width: 158,
    gap: 6,
  },
  templateThumb: {
    width: '100%',
    height: 96,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  templateName: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    fontWeight: '600',
    color: theme.color.fg1,
  },
  templateBlurb: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg3,
    lineHeight: 15,
  },
  shapeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
    paddingTop: 6,
  },
  shapeTile: {
    width: 84,
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.palette.hairlineSoft,
  },
  shapeLabel: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.color.fg3,
  },
  /** Keeps photo-rectangle previews in the same 52px box as the other shapes. */
  photoRectSlot: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shapeHint: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
    paddingTop: 12,
  },

  // Delivery / unboxing overlay
  deliveryScrimWrap: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 400,
    elevation: 24,
  },
  deliveryBackdrop: {
    backgroundColor: 'rgba(43,42,40,0.55)',
  },
  deliveryReveal: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 24,
  },
  deliveryEyebrow: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    letterSpacing: 2.8,
    fontWeight: '600',
    color: theme.palette.cream,
    opacity: 0.8,
  },
  deliveryTitle: {
    fontFamily: theme.font.display,
    fontSize: 30,
    color: theme.palette.cream,
    textAlign: 'center',
  },
  deliveryItemRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 16,
    marginTop: 8,
  },
  deliveryTile: {
    alignItems: 'center',
    gap: 6,
    width: 96,
  },
  deliveryTileArt: {
    width: 88,
    height: 100,
    borderRadius: theme.radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    ...theme.shadow.tape,
  },
  deliveryTileImg: { width: '88%', height: '88%' },
  deliveryTileLabel: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    color: theme.palette.cream,
    textAlign: 'center',
  },
  deliverySub: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 15,
    color: theme.palette.cream,
    opacity: 0.85,
    marginTop: 6,
    textAlign: 'center',
  },
  deliveryBox: {
    position: 'absolute',
    width: 150,
    height: 120,
    backgroundColor: '#C4A377',
    borderRadius: theme.radius.sm,
    ...theme.shadow.lift,
  },
  deliveryBoxLid: {
    position: 'absolute',
    left: -4,
    right: -4,
    top: -2,
    height: 36,
    backgroundColor: '#D3B289',
    borderRadius: theme.radius.sm,
  },
  deliveryBoxStringV: {
    position: 'absolute',
    left: '50%',
    marginLeft: -2,
    top: -6,
    bottom: 0,
    width: 4,
    backgroundColor: theme.palette.espresso,
  },
  deliveryBoxStringH: {
    position: 'absolute',
    top: '52%',
    left: 0,
    right: 0,
    height: 4,
    backgroundColor: theme.palette.espresso,
  },
  deliveryBoxStamp: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    width: 38,
    height: 46,
    backgroundColor: theme.palette.cream,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: theme.palette.terracotta,
    borderRadius: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deliveryBoxStampText: {
    fontFamily: theme.font.display,
    fontSize: 14,
    color: theme.palette.terracotta,
    transform: [{ rotate: '-10deg' }],
  },
});
