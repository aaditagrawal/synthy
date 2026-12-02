// Bottom sheet listing selectable options (library ⋯ menu, settings pickers). Uses the platform
// Modal so it layers above the global bottom chrome and keeps focus handling native. Rows and
// glyphs come from src/ui (Touchable, Icon, AppText) so the sheet matches the app's action sheets.

import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, Touchable, colors, glyphInk, glyphPull, metrics, radii, spacing, type IconName } from '@/ui';

import { C, M, Txt } from './kit';

export interface SheetOption {
  key: string;
  label: string;
  description?: string;
  /** Leading glyph (shortcut rows such as "Downloads" or "Settings"). */
  icon?: IconName;
  selected?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface SheetSection {
  title?: string;
  options: SheetOption[];
}

export function OptionSheet({
  visible,
  title,
  sections,
  onClose,
}: {
  visible: boolean;
  title?: string;
  sections: SheetSection[];
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.root}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.md }]}>
          <View style={styles.handle} />
          {title ? (
            <Txt variant="sheetTitle" style={styles.title}>
              {title}
            </Txt>
          ) : null}
          <ScrollView bounces={false} contentContainerStyle={styles.scroll}>
            {sections.map((section, si) =>
              section.options.length === 0 ? null : (
                <View key={section.title ?? `s${si}`} style={si > 0 ? styles.sectionGap : null}>
                  {section.title ? (
                    <Txt variant="caption" style={styles.sectionTitle} accessibilityRole="header">
                      {section.title}
                    </Txt>
                  ) : null}
                  {section.options.map((o) => {
                    const tint = o.destructive ? C.danger : o.selected ? C.accent : C.textPrimary;
                    return (
                      <Touchable
                        key={o.key}
                        accessibilityRole="menuitem"
                        accessibilityLabel={o.description ? `${o.label}, ${o.description}` : o.label}
                        accessibilityState={{ selected: !!o.selected, disabled: !!o.disabled }}
                        disabled={o.disabled}
                        onPress={() => {
                          onClose();
                          o.onSelect();
                        }}
                        style={styles.option}
                      >
                        {o.icon ? <Icon name={o.icon} size={20} color={o.destructive ? C.danger : colors.icon} strokeWidth={1.6} /> : null}
                        <View style={styles.optionText}>
                          <Txt variant="rowTitleLarge" color={tint}>
                            {o.label}
                          </Txt>
                          {o.description ? <Txt variant="rowSubtitle">{o.description}</Txt> : null}
                        </View>
                        {o.selected ? (
                          <View style={styles.check}>
                            <Icon name="check" size={18} color={C.accent} strokeWidth={2.4} />
                          </View>
                        ) : null}
                        {o.icon && !o.selected ? (
                          <View style={styles.chevron}>
                            <Icon name="chevronRight" size={18} color={colors.iconTertiary} strokeWidth={1.6} />
                          </View>
                        ) : null}
                      </Touchable>
                    );
                  })}
                </View>
              ),
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: colors.backdrop },
  sheet: {
    backgroundColor: colors.sheet,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    maxHeight: '80%',
    paddingTop: spacing.sm,
  },
  handle: {
    alignSelf: 'center',
    width: metrics.sheetHandle.width,
    height: metrics.sheetHandle.height,
    borderRadius: 2,
    backgroundColor: colors.handle,
    marginBottom: spacing.sm,
  },
  // Same metrics as the src/ui ActionSheet (system-changes SC-4): header 4 / 12, rows with 8 pt padding, icon → label
  // `rowLead`, title → description `textPair`, the trailing chevron's ink on the right gutter.
  title: { paddingHorizontal: M, paddingTop: spacing.xs, paddingBottom: spacing.md },
  scroll: { paddingBottom: spacing.xs },
  sectionGap: { marginTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, paddingTop: spacing.xs },
  sectionTitle: { paddingHorizontal: M, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  option: { minHeight: 52, paddingHorizontal: M, paddingVertical: spacing.rowPadding, flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead },
  optionText: { flex: 1, gap: spacing.textPair },
  chevron: { marginRight: -glyphPull('chevronRight', 'right', 18, 18, 1.6) },
  // The selected check's ink ends on the gutter too (system-changes SC-13; lucide check spans x 4..20 of 24).
  check: { marginRight: -glyphInk('check', 'right', 18, 2.4) },
});
