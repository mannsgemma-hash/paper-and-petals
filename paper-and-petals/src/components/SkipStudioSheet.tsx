import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { create } from 'zustand';
import { theme } from '../theme/theme';
import { getItem, setItem } from '../lib/storage';
import { track } from '../lib/analytics';

// A gentle "no problem" note shown after someone closes the Studio screen
// without subscribing, pointing them to buying a single collection instead.
// Rationed so it never nags: at most once every 14 days, and 3 times ever.

const KEY = 'pp:skip-studio-nudge';
const MIN_GAP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SHOWS = 3;
// Let the Studio modal finish sliding away before this one fades in (iOS
// can't present a modal while another is still dismissing).
const SHOW_DELAY_MS = 650;

type NudgeRecord = { count: number; last: number };

const useNudge = create<{ visible: boolean; set: (v: boolean) => void }>((set) => ({
  visible: false,
  set: (visible) => set({ visible }),
}));

async function readRecord(): Promise<NudgeRecord> {
  try {
    const raw = await getItem(KEY);
    const r = raw ? JSON.parse(raw) : null;
    if (r && typeof r.count === 'number' && typeof r.last === 'number') return r;
  } catch {
    // corrupt value: treat as never shown
  }
  return { count: 0, last: 0 };
}

/** Call when Studio closes without a subscription. Shows the note if it's due. */
export async function maybeShowSkipStudioNudge() {
  const r = await readRecord();
  const now = Date.now();
  if (r.count >= MAX_SHOWS || now - r.last < MIN_GAP_MS) return;
  await setItem(KEY, JSON.stringify({ count: r.count + 1, last: now }));
  setTimeout(() => {
    useNudge.getState().set(true);
    track('skip_studio_nudge_shown', { times: r.count + 1 });
  }, SHOW_DELAY_MS);
}

/** Rendered once at the root so it can appear over whatever screen is underneath. */
export function SkipStudioSheet() {
  const router = useRouter();
  const visible = useNudge((s) => s.visible);
  const close = () => useNudge.getState().set(false);

  const browse = () => {
    track('skip_studio_nudge_browse');
    close();
    router.push('/(tabs)/shop');
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.scrim}>
        {/* Tapping the dimmed backdrop closes it, same as "Maybe later". */}
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close" />
        <View style={styles.card}>
          <View style={styles.icon}>
            <Feather name="feather" size={22} color={theme.palette.forest} />
          </View>
          <Text style={styles.title}>No problem at all</Text>
          <Text style={styles.body}>
            Not ready to subscribe? You can buy any collection on its own. It’s yours to keep:
            use it in your journals here, and download the art to print for your own personal use.
          </Text>
          <Pressable style={styles.cta} onPress={browse}>
            <Text style={styles.ctaText}>Browse collections</Text>
          </Pressable>
          <Pressable style={styles.later} onPress={close} hitSlop={8}>
            <Text style={styles.laterText}>Maybe later</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: {
    // absoluteFill as well as flex so it covers the screen on web too, where
    // the Modal root doesn't stretch its child.
    ...StyleSheet.absoluteFillObject,
    flex: 1,
    backgroundColor: 'rgba(43,36,31,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.xl,
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 12,
    alignItems: 'center',
    ...theme.shadow.lift,
  },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(78,102,82,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: {
    fontFamily: theme.font.display,
    fontSize: 24,
    color: theme.color.fg1,
    textAlign: 'center',
  },
  body: {
    fontFamily: theme.font.ui,
    fontSize: 15,
    lineHeight: 22,
    color: theme.color.fg2,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 20,
  },
  cta: {
    alignSelf: 'stretch',
    height: 50,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.palette.forest,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaText: {
    fontFamily: theme.font.ui,
    fontSize: 16,
    fontWeight: '700',
    color: theme.palette.cream,
  },
  later: { paddingVertical: 14 },
  laterText: {
    fontFamily: theme.font.ui,
    fontSize: 14,
    fontWeight: '600',
    color: theme.color.fg3,
  },
});
