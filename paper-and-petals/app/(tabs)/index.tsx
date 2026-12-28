import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import { Screen } from '../../src/components/Screen';
import { Wordmark } from '../../src/components/Wordmark';
import { theme } from '../../src/theme/theme';
import { useAppStore, type Journal } from '../../src/store/app';
import { coverSource, coversFor } from '../../src/data/covers';
import type { PageSizeKey } from '../../src/data/pageSizes';
import { promptOfTheDay } from '../../src/data/prompts';
import { screen, track } from '../../src/lib/analytics';
import { askToTrack, logFirstJournal } from '../../src/lib/metaAds';
import { hasSeenHomeTour, markHomeTourSeen } from '../../src/lib/storage';
import { Tour, type TourStep } from '../../src/components/Tour';

// SCR-05 Home Screen. Toca-Boca-style journal carousel.
// Central featured journal with smaller neighbours peeking on either side.
// Arrows + swipe advance the active index; tapping any journal opens it in
// the editor. Top-left: logo + wordmark. Top-right: Shop and Settings.

const logoSage = require('../../assets/logos/logo_sage.png');

// Base cover aspect ratio (300:420); actual size is computed responsively.
const CARD_W = 300;
const CARD_H = 420;

// The Read button sits above the featured journal. Cover art is drawn with a
// clear margin inside its card; this is the smallest of them, as a share of the
// card's height, so the button clears every cover.
const COVER_TOP_MARGIN = 0.06;
const READ_BTN_H = 46;
const CAROUSEL_TOP = 96;
const CAROUSEL_BOTTOM = 60;

type HomeTourRefs = {
  shop: React.RefObject<View | null>;
  library: React.RefObject<View | null>;
  prompt: React.RefObject<View | null>;
};

/**
 * First-open tour of the home screen. Rings are measured around the real
 * buttons (see Tour), so they fit the iPad's labelled buttons and the iPhone's
 * round ones alike.
 */
const homeTour = (r: HomeTourRefs, insets: EdgeInsets): TourStep[] => [
  {
    icon: 'book',
    title: 'Your bookshelf',
    body: 'Each leather journal is a scrapbook of your own. Swipe through them and tap one to open it — or start a fresh journal from the last slot.',
    card: { top: '32%', left: '50%', width: 340, marginLeft: -170 },
  },
  {
    icon: 'shopping-bag',
    title: 'The shop',
    body: 'Browse curated collections of papers, stickers and treasures. There’s a free starter set, and new collections arrive every week.',
    targets: [r.shop],
    card: { top: insets.top + 100, right: 24 },
  },
  {
    icon: 'download',
    title: 'My library',
    body: 'A Studio subscription unlocks every collection in the app. Buy a collection outright and it’s yours forever — you can even download the high-res art here for printing at home.',
    targets: [r.library],
    card: { top: insets.top + 100, right: 24 },
  },
  {
    icon: 'feather',
    title: 'A little prompt',
    body: 'Every day brings a gentle crafting prompt down here — a nudge when you don’t know what to make.',
    targets: [r.prompt],
    card: { bottom: insets.bottom + 100, left: '50%', width: 340, marginLeft: -170 },
  },
];

