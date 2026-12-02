// Visual QA gallery: every ui component with invented sample data (no real titles, artists or lyrics), mounted by the
// app at /dev-gallery. Interactive where it helps checking behaviour: chips, tabs, fields, play/pause with a simulated
// clock, seek, sheets, action sheet and toasts. Never used in production paths.

import { useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { showToast, type TabKey } from '@/state/ui';

import { ActionSheet, type ActionSheetItem } from './components/ActionSheet';
import { AlbumCard } from './components/AlbumCard';
import { AppText } from './components/AppText';
import { ArtistRow } from './components/ArtistRow';
import { Avatar } from './components/Avatar';
import { Chip, ChipRow, type ChipOption } from './components/Chip';
import { ChromeStack } from './components/ChromeStack';
import { CoverArt } from './components/CoverArt';
import { Divider } from './components/Divider';
import { DownloadIndicator, ProgressRing } from './components/DownloadIndicator';
import { EmptyState } from './components/EmptyState';
import { Equalizer } from './components/Equalizer';
import { ExplicitBadge } from './components/ExplicitBadge';
import { FloatingTabBar } from './components/FloatingTabBar';
import { GenreTile } from './components/GenreTile';
import { GhostButton } from './components/GhostButton';
import { GlowBackground } from './components/GlowBackground';
import { GradientButton } from './components/GradientButton';
import { IconButton } from './components/IconButton';
import { LikedSongsCard } from './components/LikedSongsCard';
import { Marquee } from './components/Marquee';
import { MiniPlayer } from './components/MiniPlayer';
import { PlayPauseButton } from './components/PlayPauseButton';
import { ProgressBar } from './components/ProgressBar';
import { Screen } from './components/Screen';
import { SearchField } from './components/SearchField';
import { SectionHeader } from './components/SectionHeader';
import { SeekSlider } from './components/SeekSlider';
import { Sheet } from './components/Sheet';
import { Skeleton, SkeletonCard, SkeletonGroup, SkeletonSongRow } from './components/Skeleton';
import { SongRow } from './components/SongRow';
import { PlaylistCard, SquareCard } from './components/SquareCard';
import { TextField } from './components/TextField';
import { Toast } from './components/Toast';
import { TransportButton } from './components/TransportButton';
import type { GlowVariant } from './glow';
import { GradientView } from './gradients';
import { Icon, ICON_NAMES } from './icons';
import { formatClock } from './text';
import { colors, columnWidth, palette, radii, spacing } from './tokens';
import { typography, type TypographyRole } from './typography';

// --- Invented sample data -------------------------------------------------------------------------------------

const ART = [
  require('./gallery/cover1.jpg'),
  require('./gallery/cover2.jpg'),
  require('./gallery/cover3.jpg'),
  require('./gallery/cover4.jpg'),
  require('./gallery/cover5.jpg'),
  require('./gallery/cover6.jpg'),
].map((m: number) => Image.resolveAssetSource(m)?.uri ?? null);
const AVATAR = Image.resolveAssetSource(require('./gallery/avatar1.jpg'))?.uri ?? null;

interface SampleSong {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  explicit?: boolean;
  art: number;
}

const SONGS: SampleSong[] = [
  { id: 's1', title: 'Neon Harbor', artist: 'The Quiet Signals', durationSec: 231, explicit: true, art: 0 },
  { id: 's2', title: 'Paper Satellites', artist: 'Mira Vale', durationSec: 198, art: 1 },
  { id: 's3', title: 'Slow Motion Summer', artist: 'Coastal Static', durationSec: 254, art: 2 },
  { id: 's4', title: 'Glass Avenue', artist: 'Juniper & The Owls', durationSec: 187, explicit: true, art: 3 },
  { id: 's5', title: 'Afterglow District', artist: 'Lumen Park', durationSec: 276, art: 4 },
  { id: 's6', title: 'Midnight Ferry', artist: 'Harbor Lights Collective', durationSec: 222, art: 5 },
];

const ALBUMS = [
  { id: 'a1', title: 'Velvet Static', artist: 'The Quiet Signals', art: 3 },
  { id: 'a2', title: 'Low Tide Radio', artist: 'Mira Vale', art: 1 },
  { id: 'a3', title: 'Ultraviolet Hours', artist: 'Lumen Park', art: 0 },
  { id: 'a4', title: 'Northern Lines', artist: 'Coastal Static', art: 5 },
];

const LONG_TITLE = 'Every Light Along the Northern Harbor (Extended Night Mix)';
const LYRICS = ['Lights along the water', 'We keep the night awake', 'Counting every signal home', 'Until the morning breaks'];
const GENRES = ['Pop', 'Hip-Hop', 'Rock', 'Chill', 'Workout', 'Live'];
const GLOWS: GlowVariant[] = ['home', 'soft', 'auth', 'player', 'lyrics'];
const ROLES = Object.keys(typography) as TypographyRole[];

type LibraryChip = 'songs' | 'artists' | 'albums' | 'playlists';
const LIBRARY_CHIPS: ChipOption<LibraryChip>[] = [
  { key: 'songs', label: 'Songs' },
  { key: 'artists', label: 'Artists' },
  { key: 'albums', label: 'Albums' },
  { key: 'playlists', label: 'Playlists' },
];
type SearchChip = 'all' | 'songs' | 'albums' | 'artists' | 'playlists' | 'genres';
const SEARCH_CHIPS: ChipOption<SearchChip>[] = [
  { key: 'all', label: 'All' },
  { key: 'songs', label: 'Songs' },
  { key: 'albums', label: 'Albums' },
  { key: 'artists', label: 'Artists' },
  { key: 'playlists', label: 'Playlists' },
  { key: 'genres', label: 'Genres' },
];

const noop = () => undefined;

// --- Layout helpers -------------------------------------------------------------------------------------------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <SectionHeader title={title} />
      <View style={styles.sectionBody}>{children}</View>
    </View>
  );
}

