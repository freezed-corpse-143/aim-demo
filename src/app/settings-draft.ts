import type { Preferences, RoundParams, Settings } from '../model/types';
import { defaultPreferences, defaultSettings, defaultTraining } from '../store/migrations';
import type { ConfigSnapshot } from './config';

const sections: { settings?: (keyof Settings)[]; prefs?: (keyof Preferences)[]; training?: (keyof RoundParams)[] }[] = [
  { settings: ['sensitivity','dpi','invertY','calibration'], prefs: ['rawInput'] },
  { settings: ['crosshairId','crosshairScale'] },
  { settings: ['audio'], prefs: ['background','imageId','musicId','musicName','brightness','musicVolume'] },
  { prefs: ['targetColor','hollow','marker','trail'], training: ['radiusPx'] },
  { prefs: ['mode','intervalMs','beatStep','leadMs','aliveMode','aliveMs','aliveLimit','position'], training: ['areaW','areaH','refreshDelayMs'] },
  { settings: ['audio','hitSoundPackId'] },
  { settings: ['logSampleHz'], prefs: ['saveHistory'] },
];

function pick<T extends object>(from: T, keys: (keyof T)[] = []) {
  const patch: Partial<T> = {};
  for (const key of keys) patch[key] = from[key];
  return patch;
}

export class SettingsDraft {
  settings: Settings;
  training: RoundParams;
  preferences: Preferences;
  dirty = false;

  constructor(public section: number, snapshot: ConfigSnapshot) {
    this.settings = { ...snapshot.settings, audio: { ...snapshot.settings.audio } };
    this.training = { ...snapshot.training };
    this.preferences = { ...defaultPreferences(), ...snapshot.settings.preferences };
  }

  reset() {
    const fields = sections[this.section];
    Object.assign(this.settings, pick(defaultSettings(), fields.settings));
    Object.assign(this.preferences, pick(defaultPreferences(), fields.prefs));
    Object.assign(this.training, pick(defaultTraining(), fields.training));
    this.dirty = true;
  }

  changes(current: ConfigSnapshot) {
    const fields = sections[this.section];
    const settings = pick(this.settings, fields.settings);
    if (fields.prefs) {
      settings.preferences = { ...defaultPreferences(), ...current.settings.preferences, ...pick(this.preferences, fields.prefs) };
    }
    const training = pick(this.training, fields.training);
    if (fields.training?.some(k => training[k] !== current.training[k])) training.preset = 'custom';
    return { settings, training };
  }
}