export default function HomeScreen() {
  const router = useRouter();
  const journals = useAppStore((s) => s.journals);
  const addJournal = useAppStore((s) => s.addJournal);

  useEffect(() => {
    screen('Home');
    // New people were asked on the way out of Welcome; this reaches everyone who
    // already had the app.
    askToTrack();
  }, []);

  // First-open tour — shown once, then remembered.
  const [showTour, setShowTour] = useState(false);
  useEffect(() => {
    hasSeenHomeTour().then((seen) => {
      if (!seen) setShowTour(true);
    });
  }, []);
  const dismissTour = () => {
    setShowTour(false);
    markHomeTourSeen();
    track('home_tour_done');
  };

  const [active, setActive] = useState(0);
  const [pickingCover, setPickingCover] = useState(false);
  const dragDX = useRef(new Animated.Value(0)).current;
  const dragState = useRef({ dragging: false, lastDX: 0 });
  const { width, height } = useWindowDimensions();
  // The brand row, buttons, prompt and dots are absolutely positioned, so
  // Screen's SafeAreaView padding doesn't move them. Offset them by hand so
  // the iPhone status bar and home indicator don't cover them.
  const insets = useSafeAreaInsets();
  const compact = height < 560;
  // iPhone held upright: no room for the name and three labelled buttons.
  const narrow = width < 600;
  // Small iPhone on its side: Read shares the top row, so the three buttons
  // drop their labels to make room for it.
  const iconsOnly = narrow || (compact && width < 800);
  const tourRefs: HomeTourRefs = {
    shop: useRef<View>(null),
    library: useRef<View>(null),
    prompt: useRef<View>(null),
  };

  // Size the cover to ~74% of the screen height (kept in the 300:420 aspect and
  // never wider than the screen) so journals feel substantial on large tablets
  // instead of floating small. Neighbours step by most of a card width.
  const cardH = Math.round(Math.min(height * 0.74, width * 0.9 * (CARD_H / CARD_W)));
  const cardW = Math.round(cardH * (CARD_W / CARD_H));
  const step = Math.round(cardW * 0.9);

  const next = () => setActive((a) => Math.min(a + 1, journals.length - 1));
  const prev = () => setActive((a) => Math.max(a - 1, 0));

  const openJournal = (j: Journal) => {
    if (Math.abs(dragState.current.lastDX) > 5) return; // swipe, not tap
    if (j.isNew) {
      // Choosing the page size and cover first, then create + open the journal.
      setPickingCover(true);
    } else {
      track('journal_opened', { journalId: j.id });
      router.push(`/editor/${j.id}`);
    }
  };

  const readJournal = (j: Journal) => {
    track('journal_read', { journalId: j.id, from: 'home' });
    router.push(`/editor/${j.id}?mode=read`);
  };

  const createWithCover = (coverKey: string, pageSize: PageSizeKey) => {
    setPickingCover(false);
    const created = addJournal(coverKey, pageSize);
    track('journal_created', { journalId: created.id, pageSize });
    logFirstJournal();
    track('journal_opened', { journalId: created.id });
    router.push(`/editor/${created.id}`);
  };

  // Swipe: only treat as a drag past a small threshold so taps still land.
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => {
        dragState.current.dragging = true;
      },
      onPanResponderMove: (_e, g) => {
        dragState.current.lastDX = g.dx;
        dragDX.setValue(g.dx);
      },
      onPanResponderRelease: (_e, g) => {
        dragState.current.dragging = false;
        Animated.timing(dragDX, {
          toValue: 0,
          duration: theme.motion.durBase,
          useNativeDriver: true,
        }).start();
        if (Math.abs(g.dx) > 50) {
          if (g.dx < 0) next();
          else prev();
        }
        requestAnimationFrame(() => {
          dragState.current.lastDX = 0;
        });
      },
    })
  ).current;

  // Per-journal placement relative to the active index — neighbours sit a
  // step out, scaled down and tilted; far cards fade.
  const placement = (offset: number) => {
    const a = Math.abs(offset);
    if (a > 2.4) return null;
    const sgn = Math.sign(offset);
    const scale = a < 0.5 ? 1 : a < 1.5 ? 0.74 : 0.52;
    const tx = offset * step * (a < 1.5 ? 1 : 1.05);
    const rot = a < 0.5 ? 0 : sgn * (a < 1.5 ? 5 : 9);
    const ty = a < 0.5 ? 0 : a < 1.5 ? 14 : 26;
    const opacity = a < 0.5 ? 1 : a < 1.5 ? 0.95 : 0.4;
    const z = 10 - Math.round(a * 2);
    return { scale, tx, ty, rot, opacity, z };
  };

  const cardScale = compact ? 0.78 : 1;

  // Read goes in the space between the top buttons and the journal, close to the
  // journal when there's plenty. Where that space is too thin (an iPhone on its
  // side, smaller iPads) it moves up into the middle of the top row instead —
  // except on an upright iPhone, where the buttons already fill that row.
  const activeJournal = journals[active];
  const carouselH = height - insets.top - insets.bottom - CAROUSEL_TOP - CAROUSEL_BOTTOM;
  const coverTop =
    insets.top +
    CAROUSEL_TOP +
    carouselH / 2 -
    cardH * cardScale * (0.5 - COVER_TOP_MARGIN);
  const topRowBottom = insets.top + (iconsOnly ? 74 : 80); // 24 down, 50 or 56 tall
  const spare = coverTop - topRowBottom - READ_BTN_H;
  const readTop =
    narrow || spare >= 24
      ? coverTop - READ_BTN_H - Math.min(spare / 2, 22)
      : (insets.top + 24 + topRowBottom) / 2 - READ_BTN_H / 2;

  return (
    <Screen>
      {/* Top-left: logo + wordmark */}
      <View style={[styles.brandRow, { top: insets.top + 22 }]}>
        <Image source={logoSage} style={styles.brandLogo} />
        {!narrow && <Wordmark size={22} />}
      </View>

      {/* Top-right: shop + library + settings */}
      <View style={[styles.topActions, { top: insets.top + 24 }]}>
        <TopButton
          ref={tourRefs.shop}
          compact={iconsOnly}
          label="Shop"
          icon="shopping-bag"
          color={theme.palette.terracotta}
          onPress={() => router.push('/(tabs)/shop')}
        />
        <TopButton
          ref={tourRefs.library}
          compact={iconsOnly}
          label="Library"
          icon="book-open"
          color={theme.palette.forest}
          onPress={() => router.push('/library')}
        />
        <TopButton
          compact={iconsOnly}
          label="Settings"
          icon="settings"
          color={theme.palette.sage}
          onPress={() => router.push('/(tabs)/settings')}
        />
      </View>

      {/* Carousel */}
      <View style={styles.carousel} {...pan.panHandlers}>
        {journals.map((j, i) => {
          const p = placement(i - active);
          if (!p) return null;
          const isCenter = Math.abs(i - active) < 0.5;
          return (
            <Animated.View
              key={j.id}
              style={[
                styles.cardWrap,
                {
                  width: cardW,
                  height: cardH,
                  marginLeft: -cardW / 2,
                  marginTop: -cardH / 2,
                  zIndex: p.z,
                  opacity: p.opacity,
                  transform: [
                    { translateX: Animated.add(dragDX, new Animated.Value(p.tx)) },
                    { translateY: p.ty },
                    { scale: p.scale * cardScale },
                    { rotate: `${p.rot}deg` },
                  ],
                },
              ]}
            >
              <Pressable
                style={styles.cardPress}
                onPress={() => openJournal(j)}
              >
                <JournalCover journal={j} active={isCenter} />
              </Pressable>
            </Animated.View>
          );
        })}

        {/* Arrows */}
        <ArrowButton side="left" disabled={active === 0} onPress={prev} />
        <ArrowButton
          side="right"
          disabled={active === journals.length - 1}
          onPress={next}
        />
      </View>

      {/* Tapping the cover opens the journal to work on; this opens it to read,
          with no tools. */}
      {activeJournal && !activeJournal.isNew && (
        <View style={[styles.readRow, { top: readTop }]} pointerEvents="box-none">
          <Pressable
            style={({ pressed }) => [styles.readBtn, pressed && { opacity: 0.85 }]}
            onPress={() => readJournal(activeJournal)}
            accessibilityLabel={`Read ${activeJournal.name}`}
          >
            <Feather name="book-open" size={18} color={theme.palette.forest} />
            <Text style={styles.readBtnLabel}>Read</Text>
          </Pressable>
        </View>
      )}

      {/* Prompt of the day — a soft nudge, never a nag */}
      <View ref={tourRefs.prompt} style={[styles.promptRibbon, { bottom: insets.bottom + 54 }]} pointerEvents="none">
        <Feather name="feather" size={13} color={theme.palette.terracotta} />
        <Text style={styles.promptText} numberOfLines={1}>{promptOfTheDay()}</Text>
      </View>

      {/* Page indicators */}
      <View style={[styles.dots, { bottom: insets.bottom + 28 }]}>
        {journals.map((j, i) => (
          <Pressable key={j.id} onPress={() => setActive(i)} hitSlop={6}>
            <View
              style={[
                styles.dot,
                i === active && styles.dotActive,
              ]}
            />
          </Pressable>
        ))}
      </View>

      {/* First-open tour */}
      {pickingCover && (
        <CoverPicker onPick={createWithCover} onClose={() => setPickingCover(false)} />
      )}

      {showTour && <Tour steps={homeTour(tourRefs, insets)} onDone={dismissTour} />}
    </Screen>
  );
}