function Label({ children }: { children: string }) {
  return (
    <AppText variant="captionSmall" style={styles.label}>
      {children}
    </AppText>
  );
}

function Row({ children, gap = spacing.md, wrap = false }: { children: React.ReactNode; gap?: number; wrap?: boolean }) {
  return <View style={[styles.row, { gap }, wrap && styles.wrap]}>{children}</View>;
}

function Bleed({ children, gap = spacing.cardGap }: { children: React.ReactNode; gap?: number }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={[styles.bleedContent, { gap }]}>
      {children}
    </ScrollView>
  );
}

// --- Gallery --------------------------------------------------------------------------------------------------

export function Gallery() {
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState<TabKey>('home');
  const [libraryChip, setLibraryChip] = useState<LibraryChip>('songs');
  const [searchChip, setSearchChip] = useState<SearchChip>('all');
  const [query, setQuery] = useState('');
  const [server, setServer] = useState('http://music.example.test:4533');
  const [user, setUser] = useState('riley');
  const [password, setPassword] = useState('');
  const [playing, setPlaying] = useState(true);
  const [shuffle, setShuffle] = useState(true);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');
  const [position, setPosition] = useState(84);
  const [upNextOpen, setUpNextOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [sort, setSort] = useState('recent');
  const [liked, setLiked] = useState(true);
  const now = SONGS[0];

  // Simulated clock for the playback demos (gallery only).
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setPosition((p) => (p + 1) % now.durationSec), 1000);
    return () => clearInterval(id);
  }, [playing, now.durationSec]);

  // UI-thread driven progress for the SharedValue ProgressBar demo.
  const sweep = useSharedValue(0);
  useEffect(() => {
    sweep.set(withRepeat(withTiming(1, { duration: 4000 }), -1, true));
  }, [sweep]);

  const gridWidth = columnWidth(width, 2);
  const cycleRepeat = () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'));

  const actions: ActionSheetItem[] = [
    { key: 'next', label: 'Play next', icon: 'playNext', onPress: noop },
    { key: 'queue', label: 'Add to queue', icon: 'addToQueue', onPress: noop },
    { key: 'playlist', label: 'Add to playlist', icon: 'playlistAdd', onPress: noop },
    { key: 'album', label: 'Go to album', icon: 'album', onPress: noop },
    { key: 'artist', label: 'Go to artist', icon: 'artist', onPress: noop },
    { key: 'radio', label: 'Start radio', icon: 'radio', onPress: noop },
    { key: 'download', label: 'Download', icon: 'download', detail: 'About 8.4 MB', onPress: noop },
    { key: 'share', label: 'Share', icon: 'share', onPress: noop },
    { key: 'remove', label: 'Remove from playlist', icon: 'trash', destructive: true, onPress: noop },
  ];
  const sortActions: ActionSheetItem[] = [
    { key: 'recent', label: 'Recently added', selected: sort === 'recent', onPress: () => setSort('recent') },
    { key: 'title', label: 'Title', selected: sort === 'title', onPress: () => setSort('title') },
    { key: 'artist', label: 'Artist', selected: sort === 'artist', onPress: () => setSort('artist') },
    { key: 'plays', label: 'Most played', selected: sort === 'plays', onPress: () => setSort('plays') },
  ];

  return (
    <Screen glow="home" testID="ui-gallery">
      <View style={styles.header}>
        <AppText variant="display">Synthy UI</AppText>
        <AppText variant="tagline">Component gallery · invented sample data</AppText>
      </View>

      <Section title="Header">
        <Row>
          <Avatar name="Riley Morgan" uri={AVATAR} onPress={noop} />
          <View style={styles.flex}>
            <AppText variant="greeting">Hello, Riley</AppText>
          </View>
          <IconButton icon="bell" accessibilityLabel="Notifications" badge onPress={noop} />
        </Row>
        <Row>
          <Avatar name="Riley Morgan" />
          <Avatar name="sam" size={36} />
          <IconButton icon="more" variant="solid" accessibilityLabel="More options" size={40} />
          <IconButton icon="chevronDown" variant="plain" accessibilityLabel="Close player" size={40} iconSize={26} />
          <IconButton icon="share" variant="glass" accessibilityLabel="Share" size={40} />
          <IconButton accessibilityLabel="Like" checked={liked} onPress={() => setLiked((v) => !v)} variant="plain" size={40}>
            <Icon name="heart" size={22} color={liked ? colors.accent : colors.icon} filled={liked} />
          </IconButton>
        </Row>
      </Section>

      <Section title="Buttons">
        <GradientButton label="Continue with Navidrome" icon="server" onPress={noop} />
        <GradientButton label="Play" leading={<Icon name="play" size={16} color={colors.text} filled />} onPress={noop} />
        <GhostButton label="Continue with another server" icon="globe" onPress={noop} />
        <Row>
          <GradientButton label="Log In" onPress={noop} style={styles.flex} />
          <GradientButton label="Signing in" loading style={styles.flex} />
        </Row>
        <Row>
          <GhostButton label="Retry" icon="refresh" tone="outline" onPress={noop} style={styles.flex} />
          <GhostButton label="Sign out" icon="logout" tone="danger" onPress={noop} style={styles.flex} />
        </Row>
      </Section>

      <Section title="Fields">
        <SearchField value={query} onChangeText={setQuery} />
        <View style={styles.login}>
          <TextField icon="server" placeholder="Server address" value={server} onChangeText={setServer} autoCapitalize="none" keyboardType="url" />
          <TextField icon="user" placeholder="Username" value={user} onChangeText={setUser} autoCapitalize="none" />
          <TextField icon="lock" placeholder="Password" secure value={password} onChangeText={setPassword} error={password ? null : 'Enter your password'} />
          <Divider label="or" />
        </View>
      </Section>

      <Section title="Chips">
        <ChipRow options={SEARCH_CHIPS} value={searchChip} onChange={setSearchChip} inset={spacing.margin} style={styles.bleed} />
        <ChipRow options={LIBRARY_CHIPS} value={libraryChip} onChange={setLibraryChip} layout="fill" />
        <Row>
          <Chip label="Downloaded" icon="downloaded" active />
          <Chip label="Disabled" disabled />
        </Row>
      </Section>

      <Section title="Section headers">
        <SectionHeader title="Trending now" onAction={noop} />
        <SectionHeader title="Your favorites" actionLabel="Recently added" actionIcon="filter" onAction={() => setSortOpen(true)} />
        <SectionHeader title="Up Next" size="sheet" onAction={noop} />
        <SectionHeader title="Custom trailing slot" right={<Chip label="Downloaded" icon="downloaded" accessibilityRole="togglebutton" active />} />
      </Section>

      <Section title="Cards">
        <Label>AlbumCard 144 x 187</Label>
        <Bleed>
          {ALBUMS.map((a) => (
            <AlbumCard key={a.id} title={a.title} subtitle={a.artist} coverUri={ART[a.art]} recyclingKey={a.id} onPress={noop} />
          ))}
        </Bleed>
        <Label>SquareCard / PlaylistCard</Label>
        <Bleed>
          <SquareCard title="Late Night Drive" subtitle="24 songs" coverUri={ART[2]} onPress={noop} onMore={noop} />
          <SquareCard title="Mira Vale" subtitle="Artist" coverUri={ART[1]} round onPress={noop} />
          <PlaylistCard title="Focus Flow" subtitle="18 songs" coverUri={ART[4]} badge="Smart" onPress={noop} onMore={noop} />
          <SquareCard title="Empty art" subtitle="No cover" onPress={noop} />
        </Bleed>
        <Label>GenreTile (2 columns, gutter 20)</Label>
        <View style={styles.grid}>
          {GENRES.map((g, i) => (
            <GenreTile key={g} label={g} imageUri={ART[i % ART.length]} width={gridWidth} onPress={noop} />
          ))}
        </View>
        <Label>LikedSongsCard</Label>
        <LikedSongsCard count={342} onPress={noop} />
        <LikedSongsCard count={342} variant="play" onPress={noop} onPlay={noop} />
      </Section>

      <Section title="Song rows">
        <Label>compact (Home) with duration</Label>
        <View>
          {SONGS.slice(0, 2).map((s) => (
            <SongRow
              key={s.id}
              size="compact"
              title={s.title}
              subtitle={s.artist}
              explicit={s.explicit}
              coverUri={ART[s.art]}
              recyclingKey={s.id}
              trailing="duration"
              duration={formatClock(s.durationSec)}
              onPress={noop}
            />
          ))}
        </View>
        <Label>large (Favorites / Up Next) with states</Label>
        <View>
          <SongRow title={now.title} subtitle={now.artist} explicit coverUri={ART[now.art]} active playing={playing} liked onPress={noop} onMore={noop} />
          <SongRow title={SONGS[2].title} subtitle={SONGS[2].artist} coverUri={ART[2]} download={{ status: 'downloading', progress: 0.42 }} onMore={noop} />
          <SongRow title={SONGS[3].title} subtitle={SONGS[3].artist} explicit coverUri={ART[3]} download={{ status: 'ready' }} onMore={noop} />
          <SongRow title={SONGS[4].title} subtitle={SONGS[4].artist} coverUri={ART[4]} download={{ status: 'failed' }} trailing="remove" onRemove={noop} />
          <SongRow title={SONGS[5].title} subtitle={SONGS[5].artist} coverUri={ART[5]} unavailable onMore={noop} />
          <SongRow title={SONGS[1].title} subtitle={SONGS[1].artist} leading="index" index={7} size="regular" trailing="duration" duration="3:18" />
          <SongRow title={SONGS[0].title} subtitle={SONGS[0].artist} leading="index" index={8} size="regular" active playing={playing} trailing="duration" duration="3:51" />
        </View>
        <Label>ArtistRow</Label>
        <View>
          <ArtistRow name="Mira Vale" subtitle="Artist" imageUri={ART[1]} trailing="remove" onRemove={noop} onPress={noop} />
          <ArtistRow name="Low Tide Radio" subtitle="Album · Mira Vale" imageUri={ART[1]} shape="square" trailing="chevron" onPress={noop} />
        </View>
      </Section>

      <Section title="Indicators">
        <Row gap={spacing.lg} wrap>
          <ExplicitBadge />
          <ExplicitBadge tone="light" size={14} />
          <Equalizer playing={playing} />
          <Equalizer playing={false} />
          <DownloadIndicator status="queued" />
          <DownloadIndicator status="downloading" progress={0.66} />
          <DownloadIndicator status="ready" />
          <DownloadIndicator status="failed" />
          <ProgressRing size={22} progress={0.3} />
          <CoverArt size={40} />
          <CoverArt size={40} round fallbackIcon="artist" />
        </Row>
        <Label>ProgressBar: number (smoothed), gradient, SharedValue</Label>
        <ProgressBar progress={position / now.durationSec} accessibilityLabel="Song progress" />
        <ProgressBar progress={0.62} gradient height={4} />
        <ProgressBar progress={sweep} height={2.5} trackColor={colors.trackDeep} fillColor="#FFFFFF" />
      </Section>

      <Section title="Playback">
        <Marquee text={LONG_TITLE} variant="playerTitle" />
        <AppText variant="playerArtist">{now.artist}</AppText>
        <SeekSlider positionSec={position} durationSec={now.durationSec} onSeek={(sec) => setPosition(Math.floor(sec))} />
        <View style={styles.transport}>
          <TransportButton icon="shuffle" tone="toggle" active={shuffle} size={20} accessibilityLabel="Shuffle" onPress={() => setShuffle((v) => !v)} />
          <TransportButton icon="previous" accessibilityLabel="Previous song" onPress={() => setPosition(0)} />
          <PlayPauseButton playing={playing} onPress={() => setPlaying((v) => !v)} glow />
          <TransportButton icon="next" accessibilityLabel="Next song" onPress={noop} />
          <TransportButton
            icon={repeat === 'one' ? 'repeatOne' : 'repeat'}
            tone="toggle"
            active={repeat !== 'off'}
            size={18}
            accessibilityLabel={repeat === 'off' ? 'Repeat off' : repeat === 'all' ? 'Repeat all' : 'Repeat one'}
            onPress={cycleRepeat}
          />
        </View>
        <Row>
          <PlayPauseButton playing={false} variant="light" size={48} />
          <PlayPauseButton playing buffering size={48} />
          <PlayPauseButton playing={playing} variant="plain" size={38} iconSize={22} onPress={() => setPlaying((v) => !v)} />
        </Row>
        <SeekSlider positionSec={50} durationSec={241} timeMode="remaining" onSeek={noop} trackHeight={6} thumbSize={0} fillColor="#FFFFFF" trackColor={colors.trackDeep} />
        <SeekSlider positionSec={0} durationSec={0} onSeek={noop} disabled />
      </Section>

      <Section title="Mini player">
        <MiniPlayer
          title={now.title}
          artist={now.artist}
          explicit
          coverUri={ART[now.art]}
          recyclingKey={now.id}
          playing={playing}
          progress={position / now.durationSec}
          onPress={noop}
          onPlayPause={() => setPlaying((v) => !v)}
          onNext={noop}
        />
        <MiniPlayer title={LONG_TITLE} artist={SONGS[2].artist} coverUri={ART[2]} playing={false} progress={0.2} status="Connecting…" nextDisabled />
      </Section>

      <Section title="Chrome">
        <FloatingTabBar activeTab={tab} onPress={setTab} badges={{ profile: true }} />
        <View style={styles.chromeBox}>
          <GlowBackground variant="soft" />
          <ChromeStack
            separator={false}
            miniPlayer={<MiniPlayer title={SONGS[1].title} artist={SONGS[1].artist} coverUri={ART[1]} playing={playing} progress={0.35} />}
            tabBar={<FloatingTabBar activeTab={tab} onPress={setTab} />}
          />
        </View>
      </Section>

      <Section title="Overlays">
        <Row>
          <GhostButton label="Up Next" icon="queue" onPress={() => setUpNextOpen(true)} style={styles.flex} />
          <GhostButton label="Lyrics" icon="lyrics" onPress={() => setLyricsOpen(true)} style={styles.flex} />
        </Row>
        <Row>
          <GhostButton label="Song actions" icon="more" onPress={() => setActionsOpen(true)} style={styles.flex} />
          <GhostButton
            label="Toast"
            icon="info"
            onPress={() => showToast({ message: 'Added to Late Night Drive', kind: 'success', action: { label: 'Undo', onPress: noop } })}
            style={styles.flex}
          />
        </Row>
        <Toast message="Saved for offline listening" kind="success" />
        <Toast message="Could not reach the server. Showing saved music." kind="error" actionLabel="Retry" onAction={noop} onDismiss={noop} closable />
      </Section>

      <Section title="Empty and loading">
        <EmptyState icon="heart" title="No liked songs yet" message="Tap the heart on any song to keep it here." actionLabel="Browse music" onAction={noop} />
        <EmptyState compact tone="error" icon="offline" title="You're offline" message="Downloaded music is still available." secondaryLabel="Show downloads" onSecondary={noop} />
        <SkeletonGroup style={styles.skeletons}>
          <Row>
            <SkeletonCard />
            <SkeletonCard width={120} height={120} caption />
          </Row>
          <SkeletonSongRow />
          <SkeletonSongRow size="compact" />
          <Skeleton width="40%" height={14} round />
        </SkeletonGroup>
      </Section>

      <Section title="Glow backgrounds">
        <Bleed>
          {GLOWS.map((g) => (
            <View key={g} style={styles.glowBox}>
              <GlowBackground variant={g} width={120} height={220} />
              <AppText variant="captionSmall" color={colors.text} style={styles.glowLabel}>
                {g}
              </AppText>
            </View>
          ))}
        </Bleed>
      </Section>

      <Section title="Color and gradients">
        <Row wrap gap={spacing.sm}>
          {Object.entries(palette).map(([name, hex]) => (
            <View key={name} style={styles.swatchBox}>
              <View style={[styles.swatch, { backgroundColor: hex }]} />
              <AppText variant="captionSmall">{name}</AppText>
            </View>
          ))}
        </Row>
        {(['button', 'play', 'brand', 'avatar'] as const).map((g) => (
          <GradientView key={g} name={g} style={styles.gradient}>
            <AppText variant="chip">{g}</AppText>
          </GradientView>
        ))}
      </Section>

      <Section title="Typography">
        {ROLES.map((role) => (
          <View key={role} style={styles.typeRow}>
            <AppText variant="captionSmall" style={styles.typeName}>
              {role}
            </AppText>
            <AppText variant={role} numberOfLines={1} style={styles.flex}>
              {role === 'lyric' ? LYRICS[0] : 'Neon Harbor 4:32'}
            </AppText>
          </View>
        ))}
      </Section>

      <Section title="Icons">
        <View style={styles.iconGrid}>
          {ICON_NAMES.map((name) => (
            <View key={name} style={styles.iconCell}>
              <Icon name={name} size={24} />
              <AppText variant="captionSmall" numberOfLines={1} style={styles.iconName}>
                {name}
              </AppText>
            </View>
          ))}
        </View>
      </Section>

      <Sheet
        visible={upNextOpen}
        onClose={() => setUpNextOpen(false)}
        snapPoints={['45%', '88%']}
        variant="glass"
        title="Up Next"
        headerRight={
          <AppText variant="seeAllSmall" accessibilityRole="button">
            See all
          </AppText>
        }
        scrollable
      >
        <View style={styles.sheetList}>
          {SONGS.map((s, i) => (
            <SongRow
              key={s.id}
              title={s.title}
              subtitle={s.artist}
              explicit={s.explicit}
              coverUri={ART[s.art]}
              recyclingKey={s.id}
              active={i === 0}
              playing={playing && i === 0}
              onMore={noop}
            />
          ))}
        </View>
      </Sheet>

      <Sheet visible={lyricsOpen} onClose={() => setLyricsOpen(false)} snapPoints={['70%']} variant="lyrics" title="Lyrics">
        <View style={styles.lyrics}>
          {LYRICS.map((line, i) => (
            <AppText key={line} variant="lyric" color={i === 1 ? colors.text : i < 1 ? colors.textTertiary : colors.textSecondary}>
              {line}
            </AppText>
          ))}
          <GhostButton label="Share Lyrics" icon="share" onPress={noop} style={styles.shareLyrics} />
        </View>
      </Sheet>

      <ActionSheet
        visible={actionsOpen}
        onClose={() => setActionsOpen(false)}
        header={{ title: now.title, subtitle: now.artist, coverUri: ART[now.art], explicit: true }}
        actions={actions}
      />
      <ActionSheet visible={sortOpen} onClose={() => setSortOpen(false)} title="Sort by" actions={sortActions} />
    </Screen>
  );
}

