import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '../theme/theme';
import { SHOP_CATEGORIES, SHOP_TONES, type Collection, type CollectionItemRef } from '../data/shop';
import { track } from '../lib/analytics';
import { getStudioPrices, type StudioPrices } from '../lib/revenuecat';
import { downloadCollectionZip } from '../lib/downloads';
import { thumbSource, PREVIEW_PX } from '../lib/images';

// The collection window: cover, Buy / Owned / Included with Studio, and the art.
// Opened from the shop and from a locked piece in the editor's artwork drawer.

export type CollectionStatus = 'free' | 'owned' | 'studio' | 'buy';

/** Pop-ups may turn with the phone (RN's Modal defaults to portrait only on iPhone). */
export const ORIENTATIONS: ('portrait' | 'landscape')[] = ['portrait', 'landscape'];

/** Never let a malformed price take the screen down — show it or show nothing. */
export const money = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '—');

/** Collection cover — the Sanity cover image, or a tinted collage of member icons. */
export function CollectionArt({ collection, large }: { collection: Collection; large?: boolean }) {
  const tone = SHOP_TONES[collection.palette] ?? SHOP_TONES.sage;
  if (collection.cover) {
    return (
      <View style={[styles.art, { backgroundColor: theme.palette.cream }]}>
        <Image
          source={thumbSource(collection.cover, large ? PREVIEW_PX : undefined)}
          style={large ? styles.flowerLarge : styles.flower}
          resizeMode="contain"
        />
      </View>
    );
  }
  // No cover of its own: show the first printable page rather than a collage of
  // four cut-outs. The page is the art as laid out, which reads as a sample of
  // the collection instead of four unrelated scraps.
  const firstPage = printPages(collection)[0];
  if (firstPage) {
    return (
      <View style={[styles.art, { backgroundColor: theme.palette.cream }]}>
        <Image
          source={thumbSource({ uri: firstPage.url }, large ? PREVIEW_PX : undefined)}
          style={large ? styles.flowerLarge : styles.flower}
          resizeMode="contain"
        />
      </View>
    );
  }
  const members = (collection.items ?? []).filter(Boolean).slice(0, 4);
  return (
    <View style={[styles.art, styles.collage, { backgroundColor: tone.bg }]}>
      {members.map((m, i) => (
        <View key={m.id + i} style={styles.collageCell}>
          {m.flowerAsset ? (
            <Image source={thumbSource(m.flowerAsset)} style={styles.collageImg} resizeMode="contain" />
          ) : (
            <Feather name={m.glyph} size={large ? 34 : 22} color={tone.accent} />
          )}
        </View>
      ))}
    </View>
  );
}

/**
 * The printable pages behind a collection, de-duplicated.
 *
 * Pieces cut from one sheet all carry that sheet as their print asset, so a
 * 40-piece collection is really a handful of laid-out pages. Showing those
 * pages presents the art the way it was designed — and the way a buyer will
 * print it — where forty separate cut-out thumbnails read as confetti.
 *
 * Art that was never cut from a sheet has itself as its print asset, so it
 * still appears; it just appears once.
 */
function printPages(collection: Collection): { url: string; name: string }[] {
  const seen = new Set<string>();
  const pages: { url: string; name: string }[] = [];
  for (const item of collection.items ?? []) {
    const url = item?.printUrl;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    pages.push({ url, name: item.name });
  }
  return pages;
}

function GalleryArt({ item }: { item: CollectionItemRef }) {
  const tone = SHOP_TONES[item.tone] ?? SHOP_TONES.sage;
  if (item.flowerAsset) {
    return (
      <View style={[styles.galleryArt, { backgroundColor: theme.palette.cream }]}>
        <Image source={thumbSource(item.flowerAsset)} style={styles.galleryImg} resizeMode="contain" />
      </View>
    );
  }
  return (
    <View style={[styles.galleryArt, { backgroundColor: tone.bg }]}>
      <Feather name={item.glyph} size={26} color={tone.accent} />
    </View>
  );
}