const TopButton = React.forwardRef<
  View,
  {
    label: string;
    icon: React.ComponentProps<typeof Feather>['name'];
    color: string;
    onPress: () => void;
    /** Round, icon-only — for an upright iPhone. */
    compact?: boolean;
  }
>(function TopButton({ label, icon, color, onPress, compact }, ref) {
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.topBtn,
        compact && styles.topBtnCompact,
        { backgroundColor: color },
        pressed && { transform: [{ scale: 0.96 }] },
      ]}
    >
      <Feather name={icon} size={20} color={theme.palette.cream} />
      {!compact && <Text style={styles.topBtnLabel}>{label}</Text>}
    </Pressable>
  );
});

function ArrowButton({
  side,
  disabled,
  onPress,
}: {
  side: 'left' | 'right';
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.arrow,
        side === 'left' ? { left: 18 } : { right: 18 },
        disabled && { opacity: 0.35 },
      ]}
    >
      <Feather
        name={side === 'left' ? 'chevron-left' : 'chevron-right'}
        size={28}
        color={theme.color.fg1}
      />
    </Pressable>
  );
}

// One journal cover card — cognac leather with a brass label plate, spine
// darkening, stitched inner border, and a ribbon bookmark. `isNew` renders
// the dashed empty "start a new journal" slot.
function JournalCover({ journal, active }: { journal: Journal; active: boolean }) {
  if (journal.isNew) {
    return (
      <View style={[styles.newSlot, active && theme.shadow.lift]}>
        <View style={styles.newCircle}>
          <Text style={styles.newPlus}>＋</Text>
        </View>
        <Text style={styles.newLabel}>Start a new journal</Text>
      </View>
    );
  }

  const cover = coverSource(journal.coverKey);

  // A chosen cover shows as just the cut-out journal art — no leather book,
  // no brown behind the transparent margins. The shadow rides on the image so
  // iOS shapes it to the cut-out rather than a rectangle.
  if (cover) {
    return (
      <View style={styles.coverBare}>
        <Image
          source={cover}
          style={[styles.coverArt, active ? theme.shadow.lift : theme.shadow.card]}
          resizeMode="contain"
        />
      </View>
    );
  }

  // Fallback leather book (only when a journal has no cover art).
  return (
    <View style={[styles.cover, active ? theme.shadow.lift : theme.shadow.card]}>
      <View style={styles.spine} />
      <View style={styles.stitchBorder} />
      <View style={styles.brassPlate}>
        <Text style={styles.brassName} numberOfLines={1}>
          {journal.name}
        </Text>
        <Text style={styles.brassMeta}>
          {journal.items} items · {journal.edited}
        </Text>
      </View>
      <View style={styles.ribbon} />
    </View>
  );
}

