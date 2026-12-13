import { describe, expect, it } from "vitest";
import {
  MAX_HIT_SOUND_BYTES,
  SoundImportError,
  importHitSound,
  importKillSequence,
  normalizationGainDb,
  sha256Hex,
  sniffAudioFormat,
  type AudioFileLike,
  type DecodedLike,
  type ImportDeps,
} from "../../src/audio/import";

function withText(text: string, length = 32): ArrayBuffer {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes.buffer;
}

function riff(): ArrayBuffer {
  const bytes = new Uint8Array(44);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  return bytes.buffer;
}

function id3(): ArrayBuffer {
  return withText("ID3");
}

function frameSync(): ArrayBuffer {
  const bytes = new Uint8Array(32);
  bytes[0] = 0xff;
  bytes[1] = 0xfb;
  return bytes.buffer;
}

function ogg(): ArrayBuffer {
  return withText("OggS");
}

function decoded(channels: Float32Array[], duration = 0.1): DecodedLike {
  return {
    duration,
    sampleRate: 48000,
    numberOfChannels: channels.length,
    getChannelData: (index) => channels[index]!,
  };
}

const deps = (over: Partial<ImportDeps> = {}): ImportDeps => ({
  digest: async () => "a".repeat(64),
  decode: async () => decoded([new Float32Array([0.5, -0.5])]),
  ...over,
});

const file = (bytes: ArrayBuffer, name = "hit.wav"): AudioFileLike => ({
  name,
  size: bytes.byteLength,
  arrayBuffer: async () => bytes,
});

describe("sniffAudioFormat", () => {
  it("recognizes wav / mp3 (id3 or frame sync) / ogg", () => {
    expect(sniffAudioFormat(riff())).toBe("wav");
    expect(sniffAudioFormat(id3())).toBe("mp3");
    expect(sniffAudioFormat(frameSync())).toBe("mp3");
    expect(sniffAudioFormat(ogg())).toBe("ogg");
    expect(sniffAudioFormat(new Uint8Array(16).buffer)).toBeNull();
    expect(sniffAudioFormat(new Uint8Array(4).buffer)).toBeNull();
  });
});

describe("normalizationGainDb", () => {
  it("moves the peak to -1 dBFS", () => {
    expect(normalizationGainDb([new Float32Array([0.5, -0.5])])).toBeCloseTo(5.02, 2);
  });

  it("leaves silence alone and caps extreme gains", () => {
    expect(normalizationGainDb([new Float32Array([0, 0])])).toBe(0);
    expect(normalizationGainDb([new Float32Array([1e-6])])).toBe(24);
  });
});

describe("importHitSound", () => {
  it("builds a pack and asset from decoded metadata", async () => {
    const imported = await importHitSound(file(riff()), deps());
    expect(imported.asset).toMatchObject({
      id: "sa_aaaaaaaaaaaa",
      mime: "audio/wav",
      durationMs: 100,
      sampleRate: 48000,
      channels: 1,
      bytes: 44,
      gainDb: 5.02,
    });
    expect(imported.pack).toMatchObject({
      id: "hs_aaaaaaaaaaaa",
      name: "hit.wav",
      hit: { assetId: "sa_aaaaaaaaaaaa", gainDb: 5.02, pitchJitterSemitones: 0 },
      polyphony: 8,
      retriggerMs: 30,
    });
  });

  it("rejects files over 3 MB before reading", async () => {
    const fileLike: AudioFileLike = {
      name: "big.wav",
      size: MAX_HIT_SOUND_BYTES + 1,
      arrayBuffer: async () => {
        throw new Error("should not read");
      },
    };
    await expect(importHitSound(fileLike, deps())).rejects.toMatchObject({
      code: "too-large",
    });
  });

  it("rejects unknown containers", async () => {
    await expect(importHitSound(file(new Uint8Array(64).buffer), deps())).rejects.toBeInstanceOf(
      SoundImportError,
    );
    await expect(importHitSound(file(new Uint8Array(64).buffer), deps())).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  it("wraps decode failures", async () => {
    await expect(
      importHitSound(
        file(riff()),
        deps({
          decode: async () => {
            throw new Error("bad data");
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "decode" });
  });

  it("rejects empty decoded audio", async () => {
    await expect(
      importHitSound(
        file(riff()),
        deps({ decode: async () => decoded([new Float32Array([0])], 0) }),
      ),
    ).rejects.toMatchObject({ code: "decode" });
  });
});

describe("importKillSequence", () => {
  const sounds = [1, 2, 3, 4, 5].map((n) => {
    const bytes = new Uint8Array(riff());
    bytes[43] = n;
    return file(bytes.buffer, `Gaia's Vengeance Kill ${n}.wav`);
  });

  it("按 Kill 编号排序五段并生成可轮播的单个音效包", async () => {
    const { pack, imports } = await importKillSequence(
      [sounds[4]!, sounds[2]!, sounds[0]!, sounds[3]!, sounds[1]!],
      deps({ digest: sha256Hex }),
    );
    expect(imports).toHaveLength(5);
    expect(imports[0]!.asset.sha256).toBe(await sha256Hex(await sounds[0]!.arrayBuffer()));
    expect(imports[4]!.asset.sha256).toBe(await sha256Hex(await sounds[4]!.arrayBuffer()));
    expect(pack.sequence?.map((part) => part.assetId)).toEqual(imports.map((part) => part.asset.id));
    expect(pack.hit).toMatchObject(pack.sequence![0]!);
    expect(pack.name).toContain("Kill 1–5");
  });

  it("文件缺失、重复编号或音频损坏时整体拒绝", async () => {
    await expect(importKillSequence(sounds.slice(0, 4), deps())).rejects.toThrow(/5/);
    await expect(importKillSequence([...sounds.slice(0, 4), sounds[0]!], deps())).rejects.toThrow(/重复|编号/);
    await expect(importKillSequence([...sounds.slice(0, 4), file(new Uint8Array(20).buffer, "Kill 5.wav")], deps()))
      .rejects.toThrow(/wav|mp3|ogg/);
  });
});

describe("sha256Hex", () => {
  it("matches the known digest of an empty buffer", async () => {
    expect(await sha256Hex(new ArrayBuffer(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});
