// "Add songs" picker for an editable playlist: local search (or recently added when empty),
// multi-select, one checked write for the whole selection.

import { FlashList } from '@shopify/flash-list';
import Check from 'lucide-react-native/icons/check';
import { useEffect, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { searchSongs } from '@/db/repo/search';
import { listSongs } from '@/db/repo/songs';
import type { SongRow } from '@/db/types';
import { C, ErrorLine, GhostButton, GradientButton, M, SearchInput, Txt } from '@/features/library/kit';
import { SongItem } from '@/features/library/rows';
import { colors } from '@/ui/tokens';

export function AddSongsSheet({
  visible,
  busy,
  error,
  onAdd,
  onClose,
}: {
  visible: boolean;
  busy?: boolean;
  error?: string | null;
  onAdd: (songIds: string[]) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<SongRow[]>([]);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);

  // Each opening starts with an empty search and selection (state adjusted during render).
  const [shown, setShown] = useState(visible);
  if (visible !== shown) {
    setShown(visible);
    if (!visible) {
      setQuery('');
      setPicked([]);
    }
  }

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const t = setTimeout(() => {
      const q = query.trim();
      (q ? searchSongs(q, { limit: 60 }) : listSongs({ sort: 'added', limit: 60 }))
        .then((r) => {
          if (!alive) return;
          setRows(r);
          setReadFailed(false);
        })
        .catch(() => {
          if (!alive) return;
          setRows([]);
          setReadFailed(true);
        });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [visible, query, attempt]);

  const toggle = (song: SongRow) =>
    setPicked((p) => (p.includes(song.id) ? p.filter((x) => x !== song.id) : [...p, song.id]));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: 16, paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.header}>
          <Txt variant="title" style={{ flex: 1 }}>
            Add songs
          </Txt>
          <GhostButton label="Close" onPress={onClose} style={styles.close} />
        </View>
        <SearchInput value={query} onChangeText={setQuery} placeholder="Find songs in your library" />
        <FlashList
          data={rows}
          keyExtractor={(s) => s.id}
          extraData={picked}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item, index }) => (
            <SongItem
              song={item}
              index={index}
              onPress={toggle}
              trailing={picked.includes(item.id) ? <Check size={20} color={C.accent} strokeWidth={2.4} style={{ marginRight: 10 }} /> : null}
            />
          )}
          ListEmptyComponent={
            readFailed ? (
              <ErrorLine message="Could not search your library on this device." onRetry={() => setAttempt((n) => n + 1)} />
            ) : (
              <Txt variant="caption" style={{ padding: M, textAlign: 'center' }}>
                {query.trim() ? 'No songs match.' : 'Your library has no songs yet.'}
              </Txt>
            )
          }
          contentContainerStyle={{ paddingTop: 8 }}
        />
        {error ? (
          <Txt variant="caption" color={C.danger} style={{ paddingHorizontal: M, paddingBottom: 8 }}>
            {error}
          </Txt>
        ) : null}
        <GradientButton
          label={busy ? 'Saving…' : picked.length ? `Add ${picked.length} ${picked.length === 1 ? 'song' : 'songs'}` : 'Add songs'}
          onPress={() => onAdd(picked)}
          disabled={busy || picked.length === 0}
          style={{ marginHorizontal: M }}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.sheet, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: M },
  close: { height: 36, paddingHorizontal: 14 },
});