// ─── CoverPicker ──────────────────────────────────────────────────────────────

const SIZE_CHOICES: { key: PageSizeKey; label: string; hint: string }[] = [
  { key: 'journal', label: 'Junk journal', hint: 'Two tall pages' },
  { key: 'square', label: 'Scrapbook', hint: 'Two square pages' },
];

/** Page size and cover art, shown when starting a new journal. */
function CoverPicker({
  onPick,
  onClose,
}: {
  onPick: (key: string, pageSize: PageSizeKey) => void;
  onClose: () => void;
}) {
  const [size, setSize] = useState<PageSizeKey>('journal');
  // iPhone on its side: use what height there is, so the covers show too.
  const compact = useWindowDimensions().height < 560;
  return (
    <View style={styles.pickerScrim}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={[styles.pickerCard, compact && styles.pickerCardCompact]}>
        <ScrollView>
          <Text style={styles.pickerTitle}>Choose a page size</Text>
          <View style={[styles.sizeRow, compact && { marginBottom: 10 }]}>
            {SIZE_CHOICES.map((c) => {
              const on = c.key === size;
              return (
                <Pressable
                  key={c.key}
                  style={[styles.sizeTile, on && styles.sizeTileOn]}
                  onPress={() => setSize(c.key)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`${c.label}. ${c.hint}`}
                >
                  <View style={styles.sizeIcon}>
                    {c.key === 'journal' ? (
                      <>
                        <View style={[styles.sizePage, { width: 23 }]} />
                        <View style={[styles.sizePage, { width: 23, borderLeftWidth: 0 }]} />
                      </>
                    ) : (
                      <>
                        <View style={[styles.sizePage, { width: 32 }]} />
                        <View style={[styles.sizePage, { width: 32, borderLeftWidth: 0 }]} />
                      </>
                    )}
                  </View>
                  <View style={styles.sizeText}>
                    <Text style={styles.sizeLabel}>{c.label}</Text>
                    <Text style={styles.sizeHint}>{c.hint}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.pickerTitle}>Choose a cover</Text>
          <Text style={[styles.pickerSub, compact && { marginBottom: 8 }]}>Tap one to start your new journal.</Text>
          <View style={styles.pickerGrid}>
            {coversFor(size).map((c) => (
              <Pressable key={c.key} style={styles.pickerItem} onPress={() => onPick(c.key, size)}>
                <View style={[styles.pickerThumb, c.square && { aspectRatio: 1 }]}>
                  <Image source={c.source} style={styles.pickerThumbImg} resizeMode="contain" />
                </View>
                <Text style={styles.pickerLabel} numberOfLines={1}>{c.label}</Text>
              </Pressable>
            ))}
            {/* Fill the last row, so its covers line up from the left. */}
            {Array.from({ length: (3 - (coversFor(size).length % 3)) % 3 }, (_, i) => (
              <View key={`gap-${i}`} style={styles.pickerItem} />
            ))}
          </View>
        </ScrollView>
        <Pressable style={styles.pickerCancel} onPress={onClose}>
          <Text style={styles.pickerCancelText}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  brandRow: {
    position: 'absolute',
    top: 22,
    left: 24,
    zIndex: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  brandLogo: { width: 64, height: 64, resizeMode: 'contain' },
  topActions: {
    position: 'absolute',
    top: 24,
    right: 24,
    zIndex: 6,
    flexDirection: 'row',
    gap: 12,
  },
  topBtn: {
    minWidth: 78,
    height: 56,
    paddingHorizontal: 16,
    borderRadius: theme.radius.pill,
    borderWidth: 2,
    borderColor: 'rgba(255,253,246,0.85)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    ...theme.shadow.paper,
  },
  topBtnCompact: { minWidth: 0, width: 50, height: 50, paddingHorizontal: 0 },
  topBtnLabel: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    fontWeight: '600',
    color: theme.palette.cream,
  },
  carousel: {
    flex: 1,
    marginTop: CAROUSEL_TOP,
    marginBottom: CAROUSEL_BOTTOM,
  },
  cardWrap: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: CARD_W,
    height: CARD_H,
  },
  cardPress: { flex: 1 },
  readRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 6,
  },
  readBtn: {
    height: READ_BTN_H,
    paddingHorizontal: 20,
    borderRadius: theme.radius.pill,
    backgroundColor: 'rgba(255,253,246,0.96)',
    borderWidth: theme.border.card,
    borderColor: theme.palette.hairline,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    ...theme.shadow.paper,
  },
  readBtnLabel: {
    fontFamily: theme.font.ui,
    fontSize: 15,
    fontWeight: '600',
    color: theme.palette.forest,
  },
  arrow: {
    position: 'absolute',
    top: '50%',
    marginTop: -30,
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(255,253,246,0.95)',
    borderWidth: theme.border.card,
    borderColor: theme.palette.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
    ...theme.shadow.paper,
  },
  promptRibbon: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 24,
    zIndex: 4,
  },
  promptText: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 16,
    color: theme.color.fg2,
    textAlign: 'center',
  },
  dots: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 28,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    zIndex: 4,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: theme.radius.pill,
    backgroundColor: 'rgba(75,64,56,0.22)',
  },
  dotActive: {
    width: 24,
    backgroundColor: theme.palette.forest,
  },

  // Journal cover
  cover: {
    flex: 1,
    borderTopLeftRadius: 4,
    borderBottomLeftRadius: 4,
    borderTopRightRadius: 10,
    borderBottomRightRadius: 10,
    backgroundColor: '#5A3D26',
    overflow: 'hidden',
  },
  coverBare: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  coverArt: {
    width: '100%',
    height: '100%',
  },
  spine: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 18,
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  stitchBorder: {
    position: 'absolute',
    top: 14,
    bottom: 14,
    left: 26,
    right: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,253,246,0.5)',
    borderRadius: 4,
  },
  brassPlate: {
    position: 'absolute',
    left: '17%',
    right: '9%',
    bottom: '14%',
    minHeight: 64,
    backgroundColor: '#D6BD78',
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#7E6322',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  brassName: {
    fontFamily: theme.font.display,
    fontSize: 17,
    color: '#3A2C0F',
    maxWidth: '100%',
  },
  brassMeta: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 12,
    color: '#5A4A1F',
    marginTop: 2,
  },
  ribbon: {
    position: 'absolute',
    right: 36,
    top: -2,
    width: 16,
    height: 56,
    backgroundColor: theme.palette.terracotta,
  },

  // New journal slot
  newSlot: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: 'rgba(75,64,56,0.32)',
    backgroundColor: '#EFE3CB',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  newCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 2,
    borderColor: 'rgba(75,64,56,0.30)',
    backgroundColor: 'rgba(255,253,246,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  newPlus: {
    fontFamily: theme.font.display,
    fontSize: 44,
    color: 'rgba(75,64,56,0.55)',
  },
  newLabel: {
    fontFamily: theme.font.script,
    fontStyle: 'italic',
    fontSize: 22,
    color: theme.color.fg1,
    textAlign: 'center',
    paddingHorizontal: 24,
  },

  // Cover picker
  pickerScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(43,42,40,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
  },
  pickerCard: {
    width: '90%',
    maxWidth: 560,
    maxHeight: '82%',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    padding: 20,
    ...theme.shadow.lift,
  },
  pickerCardCompact: { maxHeight: '96%', paddingVertical: 12 },
  pickerTitle: {
    fontFamily: theme.font.display,
    fontSize: 22,
    color: theme.color.fg1,
  },
  pickerSub: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    color: theme.color.fg3,
    marginTop: 2,
    marginBottom: 14,
  },
  sizeRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 10,
    marginBottom: 18,
  },
  sizeTile: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: theme.radius.sm,
    borderWidth: 2,
    borderColor: theme.palette.hairline,
  },
  sizeTileOn: {
    borderColor: theme.palette.forest,
    backgroundColor: theme.color.bg1,
  },
  sizeIcon: { width: 64, flexDirection: 'row', justifyContent: 'center' },
  sizePage: {
    height: 32,
    backgroundColor: '#F6EEDD',
    borderWidth: 1.5,
    borderColor: theme.palette.forest,
  },
  sizeText: { flexGrow: 1, flexShrink: 1, flexBasis: 90 },
  sizeLabel: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    fontWeight: '600',
    color: theme.color.fg1,
  },
  sizeHint: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg3,
    marginTop: 1,
  },
  pickerGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 12,
  },
  pickerItem: {
    width: '30%',
    marginBottom: 12,
  },
  pickerThumb: {
    width: '100%',
    aspectRatio: 0.7,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.bg1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    paddingVertical: 4,
  },
  pickerThumbImg: {
    width: '100%',
    height: '100%',
  },
  pickerLabel: {
    fontFamily: theme.font.ui,
    fontSize: 12,
    color: theme.color.fg2,
    textAlign: 'center',
    marginTop: 5,
  },
  pickerCancel: {
    alignSelf: 'center',
    marginTop: 8,
    paddingVertical: 8,
    paddingHorizontal: 20,
  },
  pickerCancelText: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    color: theme.color.fg3,
  },
});
