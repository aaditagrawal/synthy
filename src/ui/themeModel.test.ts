import { describe, expect, test } from 'bun:test';

import { createSettingsStore } from '@/state/settingsStore';
import { sanitizeSettings } from '@/state/settingsModel';

import { colors, palette } from './tokens';
import { COLOR_THEMES, themeColor, themedValues } from './themeModel';

const luminance = (hex: string) => {
  const rgb = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c+0.055)/1.055)**2.4);
  return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722;
};
const contrast = (a: string,b: string) => { const x=luminance(a),y=luminance(b); return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05); };

describe('theme preferences and accessible accent roles', () => {
  test('every accent is readable on the app background and selected fills support white labels', () => {
    for (const theme of COLOR_THEMES) {
      expect(contrast(theme.accent, colors.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#FFFFFF', theme.selectedFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#FFFFFF', theme.start)).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#FFFFFF', theme.end)).toBeGreaterThanOrEqual(4.5);
    }
  });
  test('theme styles retain neutral/semantic colors, separate foreground/fill, and keep stable references', () => {
    const base: Record<string, Record<string, string>> = { text: {color:palette.pink}, selected:{backgroundColor:palette.pink}, neutral:{color:colors.text}, error:{color:colors.danger} };
    for (const theme of COLOR_THEMES) {
      const styled = themedValues(base,theme);
      expect(styled.text.color).toBe(theme.accent);
      expect(styled.selected.backgroundColor).toBe(theme.selectedFill);
      expect(styled.neutral.color).toBe(colors.text); expect(styled.error.color).toBe(colors.danger);
      expect(themedValues(base,theme)).toBe(styled);
      expect(themeColor(colors.link,theme)).toBe(theme.accent);
    }
    expect(base.text.color).toBe(palette.pink);
  });
  test('blur preferences persist on restart, stay separate by account, and old color themes migrate to Graphite', () => {
    const data = new Map<string,string>();
    const kv={getSync:(k:string)=>data.get(k)??null,setSync:(k:string,v:string)=>{data.set(k,v);},removeSync:(k:string)=>{data.delete(k);}};
    const first=createSettingsStore(kv); first.bindAccount('a'); first.store.getState().set('surfaceBlur',false);
    first.bindAccount('b'); expect(first.store.getState().surfaceBlur).toBe(true);
    const second=createSettingsStore(kv); second.bindAccount('a'); expect(second.store.getState().surfaceBlur).toBe(false);
    data.set('beatly.settings.b',JSON.stringify({colorTheme:'ember', musicFolderId:3, streamQualityWifi:'opus160'})); second.bindAccount('b');
    expect(second.store.getState().colorTheme).toBe('graphite');
    expect(second.store.getState().musicFolderId).toBe(3);
    expect(second.store.getState().streamQualityWifi).toBe('opus160');
    for(const colorTheme of ['violet','iris','ember','dusk','unknown']) expect(sanitizeSettings({colorTheme}).colorTheme).toBe('graphite');
  });
});
