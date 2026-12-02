import { BlurTargetView } from 'expo-blur';
import { createContext, use, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type ViewInstance } from 'react-native';

interface BlurContextValue {
  target: RefObject<ViewInstance | null>;
  reducedTransparency: boolean;
}

const BlurContext = createContext<BlurContextValue | null>(null);

/** One native capture target shared by the surfaces drawn after this scene's content. */
export function BlurScene({ children, overlay }: { children: ReactNode; overlay?: ReactNode }) {
  const target = useRef<ViewInstance | null>(null);
  const [reducedTransparency, setReducedTransparency] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let active = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(value => { if (active) setReducedTransparency(value); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setReducedTransparency);
    return () => { active = false; sub.remove(); };
  }, []);
  const value = useMemo(() => ({ target, reducedTransparency }), [reducedTransparency]);
  return (
    <BlurContext value={value}>
      <View style={styles.scene}>
        <BlurTargetView ref={target} style={styles.scene}>{children}</BlurTargetView>
        {overlay}
      </View>
    </BlurContext>
  );
}

export function useBlurScene() { return use(BlurContext); }

const styles = StyleSheet.create({ scene: { flex: 1 } });