function CollectionDownloadButton({ collection }: { collection: Collection }) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });

  const run = async () => {
    setBusy(true);
    setProgress({ done: 0, total: collection.items.length });
    try {
      await downloadCollectionZip(
        collection.name,
        collection.items.map((i) => ({ name: i.name, url: i.printUrl })),
        (done, total) => setProgress({ done, total }),
      );
      track('collection_downloaded', { collectionId: collection.id });
    } catch (e: any) {
      Alert.alert('Download unavailable', e?.message ?? 'Please try again in a moment.');
    } finally {
      setBusy(false);
    }
  };

  const onPress = () =>
    Alert.alert(
      'Download for print',
      `${collection.name} — ${collection.pieceCount} pieces, saved as a zip you can open on a computer.\n\nFor your own personal use (printing, crafting). Please don’t resell or share the files.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Download', onPress: run },
      ],
    );

  return (
    <Pressable style={[styles.dlOwned, busy && styles.dlOwnedBusy]} onPress={onPress} disabled={busy}>
      {busy ? (
        <>
          <ActivityIndicator size="small" color={theme.palette.forest} />
          <Text style={styles.dlOwnedBusyText}>
            {progress.total ? `${progress.done}/${progress.total}` : 'Preparing…'}
          </Text>
        </>
      ) : (
        <>
          <Feather name="download" size={14} color={theme.palette.cream} />
          <Text style={styles.dlOwnedText}>Download for print</Text>
        </>
      )}
    </Pressable>
  );
}

export function CollectionDetail({
  collection,
  status,
  purchasing,
  narrow,
  compact,
  onClose,
  onBuy,
  onUnlockStudio,
}: {
  collection: Collection | null;
  status: CollectionStatus;
  purchasing: boolean;
  narrow: boolean;
  /** Phone: full screen, details on top, artwork scrolling beneath. */
  compact: boolean;
  onClose: () => void;
  onBuy: (c: Collection) => void;
  onUnlockStudio: () => void;
}) {
  const insets = useSafeAreaInsets();
  // Studio's live price in the shopper's currency. Left off until it loads, so
  // the button never quotes a price the App Store won't charge.
  const [studioPrices, setStudioPrices] = useState<StudioPrices | null>(null);
  const forSale = !!collection && status === 'buy';
  useEffect(() => {
    if (!forSale) return;
    let alive = true;
    getStudioPrices().then((p) => {
      if (alive && p) setStudioPrices(p);
    });
    return () => {
      alive = false;
    };
  }, [forSale]);
  // Member breakdown by category, e.g. "5 papers · 2 stickers".
  const pages = useMemo(() => (collection ? printPages(collection) : []), [collection]);

  const breakdown = useMemo(() => {
    if (!collection) return [] as { label: string; count: number }[];
    const counts: Record<string, number> = {};
    collection.items.forEach((m) => {
      counts[m.category] = (counts[m.category] ?? 0) + 1;
    });
    return Object.entries(counts).map(([cat, count]) => ({
      label: (SHOP_CATEGORIES.find((c) => c.id === cat)?.label ?? cat).toLowerCase(),
      count,
    }));
  }, [collection]);

  if (!collection) {
    return <Modal visible={false} transparent supportedOrientations={ORIENTATIONS} />;
  }

  // Buy / Owned / Studio / Free — the same in both layouts.
  const cta = (
    <>
    {status === 'buy' ? (
      // Two clear choices, buying first: this panel is about this collection.
      <View style={styles.colCta}>
        <Pressable
          style={[styles.buyGreen, purchasing && { opacity: 0.6 }]}
          onPress={() => onBuy(collection)}
          disabled={purchasing}
          accessibilityRole="button"
        >
          <Feather name="shopping-bag" size={15} color={theme.palette.cream} />
          <Text style={styles.buyGreenText}>
            {purchasing ? 'Adding…' : `Buy this collection · $${money(collection.price)}`}
          </Text>
        </Pressable>
        <Text style={styles.buyNote}>Yours to keep, with the high-res art to download and print.</Text>
        <Text style={styles.orDivider}>or</Text>
        <Pressable style={styles.studioAlt} onPress={onUnlockStudio} accessibilityRole="button">
          <Feather name="package" size={13} color={theme.palette.forest} />
          <Text style={styles.studioAltText}>
            {studioPrices ? `All with Studio · ${studioPrices.monthly.price}/mo` : 'Get every collection with Studio'}
          </Text>
        </Pressable>
        <Text style={styles.buyNote}>
          {studioPrices ? `Every collection, 7 days free. Or ${studioPrices.annual.price} a year.` : 'New collections each week. 7 days free.'}
        </Text>
      </View>
    ) : status === 'owned' ? (
      <View style={styles.colCta}>
        <View style={styles.ownedTag}>
          <Feather name="check" size={13} color={theme.palette.forest} />
          <Text style={styles.ownedText}>OWNED</Text>
        </View>
        <CollectionDownloadButton collection={collection} />
      </View>
    ) : status === 'studio' ? (
      <View style={styles.colCta}>
        <View style={styles.studioTag}>
          <Feather name="package" size={12} color={theme.palette.forest} />
          <Text style={styles.studioTagText}>INCLUDED WITH STUDIO</Text>
        </View>
        {/* Upsell for subscribers: owning outright adds keep-forever +
            print download — a perk Studio alone doesn't include. */}
        <Pressable
          style={[styles.ownForPrint, purchasing && { opacity: 0.6 }]}
          onPress={() => onBuy(collection)}
          disabled={purchasing}
        >
          <Feather name="download" size={13} color={theme.palette.forest} />
          <Text style={styles.ownForPrintText}>
            {purchasing ? 'Adding…' : `Own it to download & print · $${money(collection.price)}`}
          </Text>
        </Pressable>
        <Text style={styles.ownForPrintNote}>
          Yours forever — even if Studio ends — with the high-res art to print.
        </Text>
      </View>
    ) : (
      <View style={styles.freeTag}>
        <Text style={styles.freeText}>FREE</Text>
      </View>
    )}

    </>
  );

  // The artwork itself: what someone is actually buying.
  const gallery = (
    <>
    {pages.length > 0 ? (
      <View style={[styles.pageWrap, compact && styles.pageWrapCompact]}>
        {pages.map((p) => (
          <View key={p.url} style={[styles.pageSheet, compact && styles.pageSheetCompact]}>
            <Image
              source={thumbSource({ uri: p.url }, PREVIEW_PX)}
              style={styles.pageImg}
              resizeMode="contain"
            />
          </View>
        ))}
      </View>
    ) : (
      // Older art with no print asset — show the pieces as before.
      <View style={styles.galleryWrap}>
        {(collection.items ?? []).filter(Boolean).map((m) => (
          <View key={m.id} style={[styles.galleryCell, compact && styles.galleryCellCompact]}>
            <GalleryArt item={m} />
          </View>
        ))}
      </View>
    )}
    </>
  );

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      // RN's Modal is portrait-only on iPhone unless told otherwise, which
      // turned the phone upright whenever a collection was opened.
      supportedOrientations={ORIENTATIONS}
    >
      {compact ? (
        // Phone: one full-screen scroll — the details first, then every piece.
        <View style={styles.detailPhone}>
          <ScrollView contentContainerStyle={[styles.detailPhoneInner, { paddingLeft: insets.left + 20, paddingRight: insets.right + 20, paddingBottom: insets.bottom + 20 }]}>
            <View style={styles.detailPhoneHead}>
              <View style={styles.colThumb}>
                <CollectionArt collection={collection} />
              </View>
              <View style={styles.detailPhoneText}>
                <Text style={styles.colName}>{collection.name}</Text>
                <View style={styles.colStatRow}>
                  <Feather name="layers" size={13} color={theme.color.fg3} />
                  <Text style={styles.colStat}>
                    {collection.pieceCount} pieces
                    {breakdown.length > 0 ? ` · ${breakdown.map((b) => `${b.count} ${b.label}`).join(' · ')}` : ''}
                  </Text>
                </View>
                {!!collection.whatYouGet && <Text style={styles.detailDesc}>{collection.whatYouGet}</Text>}
              </View>
              <View style={styles.detailPhoneCta}>{cta}</View>
            </View>
            {gallery}
          </ScrollView>
          <Pressable style={[styles.closeBtn, { top: insets.top + 12, right: insets.right + 12 }]} onPress={onClose} hitSlop={8} accessibilityLabel="Close">
            <Feather name="x" size={18} color={theme.color.fg2} />
          </Pressable>
        </View>
      ) : (
      /* Tap-to-close scrim BEHIND the card, not wrapped around it: a Pressable
          card took the touches the page gallery's ScrollView needed. */
      <View style={styles.scrim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.detailLg, narrow && styles.detailLgNarrow]}>
              {/* Left info panel */}
              <View style={[styles.colInfo, narrow && styles.colInfoNarrow]}>
                <View style={styles.colThumb}>
                  <CollectionArt collection={collection} />
                </View>

                {cta}

                <Text style={styles.colName}>{collection.name}</Text>
                <View style={styles.colStatRow}>
                  <Feather name="layers" size={13} color={theme.color.fg3} />
                  <Text style={styles.colStat}>{collection.pieceCount} pieces</Text>
                </View>

                {!!collection.whatYouGet && (
                  <>
                    <Text style={styles.whatYouGetLabel}>What you get</Text>
                    <Text style={styles.detailDesc}>{collection.whatYouGet}</Text>
                  </>
                )}
                {breakdown.length > 0 && (
                  <View style={styles.breakdown}>
                    {breakdown.map((b) => (
                      <Text key={b.label} style={styles.breakdownLine}>
                        · {b.count} {b.label}
                      </Text>
                    ))}
                  </View>
                )}
              </View>

              {/* Right showcase: hero + member gallery */}
              <ScrollView style={styles.colShowcase} contentContainerStyle={styles.colShowcaseInner}>
                <View style={styles.colHero}>
                  <CollectionArt collection={collection} large />
                </View>
                {gallery}
              </ScrollView>

              <Pressable style={styles.closeBtn} onPress={onClose} hitSlop={8}>
                <Feather name="x" size={18} color={theme.color.fg2} />
              </Pressable>
        </View>
      </View>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  art: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flower: { width: '78%', height: '78%' },
  flowerLarge: { width: '85%', height: '85%' },
  collage: { flexDirection: 'row', flexWrap: 'wrap', padding: 6 },
  collageCell: { width: '50%', height: '50%', alignItems: 'center', justifyContent: 'center' },
  collageImg: { width: '74%', height: '74%' },
  ownedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: 'rgba(78,102,82,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.42)',
    borderRadius: theme.radius.pill,
    alignSelf: 'flex-start',
  },
  ownedText: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    letterSpacing: 1.8,
    fontWeight: '700',
    color: theme.palette.forest,
  },
  freeTag: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    backgroundColor: 'rgba(143,163,184,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(143,163,184,0.5)',
    borderRadius: theme.radius.pill,
    alignSelf: 'flex-start',
  },
  freeText: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    letterSpacing: 1.8,
    fontWeight: '700',
    color: theme.palette.dustyBlue,
  },
  studioTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: 'rgba(78,102,82,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.4)',
    borderRadius: theme.radius.pill,
    alignSelf: 'flex-start',
  },
  studioTagText: {
    fontFamily: theme.font.ui,
    fontSize: 10,
    letterSpacing: 1.6,
    fontWeight: '700',
    color: theme.palette.forest,
  },
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(43,42,40,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  detailDesc: { fontFamily: theme.font.ui, fontSize: 14, color: theme.color.fg2, lineHeight: 21 },
  detailLg: {
    flexDirection: 'row',
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.palette.hairline,
    overflow: 'hidden',
    maxWidth: 780,
    width: '100%',
    maxHeight: '88%',
    ...theme.shadow.lift,
  },
  detailLgNarrow: { flexDirection: 'column' },
  detailPhone: { flex: 1, backgroundColor: theme.color.surface },
  detailPhoneInner: { paddingTop: 20, gap: 18 },
  detailPhoneHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: 16,
    paddingRight: 36,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.palette.hairlineSoft,
  },
  detailPhoneText: { flex: 1, minWidth: 220, gap: 6 },
  detailPhoneCta: { minWidth: 150 },
  pageWrapCompact: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 0, rowGap: 12 },
  pageSheetCompact: { width: '32%' },
  galleryCellCompact: { width: '20%' },
  colInfo: {
    width: '38%',
    padding: 22,
    gap: 8,
    borderRightWidth: 1,
    borderRightColor: theme.palette.hairlineSoft,
  },
  colInfoNarrow: { width: '100%', borderRightWidth: 0, borderBottomWidth: 1, borderBottomColor: theme.palette.hairlineSoft },
  colThumb: {
    width: 76,
    height: 76,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: theme.palette.hairlineSoft,
    marginBottom: 4,
  },
  colCta: { gap: 4, alignItems: 'flex-start' },
  buyGreen: {
    flexDirection: 'row',
    gap: 8,
    height: 42,
    paddingHorizontal: 20,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.palette.forest,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadow.paper,
  },
  buyGreenText: { fontFamily: theme.font.ui, fontSize: 15, fontWeight: '700', color: theme.palette.cream },
  buyNote: { fontFamily: theme.font.ui, fontSize: 12, color: theme.color.fg3, marginTop: 2 },
  orDivider: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    letterSpacing: 1.4,
    fontWeight: '600',
    color: theme.color.fg3,
    marginTop: 6,
  },
  studioAlt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 16,
    borderRadius: theme.radius.pill,
    backgroundColor: 'rgba(78,102,82,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.42)',
  },
  studioAltText: { fontFamily: theme.font.ui, fontSize: 13, fontWeight: '700', color: theme.palette.forest },
  ownForPrint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: theme.radius.pill,
    backgroundColor: 'rgba(78,102,82,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.42)',
    marginTop: 6,
  },
  ownForPrintText: {
    fontFamily: theme.font.ui,
    fontSize: 13,
    fontWeight: '700',
    color: theme.palette.forest,
  },
  ownForPrintNote: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    lineHeight: 16,
    color: theme.color.fg3,
    marginTop: 2,
  },
  dlOwned: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 40,
    paddingHorizontal: 18,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.palette.forest,
    ...theme.shadow.paper,
  },
  dlOwnedBusy: {
    backgroundColor: 'rgba(78,102,82,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(78,102,82,0.4)',
  },
  dlOwnedText: { fontFamily: theme.font.ui, fontSize: 14, fontWeight: '700', color: theme.palette.cream },
  dlOwnedBusyText: { fontFamily: theme.font.ui, fontSize: 13, fontWeight: '600', color: theme.palette.forest },
  colName: { fontFamily: theme.font.display, fontSize: theme.fontSize.h3, color: theme.color.fg1, marginTop: 4 },
  colStatRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  colStat: { fontFamily: theme.font.ui, fontSize: 13, color: theme.color.fg3, fontWeight: '600' },
  whatYouGetLabel: {
    fontFamily: theme.font.ui,
    fontSize: 11,
    letterSpacing: 1.4,
    fontWeight: '700',
    color: theme.color.fg2,
    marginTop: 8,
  },
  breakdown: { marginTop: 4, gap: 2 },
  breakdownLine: { fontFamily: theme.font.ui, fontSize: 13, color: theme.color.fg3, lineHeight: 19 },
  colShowcase: { flex: 1 },
  colShowcaseInner: { padding: 16, gap: 14 },
  colHero: {
    aspectRatio: 16 / 10,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: theme.color.bg1,
  },
  pageWrap: { gap: 14 },
  pageSheet: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: theme.palette.cream,
    borderWidth: 1,
    borderColor: theme.palette.hairlineSoft,
  },
  pageImg: { width: '100%', height: '100%' },
  galleryWrap: { flexDirection: 'row', flexWrap: 'wrap', margin: -5 },
  galleryCell: { width: '25%', padding: 5 },
  galleryArt: {
    aspectRatio: 1,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  galleryImg: { width: '78%', height: '78%' },
  closeBtn: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,253,246,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
