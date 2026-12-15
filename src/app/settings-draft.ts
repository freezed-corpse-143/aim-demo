import type { Preferences, RoundParams, Settings } from '../model/types';
import { defaultPreferences, defaultSettings, defaultTraining } from '../store/migrations';
import type { ConfigSnapshot } from './config';

type AudioKey = keyof Settings['audio'];

/* audio 按字段归属：背景只管音乐静音，音效管其余；避免分区重置/保存互相覆盖。 */
const sections: { settings?: (keyof Settings)[]; audio?: AudioKey[]; prefs?: (keyof Preferences)[]; training?: (keyof RoundParams)[] }[] = [
  { settings: ['sensitivity','dpi','invertY','calibration'], prefs: ['rawInput'] },
  { settings: ['crosshairId','crosshairScale'] },
  { audio: ['musicMuted'], prefs: ['background','imageId','musicId','musicName','brightness','musicVolume'] },
  { prefs: ['targetColor','hollow','marker','trail','trailMode','trailLengthPx','trailLengthMs'], training: ['radiusPx'] },
  { prefs: ['mode','intervalMs','beatStep','leadMs','aliveMode','aliveMs','aliveLimit','position','positionRadiusPx','positionThresholdPx'], training: ['areaW','areaH','refreshDelayMs'] },
  { audio: ['masterVolume','hitVolume','muted','hitMuted'], settings: ['hitSoundPackId'], prefs: ['echoStrategy','echoBoostDb','echoBoostMs'] },
  { prefs: ['playPolicy','playRounds'], training: ['durationSec'] },
  { settings: ['logSampleHz'], prefs: ['saveHistory', 'recordTraining'] },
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
    const defaults = defaultSettings();
    if (fields.audio) Object.assign(this.settings.audio, pick(defaults.audio, fields.audio));
    Object.assign(this.settings, pick(defaults, fields.settings));
    Object.assign(this.preferences, pick(defaultPreferences(), fields.prefs));
    Object.assign(this.training, pick(defaultTraining(), fields.training));
    this.dirty = true;
  }

  changes(current: ConfigSnapshot) {
    const fields = sections[this.section];
    const settings: Partial<Settings> = pick(this.settings, fields.settings);
    if (fields.audio) {
      settings.audio = { ...current.settings.audio, ...pick(this.settings.audio, fields.audio) };
    }
    if (fields.prefs) {
      settings.preferences = { ...defaultPreferences(), ...current.settings.preferences, ...pick(this.preferences, fields.prefs) };
    }
    const training = pick(this.training, fields.training);
    if (fields.training?.some(k => training[k] !== current.training[k])) training.preset = 'custom';
    return { settings, training };
  }
}