export default Gallery;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { paddingTop: spacing.lg, paddingBottom: spacing.sm, gap: 6 },
  section: { marginTop: spacing.xxl },
  sectionBody: { marginTop: spacing.md, gap: spacing.md },
  label: { marginTop: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexWrap: 'wrap' },
  bleed: { marginHorizontal: -spacing.margin },
  bleedContent: { paddingHorizontal: spacing.margin },
  login: { gap: 10, paddingHorizontal: 44 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.gutter, rowGap: 11 },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  chromeBox: { height: 210, borderRadius: radii.lg, overflow: 'hidden', marginHorizontal: -spacing.margin },
  skeletons: { gap: spacing.md },
  glowBox: { width: 120, height: 220, borderRadius: radii.card, overflow: 'hidden' },
  glowLabel: { position: 'absolute', left: 8, bottom: 8 },
  swatchBox: { alignItems: 'center', gap: 4, width: 64 },
  swatch: { width: 44, height: 44, borderRadius: 22 },
  gradient: { height: 40, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  typeName: { width: 96 },
  iconGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  iconCell: { width: '20%', alignItems: 'center', paddingVertical: 10, gap: 6 },
  iconName: { fontSize: 9, lineHeight: 11 },
  sheetList: { paddingHorizontal: spacing.lg, gap: 2 },
  lyrics: { paddingHorizontal: spacing.xxl, paddingTop: spacing.lg, gap: 18 },
  shareLyrics: { alignSelf: 'flex-start', marginTop: spacing.sm },
});
