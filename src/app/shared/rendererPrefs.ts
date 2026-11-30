/** 画面跟着设置走：球上的图案（设置里改了马上换） */
import type { Renderer } from '@/render/Renderer';
import { loadPrefs, onPrefsChange } from './prefs';

export function bindRendererPrefs(r: Renderer): void {
  r.setBallPattern(loadPrefs().ballPattern);
  onPrefsChange((p) => r.setBallPattern(p.ballPattern));
}
