import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPTION_STYLE } from './caption-style.ts';
import { newCaptionLayer } from './captions.ts';
import { clipFromWords } from './clips.ts';
import { DEFAULT_CHROMA_KEY } from './chroma-key.ts';
import { defaultColor, defaultParams, type EffectName } from './effects.ts';
import { defaultVideoLayer } from './framing.ts';
import { DEFAULT_MOTION } from './motion.ts';
import { DEFAULT_CUTOUT_STYLE, MAX_CUTOUT_OUTLINE } from './cutout.ts';
import { DEFAULT_TEXT_STYLE, MAX_TEXT_CHARS } from './text-style.ts';
import { DTW_START_SHIFT, MAX_CLIP_SECONDS, newProject, parseProject, PROJECT_FORMAT, ProjectFormatError, serializeProject, type Project } from './project.ts';

const sample: Project = {
  ...newProject('Epizoda 12', '6c1f0d6e-6a2b-4a7e-9d0e-3f1f5b2a9c11'),
  source: {
    path: 'D:\\Video\\epizoda-12.mp4',
    size: 1_234_567,
    fingerprint: 'a'.repeat(64),
    duration: 3600.5,
    video: { codec: 'h264', width: 1920, height: 1080, frameRate: [30, 1], variableFrameRate: false, colorSpace: null },
    audio: { codec: 'aac', sampleRate: 48000, channels: 2 },
  },
  transcript: {
    language: 'sr',
    model: 'large-v3-turbo-q5_0',
    createdAt: '2026-10-29T12:00:00.000Z',
    startShift: DTW_START_SHIFT,
    segments: [{ start: 0.2, end: 1.4, words: [{ text: 'Dobro', start: 0.2, end: 0.6, p: 0.98 }, { text: 'veče.', start: 0.62, end: 1.4, p: 0.91 }] }],
  },
  clips: [],
  // As every project from before format 21 comes out.
  speech: 'asSpoken',
};
// Off, as every clip from before format 13 comes out: the upgrades below compare with it.
sample.clips.push({ ...clipFromWords(sample.transcript!.segments[0]!.words, sample.source!, '0b6f2a52-9d0c-4f39-8f39-7f0e2c9b1a11'), evenLoudness: false });

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ProjectFormatError ? e.code : String(e);
  }
  return 'no error';
};

describe('project files', () => {
  it('round-trips', () => {
    expect(parseProject(serializeProject(sample))).toEqual(sample);
  });

  it('starts empty', () => {
    const p = newProject('x');
    expect(p).toMatchObject({ format: PROJECT_FORMAT, name: 'x', source: null, transcript: null, clips: [], speech: 'ekavian' });
    expect(p.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects files that are not projects', () => {
    expect(code(() => parseProject('not json'))).toBe('not-json');
    expect(code(() => parseProject('{"hello": 1}'))).toBe('not-a-project');
    expect(code(() => parseProject('[]'))).toBe('not-a-project');
  });

  it('rejects files from a newer version of the app', () => {
    expect(code(() => parseProject(JSON.stringify({ ...sample, format: PROJECT_FORMAT + 1 })))).toBe('too-new');
  });

  /**
   * The sample as format 2 wrote it: DTW starts 100 ms later, no startShift,
   * and the clip made from those late starts, so it starts 100 ms later too.
   */
  const format2 = () => {
    const { startShift: _, ...transcript } = sample.transcript!;
    const late = <T extends { start: number }>(w: T) => ({ ...w, start: Math.round((w.start - DTW_START_SHIFT) * 1000) / 1000 });
    const segments = transcript.segments.map((s) => ({ ...late(s), words: s.words.map(late) }));
    return { ...sample, format: 2, transcript: { ...transcript, segments }, clips: sample.clips.map(late) };
  };

  it('upgrades a format 1 file, which had no clips', () => {
    const { clips: _, ...old } = format2();
    expect(parseProject(JSON.stringify({ ...old, format: 1 }))).toEqual({ ...sample, clips: [] });
  });

  it('upgrades a format 2 file by moving word starts earlier, and clip starts with them', () => {
    expect(format2().clips[0]!.start).toBeCloseTo(0.2);
    expect(parseProject(JSON.stringify(format2()))).toEqual(sample);
  });

  it('leaves a clip alone when an earlier start would make it too long', () => {
    const old = format2();
    old.clips = [{ ...old.clips[0]!, start: 10, end: 10 + MAX_CLIP_SECONDS }];
    expect(parseProject(JSON.stringify(old)).clips[0]!.start).toBe(10);
  });

  it('upgrades a format 2 file without a transcript', () => {
    expect(parseProject(JSON.stringify({ ...format2(), transcript: null }))).toEqual({ ...sample, transcript: null });
  });

  it('upgrades a format 3 file, which had no captions, as it is', () => {
    const old = { ...sample, format: 3, clips: sample.clips.map((c) => ({ ...c, layers: c.layers.filter((l) => l.kind === 'video') })) };
    expect(parseProject(JSON.stringify(old))).toEqual({ ...old, format: PROJECT_FORMAT });
  });

  it('upgrades a format 4 file, which had no layers over the picture, with no assets', () => {
    const { assets: _, ...old } = sample;
    expect(parseProject(JSON.stringify({ ...old, format: 4 }))).toEqual(sample);
  });

  const asset = {
    id: '5d3c2b1a-0f9e-4d8c-8b7a-6f5e4d3c2b1a',
    kind: 'image' as const,
    name: 'logo.png',
    path: 'D:\\Slike\\logo.png',
    size: 2048,
    fingerprint: 'c'.repeat(64),
    width: 400,
    height: 200,
  };
  const withImage = (assetId = asset.id): Project => {
    const clip = sample.clips[0]!;
    const image = {
      id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      kind: 'image' as const,
      assetId,
      start: 0.3,
      end: 1.2,
      transform: [{ t: 0.3, value: { x: 0.5, y: 0.3, scale: 0.6, rotation: 0, opacity: 1 }, ease: 'cut' as const }],
      motion: DEFAULT_MOTION,
      key: null,
    };
    return { ...sample, assets: [asset], clips: [{ ...clip, layers: [...clip.layers, image] }] };
  };

  const videoAsset = {
    id: '7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918',
    kind: 'video' as const,
    name: 'konfete.webm',
    path: 'D:\\Video\\konfete.webm',
    size: 4096,
    fingerprint: 'd'.repeat(64),
    codec: 'vp9',
    width: 1080,
    height: 1920,
    duration: 3.5,
    frameRate: [30, 1] as [number, number],
    colorSpace: null,
    alpha: true,
    hasAudio: false,
  };
  const withVideo = (assetId = videoAsset.id): Project => {
    const p = withImage();
    const overlay = {
      id: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9',
      kind: 'overlay' as const,
      assetId,
      start: 0.5,
      end: 1.4,
      transform: [{ t: 0.5, value: { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 }, ease: 'cut' as const }],
      motion: DEFAULT_MOTION,
      key: { ...DEFAULT_CHROMA_KEY },
      offset: 1.25,
      volume: 0.8,
      loop: true,
    };
    p.assets.push(videoAsset);
    p.clips[0]!.layers.push(overlay);
    return p;
  };

  it('round-trips image layers and their files', () => {
    expect(parseProject(serializeProject(withImage()))).toEqual(withImage());
  });

  it('upgrades a format 5 file, whose images had no green screen', () => {
    const p = withImage();
    const old = { ...p, format: 5, clips: p.clips.map((c) => ({ ...c, layers: c.layers.map((l) => (l.kind === 'image' ? { ...l, key: undefined } : l)) })) };
    expect(parseProject(JSON.stringify(old))).toEqual(p);
  });

  it('round-trips video layers and their files', () => {
    expect(parseProject(serializeProject(withVideo()))).toEqual(withVideo());
  });

  it('rejects a layer whose file is of the wrong kind', () => {
    expect(code(() => parseProject(JSON.stringify(withVideo(asset.id))))).toBe('invalid');
  });

  const lottieAsset = {
    id: '2c3d4e5f-6071-4829-93a4-b5c6d7e8f901',
    kind: 'lottie' as const,
    name: 'zvezdice.json',
    path: 'D:\\Animacije\\zvezdice.json',
    size: 8192,
    fingerprint: 'e'.repeat(64),
    width: 512,
    height: 512,
    frameRate: 29.97,
    frames: 90,
  };
  const withLottieAndEffect = (): Project => {
    const p = withVideo();
    p.assets.push(lottieAsset);
    p.clips[0]!.layers.push(
      {
        id: '3d4e5f60-7182-4930-a4b5-c6d7e8f90112',
        kind: 'lottie',
        assetId: lottieAsset.id,
        start: 0.4,
        end: 1.3,
        transform: [{ t: 0.4, value: { x: 0.5, y: 0.5, scale: 0.4, rotation: 0, opacity: 1 }, ease: 'cut' }],
        motion: DEFAULT_MOTION,
        speed: 1.5,
        loop: true,
      },
      {
        id: '4e5f6071-8293-4a41-b5c6-d7e8f9011223',
        kind: 'effect',
        effect: 'zoomPunch',
        start: 0.3,
        end: 1.1,
        intensity: [{ t: 0.3, value: 1, ease: 'cut' }, { t: 0.9, value: 0.5, ease: 'smooth' }],
        params: defaultParams('zoomPunch'),
      },
    );
    return p;
  };

  it('round-trips Lottie layers, their files and effects', () => {
    expect(parseProject(serializeProject(withLottieAndEffect()))).toEqual(withLottieAndEffect());
  });

  it('upgrades a format 6 file, which had no animations or effects, as it is', () => {
    expect(parseProject(JSON.stringify({ ...withVideo(), format: 6 }))).toEqual(withVideo());
  });

  it('upgrades a format 7 file, which had no speaker setting, to finding it out', () => {
    const { voices: _, ...old } = withLottieAndEffect();
    expect(parseProject(JSON.stringify({ ...old, format: 7 }))).toEqual(withLottieAndEffect());
  });

  it('keeps the number of people talking, within reason', () => {
    const two = { ...withVideo(), voices: { count: 2 as const, edits: [], picks: [] } };
    expect(parseProject(serializeProject(two))).toEqual(two);
    expect(code(() => parseProject(JSON.stringify({ ...two, voices: { ...two.voices, count: 0 } })))).toBe('invalid');
    expect(code(() => parseProject(JSON.stringify({ ...two, voices: { ...two.voices, count: 2.5 } })))).toBe('invalid');
  });

  it('upgrades a format 8 file, which had no corrections to the voices, keeping its count', () => {
    const old = { ...withVideo(), format: 8, voices: { count: 3 } };
    expect(parseProject(JSON.stringify(old)).voices).toEqual({ count: 3, edits: [], picks: [] });
  });

  it('upgrades a format 9 file, whose clips left nothing out', () => {
    const { skips: _, ...plain } = sample.clips[0]!;
    const old = { ...sample, format: 9, clips: [plain] };
    expect(parseProject(JSON.stringify(old)).clips[0]!.skips).toEqual([]);
  });

  describe('format 10 captions', () => {
    const key = (value: number, t = 0) => ({ t, value, ease: 'cut' as const });
    /** A format 10 file whose captions have these keyframes, and no track of their own for Split. */
    const upgraded = (y: ReturnType<typeof key>[]) => {
      const { splitY: _, ...old } = { ...newCaptionLayer(0, DEFAULT_CAPTION_STYLE), y };
      const clip = { ...sample.clips[0]!, layers: [...sample.clips[0]!.layers.filter((l) => l.kind !== 'caption'), old] };
      const layer = parseProject(JSON.stringify({ ...sample, format: 10, clips: [clip] })).clips[0]!.layers.find((l) => l.kind === 'caption');
      return layer as { y: unknown; splitY: unknown };
    };

    it('takes captions at the old default off the lower face in Split', () => {
      expect(upgraded([key(0.7, 3)])).toMatchObject({ y: [key(0.7, 3)], splitY: [key(0.5, 3)] });
    });

    it('keeps captions someone moved in that place in Split too', () => {
      expect(upgraded([key(0.3)]).splitY).toEqual([key(0.3)]);
    });

    it('keeps keyframed captions as they were in Split too', () => {
      const keys = [key(0.7), key(0.7, 1)];
      expect(upgraded(keys).splitY).toEqual(keys);
    });
  });

  it('keeps skips, and rejects them out of order or overlapping', () => {
    const withSkips = (skips: { start: number; end: number }[]) => JSON.stringify({ ...sample, clips: [{ ...sample.clips[0]!, skips }] });
    expect(parseProject(withSkips([{ start: 1, end: 2 }])).clips[0]!.skips).toEqual([{ start: 1, end: 2 }]);
    expect(code(() => parseProject(withSkips([{ start: 3, end: 4 }, { start: 1, end: 2 }])))).toBe('invalid');
    expect(code(() => parseProject(withSkips([{ start: 1, end: 3 }, { start: 2, end: 4 }])))).toBe('invalid');
    expect(code(() => parseProject(withSkips([{ start: 2, end: 2 }])))).toBe('invalid');
  });

  it('keeps corrections to the voices and picks, and rejects a pick outside the picture', () => {
    const edits = [
      { kind: 'name' as const, at: 3, name: 'Ana' },
      { kind: 'merge' as const, at: 3, into: 9 },
      { kind: 'turn' as const, start: 1, end: 2, as: 'new' as const },
      { kind: 'turn' as const, start: 4, end: 5, as: null },
      { kind: 'split' as const, at: 7 },
    ];
    const corrected = { ...withVideo(), voices: { count: 'auto' as const, edits, picks: [{ t: 4, x: 0.25, y: 0.4, size: 0.05 }] } };
    expect(parseProject(serializeProject(corrected))).toEqual(corrected);
    expect(code(() => parseProject(JSON.stringify({ ...corrected, voices: { ...corrected.voices, picks: [{ t: 4, x: 1.5, y: 0, size: 0.05 }] } })))).toBe('invalid');
  });

  it('rejects an effect setting out of its range, or one the effect does not have', () => {
    const tooMuch = withLottieAndEffect();
    const effect = tooMuch.clips[0]!.layers.at(-1)!;
    if (effect.kind === 'effect') effect.params['zoom'] = 5;
    expect(code(() => parseProject(JSON.stringify(tooMuch)))).toBe('invalid');
    const unknown = withLottieAndEffect();
    const other = unknown.clips[0]!.layers.at(-1)!;
    if (other.kind === 'effect') other.params['wobble'] = 1;
    expect(code(() => parseProject(JSON.stringify(unknown)))).toBe('invalid');
  });

  it('rejects an effect it does not know', () => {
    const p = withLottieAndEffect();
    const text = JSON.stringify(p).replace('"zoomPunch"', '"wobble"');
    expect(code(() => parseProject(text))).toBe('invalid');
  });

  it('rejects a video layer that is too loud', () => {
    const p = withVideo();
    const overlay = p.clips[0]!.layers.at(-1)!;
    if (overlay.kind === 'overlay') overlay.volume = 1.5;
    expect(code(() => parseProject(JSON.stringify(p)))).toBe('invalid');
  });

  describe('sound layers', () => {
    const music = { id: '3e0b8c1a-55f2-4b7e-8a51-0c6b1f7d2e44', kind: 'audio' as const, path: 'D:/Muzika/tema.mp3', name: 'tema.mp3', size: 4_000_000, fingerprint: 'c'.repeat(64), codec: 'mp3', duration: 95.2 };
    const sound = (source: { library: 'whoosh' } | { assetId: string }) => ({
      id: crypto.randomUUID(), kind: 'sound' as const, sound: source, start: 0.5, end: 1.2, offset: 0, volume: 0.8, fadeIn: 0.2, fadeOut: 1, loop: false, evenLoudness: false, follows: null, duck: { on: false, db: 12 },
    });
    const withSounds = (...layers: ReturnType<typeof sound>[]): Project => ({
      ...sample,
      assets: [music],
      clips: [{ ...sample.clips[0]!, layers: [...sample.clips[0]!.layers, ...layers] }],
    });

    it('keeps a sound from the library and one from a file', () => {
      const p = withSounds(sound({ library: 'whoosh' }), sound({ assetId: music.id }));
      expect(parseProject(serializeProject(p))).toEqual(p);
    });

    it('rejects a sound whose file is not a sound file of the project', () => {
      expect(code(() => parseProject(JSON.stringify(withSounds(sound({ assetId: crypto.randomUUID() })))))).toBe('invalid');
      const p = withSounds(sound({ assetId: music.id }));
      expect(code(() => parseProject(JSON.stringify({ ...p, assets: [{ ...music, kind: 'image', width: 10, height: 10 }] })))).toBe('invalid');
    });

    it('rejects a sound the library does not have, or one too loud', () => {
      expect(code(() => parseProject(JSON.stringify(withSounds(sound({ library: 'whoosh' }))).replace('"whoosh"', '"airhorn"')))).toBe('invalid');
      const loud = withSounds({ ...sound({ library: 'whoosh' }), volume: 1.2 });
      expect(code(() => parseProject(JSON.stringify(loud)))).toBe('invalid');
    });

    it('upgrades a format 11 file, which had no sounds, as it is', () => {
      expect(parseProject(JSON.stringify({ ...sample, format: 11 }))).toEqual(sample);
    });

    it('upgrades a format 12 file with evening out off, so its clips and sounds sound as they did', () => {
      const p = withSounds(sound({ library: 'whoosh' }), sound({ assetId: music.id }));
      const old = JSON.parse(JSON.stringify({ ...p, format: 12 }), (k, v: unknown) => (k === 'evenLoudness' ? undefined : v)) as object;
      expect(JSON.stringify(old)).not.toContain('evenLoudness');
      expect(parseProject(JSON.stringify(old))).toEqual(p);
    });

    it('upgrades a format 13 file with its sounds standing on their own', () => {
      const p = withSounds(sound({ library: 'whoosh' }), sound({ assetId: music.id }));
      const old = JSON.parse(JSON.stringify({ ...p, format: 13 }), (k, v: unknown) => (k === 'follows' ? undefined : v)) as object;
      expect(JSON.stringify(old)).not.toContain('follows');
      expect(parseProject(JSON.stringify(old))).toEqual(p);
    });

    it('upgrades a format 14 file with no sound turned down while someone talks', () => {
      const p = withSounds(sound({ library: 'whoosh' }), sound({ assetId: music.id }));
      const old = JSON.parse(JSON.stringify({ ...p, format: 14 }), (k, v: unknown) => (k === 'duck' ? undefined : v)) as object;
      expect(JSON.stringify(old)).not.toContain('duck');
      expect(parseProject(JSON.stringify(old))).toEqual(p);
    });

    it('keeps a sound turned down while someone talks, and rejects turning it down too little or too far', () => {
      const p = withSounds({ ...sound({ assetId: music.id }), duck: { on: true, db: 18 } });
      expect(parseProject(serializeProject(p))).toEqual(p);
      for (const db of [3, 30]) expect(code(() => parseProject(JSON.stringify(withSounds({ ...sound({ assetId: music.id }), duck: { on: true, db } }))))).toBe('invalid');
    });

    describe('a sound that goes with a layer', () => {
      const image = withImage();
      const imageId = image.clips[0]!.layers.at(-1)!.id;
      const following = (part: 'in' | 'out', layerId = imageId) => ({ ...sound({ library: 'whoosh' }), follows: { layerId, part, shift: 0.1 } });
      const withFollowing = (...layers: ReturnType<typeof following>[]): Project => ({
        ...image,
        clips: [{ ...image.clips[0]!, layers: [...image.clips[0]!.layers, ...layers] }],
      });

      it('keeps one for the entrance and one for the exit', () => {
        const p = withFollowing(following('in'), following('out'));
        expect(parseProject(serializeProject(p))).toEqual(p);
      });

      it('rejects one whose layer is not in the clip, or is not over the picture', () => {
        expect(code(() => parseProject(JSON.stringify(withFollowing(following('in', crypto.randomUUID())))))).toBe('invalid');
        const video = image.clips[0]!.layers[0]!.id;
        expect(code(() => parseProject(JSON.stringify(withFollowing(following('in', video)))))).toBe('invalid');
      });

      it('rejects two for the same part, or one moved too far', () => {
        expect(code(() => parseProject(JSON.stringify(withFollowing(following('in'), following('in')))))).toBe('invalid');
        const far = following('out');
        far.follows.shift = 0.8;
        expect(code(() => parseProject(JSON.stringify(withFollowing(far))))).toBe('invalid');
      });

      it('keeps one that goes with a text layer', () => {
        const textId = crypto.randomUUID();
        const p = withFollowing(following('in', textId));
        const layers = p.clips[0]!.layers;
        layers.splice(1, 0, {
          id: textId, kind: 'text', text: 'Šta se *desilo*?', style: DEFAULT_TEXT_STYLE, start: 1, end: 3,
          transform: [{ t: 1, value: { x: 0.5, y: 0.2, scale: 1, rotation: 0, opacity: 1 }, ease: 'cut' }], motion: DEFAULT_MOTION,
        });
        expect(parseProject(serializeProject(p))).toEqual(p);
      });
    });

    it('keeps whether a clip and a sound file are evened out', () => {
      const p = withSounds({ ...sound({ assetId: music.id }), evenLoudness: true });
      p.clips[0]!.evenLoudness = true;
      expect(parseProject(serializeProject(p))).toEqual(p);
    });
  });

  describe('text layers', () => {
    const text = (words: string) => ({
      id: crypto.randomUUID(), kind: 'text' as const, text: words, style: DEFAULT_TEXT_STYLE, start: 1, end: 3,
      transform: [{ t: 1, value: { x: 0.5, y: 0.2, scale: 1.4, rotation: 0, opacity: 1 }, ease: 'cut' as const }], motion: DEFAULT_MOTION,
    });
    const withText = (layer: ReturnType<typeof text>): Project => ({ ...sample, clips: [{ ...sample.clips[0]!, layers: [...sample.clips[0]!.layers, layer] }] });

    it('round-trips one, with no file of its own', () => {
      const p = withText(text('Šta se *desilo*\nposle utakmice?'));
      expect(parseProject(serializeProject(p))).toEqual(p);
      expect(p.assets).toEqual([]);
    });

    it('rejects text too long, or a style out of range', () => {
      expect(code(() => parseProject(JSON.stringify(withText(text('a'.repeat(MAX_TEXT_CHARS + 1))))))).toBe('invalid');
      const big = { ...text('a'), style: { ...DEFAULT_TEXT_STYLE, size: 1000 } };
      expect(code(() => parseProject(JSON.stringify(withText(big))))).toBe('invalid');
    });

    it('upgrades a format 15 file, which had no text layers, as it is', () => {
      expect(parseProject(JSON.stringify({ ...sample, format: 15 }))).toEqual(sample);
    });
  });

  describe('covers', () => {
    const title = () => ({
      id: crypto.randomUUID(), kind: 'text' as const, text: 'Šta se *desilo*?', style: DEFAULT_TEXT_STYLE, start: 0, end: 2,
      transform: [{ t: 0.5, value: { x: 0.5, y: 0.4, scale: 1.2, rotation: 0, opacity: 1 }, ease: 'cut' as const }], motion: DEFAULT_MOTION,
    });
    const withCover = (cover: NonNullable<Project['clips'][number]['cover']>, assets = sample.assets): Project => ({
      ...sample,
      assets,
      clips: [{ ...sample.clips[0]!, cover }],
    });

    it('round-trips one, with its own layers and framing', () => {
      const p = withCover({ time: 0.5, video: { ...defaultVideoLayer(0.5), id: crypto.randomUUID() }, layers: [title()], inVideo: true });
      expect(parseProject(serializeProject(p))).toEqual(p);
    });

    it('keeps the file an image on the cover shows, and wants it in the project', () => {
      const p = withImage();
      const image = p.clips[0]!.layers.at(-1)!;
      p.clips[0]!.layers.pop();
      p.clips[0]!.cover = { time: 0.5, video: null, layers: [image as Extract<typeof image, { kind: 'image' }>], inVideo: false };
      expect(parseProject(serializeProject(p))).toEqual(p);
      expect(code(() => parseProject(JSON.stringify({ ...p, assets: [] })))).toBe('invalid');
    });

    it('rejects a cover layer that is animated, or that has the id of a layer on the clip', () => {
      const moving = title();
      moving.transform.push({ t: 1, value: moving.transform[0]!.value, ease: 'cut' });
      expect(code(() => parseProject(JSON.stringify(withCover({ time: 0.5, video: null, layers: [moving], inVideo: false }))))).toBe('invalid');
      const twin = { ...title(), id: sample.clips[0]!.layers[0]!.id };
      expect(code(() => parseProject(JSON.stringify(withCover({ time: 0.5, video: null, layers: [twin], inVideo: false }))))).toBe('invalid');
    });

    it('upgrades a format 16 file, which had no covers, as it is', () => {
      expect(parseProject(JSON.stringify({ ...sample, format: 16 }))).toEqual(sample);
    });

    it('upgrades a format 17 file with its covers kept out of the video', () => {
      const p = withCover({ time: 0.5, video: null, layers: [title()], inVideo: false });
      const { inVideo: _, ...old } = p.clips[0]!.cover!;
      expect(parseProject(JSON.stringify({ ...p, format: 17, clips: [{ ...p.clips[0]!, cover: old }, ...sample.clips.slice(1)] }))).toEqual(p);
    });

    const cutout = () => ({ id: crypto.randomUUID(), kind: 'cutout' as const, start: 0, end: 2, style: DEFAULT_CUTOUT_STYLE });

    it('round-trips a cutout on a cover, and rejects one on the clip or with an outline too wide', () => {
      const p = withCover({ time: 0.5, video: null, layers: [title(), cutout()], inVideo: false });
      expect(parseProject(serializeProject(p))).toEqual(p);
      const onClip = { ...sample, clips: [{ ...sample.clips[0]!, layers: [...sample.clips[0]!.layers, cutout()] }] };
      expect(code(() => parseProject(JSON.stringify(onClip)))).toBe('invalid');
      const wide = { ...cutout(), style: { ...DEFAULT_CUTOUT_STYLE, outline: { color: '#ffffff', width: MAX_CUTOUT_OUTLINE + 1 } } };
      expect(code(() => parseProject(JSON.stringify(withCover({ time: 0.5, video: null, layers: [wide], inVideo: false }))))).toBe('invalid');
    });

    it('upgrades a format 18 file, which had no cutouts, as it is', () => {
      const p = withCover({ time: 0.5, video: null, layers: [title()], inVideo: true });
      expect(parseProject(JSON.stringify({ ...p, format: 18 }))).toEqual(p);
    });

    const effect = (name: EffectName) => {
      const color = defaultColor(name);
      return {
        id: crypto.randomUUID(), kind: 'effect' as const, effect: name, start: 0, end: 2,
        intensity: [{ t: 0.5, value: 0.7, ease: 'cut' as const }], params: defaultParams(name), ...(color ? { color } : {}),
      };
    };
    const coverWith = (...layers: object[]) => JSON.stringify(withCover({ time: 0.5, video: null, layers: layers as never, inVideo: false }));

    it('round-trips effects on a cover, a gradient with its colour among them', () => {
      const p = withCover({ time: 0.5, video: null, layers: [effect('blur'), { ...effect('gradient'), color: '#102030' }, cutout(), title()], inVideo: false });
      expect(parseProject(serializeProject(p))).toEqual(p);
    });

    it('rejects an effect on a cover that moves, plays out over time, or has a key too many', () => {
      expect(code(() => parseProject(coverWith(effect('zoomPunch'))))).toBe('invalid');
      expect(code(() => parseProject(coverWith(effect('fadeIn'))))).toBe('invalid');
      const keyed = effect('blur');
      keyed.intensity.push({ t: 1, value: 0, ease: 'cut' });
      expect(code(() => parseProject(coverWith(keyed)))).toBe('invalid');
      expect(code(() => parseProject(coverWith({ ...effect('blur'), params: { amount: 2 } })))).toBe('invalid');
    });

    it('wants a colour on a gradient and none on other effects, on a cover or a clip', () => {
      const { color: _, ...plain } = effect('gradient');
      expect(code(() => parseProject(coverWith(plain)))).toBe('invalid');
      expect(code(() => parseProject(coverWith({ ...effect('blur'), color: '#ffffff' })))).toBe('invalid');
      const onClip = { ...sample, clips: [{ ...sample.clips[0]!, layers: [...sample.clips[0]!.layers, plain] }] };
      expect(code(() => parseProject(JSON.stringify(onClip)))).toBe('invalid');
      const fine = { ...sample, clips: [{ ...sample.clips[0]!, layers: [...sample.clips[0]!.layers, effect('gradient')] }] };
      expect(parseProject(JSON.stringify(fine))).toEqual(fine);
    });

    it('upgrades a format 19 file, which had no effects on covers, as it is', () => {
      const p = withCover({ time: 0.5, video: null, layers: [cutout(), title()], inVideo: true });
      expect(parseProject(JSON.stringify({ ...p, format: 19 }))).toEqual(p);
    });
  });

  it('upgrades a format 20 file with its transcript left as Whisper wrote it', () => {
    const { speech: _, suggestions: __, ...old } = sample;
    expect(parseProject(JSON.stringify({ ...old, format: 20 }))).toEqual(sample);
  });

  it('upgrades a format 21 file with no suggestions dismissed', () => {
    const { suggestions: _, ...old } = sample;
    expect(parseProject(JSON.stringify({ ...old, format: 21 }))).toEqual(sample);
  });

  it('keeps the dismissed suggestions', () => {
    const p = { ...sample, suggestions: { dismissed: [{ start: 12.5, end: 60 }] } };
    expect(parseProject(serializeProject(p))).toEqual(p);
  });

  it('keeps how Whisper wrote a word that was turned ekavian', () => {
    const p = structuredClone(sample);
    p.speech = 'ekavian';
    p.transcript!.segments[0]!.words[0] = { text: 'Gde', spoken: 'Gdje', start: 0.2, end: 0.6, p: 0.98 };
    expect(parseProject(serializeProject(p))).toEqual(p);
  });

  it('rejects a layer whose file is not in the project', () => {
    expect(code(() => parseProject(JSON.stringify(withImage(crypto.randomUUID()))))).toBe('invalid');
  });

  it('rejects a clip whose source video is not the bottom layer', () => {
    const p = withImage();
    p.clips[0]!.layers.reverse();
    expect(code(() => parseProject(JSON.stringify(p)))).toBe('invalid');
  });

  it('rejects a layer that ends before it starts', () => {
    const p = withImage();
    const image = p.clips[0]!.layers.at(-1)!;
    if (image.kind === 'image') image.end = image.start;
    expect(code(() => parseProject(JSON.stringify(p)))).toBe('invalid');
  });

  it('gives a new clip captions, and its sound evened out', () => {
    expect(sample.clips[0]!.layers.map((l) => l.kind)).toEqual(['video', 'caption']);
    expect(clipFromWords(sample.transcript!.segments[0]!.words, sample.source!).evenLoudness).toBe(true);
  });

  it('rejects a caption style it does not know', () => {
    const clip = sample.clips[0]!;
    const layers = clip.layers.map((l) => (l.kind === 'caption' ? { ...l, style: { ...l.style, mode: 'karaoke' } } : l));
    expect(code(() => parseProject(JSON.stringify({ ...sample, clips: [{ ...clip, layers }] })))).toBe('invalid');
  });

  it('rejects keyframes out of order', () => {
    const clip = sample.clips[0]!;
    const layer = clip.layers[0]!;
    const layout = [{ t: 2, value: 'follow', ease: 'cut' }, { t: 1, value: 'split', ease: 'cut' }];
    const bad = { ...sample, clips: [{ ...clip, layers: [{ ...layer, layout }] }] };
    expect(code(() => parseProject(JSON.stringify(bad)))).toBe('invalid');
  });

  it('rejects damaged projects', () => {
    const bad = { ...sample, transcript: { ...sample.transcript!, language: 'de' } };
    expect(code(() => parseProject(JSON.stringify(bad)))).toBe('invalid');
  });

  it('calls a damaged older project damaged, rather than failing on it or mending it', () => {
    type Word = { start?: unknown; end?: unknown };
    type Old = { transcript: { startShift?: number; segments: ({ words?: Word[] } | null)[] }; clips: unknown; source: { video: unknown } };
    const damaged = (damage: (old: Old) => void) => {
      const old = JSON.parse(JSON.stringify({ ...sample, format: 2 })) as Old;
      delete old.transcript.startShift;
      damage(old);
      return code(() => parseProject(JSON.stringify(old)));
    };
    expect(damaged(() => undefined)).toBe('no error');
    expect(damaged((old) => delete old.transcript.segments[0]!.words)).toBe('invalid');
    expect(damaged((old) => (old.transcript.segments[0] = null))).toBe('invalid');
    // Counted as a 0, a time that isn't there would pass for the start of the video.
    expect(damaged((old) => (old.transcript.segments[0]!.words![0]!.start = null))).toBe('invalid');
    expect(damaged((old) => (old.transcript.segments[0]!.words![0]!.end = null))).toBe('invalid');
    expect(damaged((old) => (old.clips = [null]))).toBe('invalid');
    expect(damaged((old) => (old.clips = [{ ...sample.clips[0], start: null }]))).toBe('invalid');
    expect(damaged((old) => (old.source.video = {}))).toBe('invalid');
  });

  it('opens a project of any older format or calls it damaged, whatever is wrong in it', () => {
    /** Every place in `value`, as the keys that lead to it. */
    const places = (value: unknown): string[][] =>
      typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([k, v]) => [[k], ...places(v).map((p) => [k, ...p])]) : [];
    // From 2: the first step puts its own clips in, and the second already goes through all the others. Images came with 5.
    for (const format of [2, 5, 8, 9, 10, 12, 13, 14, 17]) {
      const old = JSON.parse(JSON.stringify({ ...(format < 5 ? sample : withImage()), format })) as Record<string, unknown> & { transcript: { startShift?: number } };
      if (format === 2) delete old.transcript.startShift;
      expect(code(() => parseProject(JSON.stringify(old))), `format ${format}`).toBe('no error');
      for (const place of places(old).filter((p) => p[0] !== 'format')) {
        for (const wrong of [undefined, null, 'x', [null], {}]) {
          const copy = structuredClone(old);
          const parent = place.slice(0, -1).reduce<Record<string, unknown>>((v, k) => v[k] as Record<string, unknown>, copy);
          parent[place.at(-1)!] = wrong;
          expect(['invalid', 'no error'], `format ${format}, ${place.join('.')}: ${JSON.stringify(wrong)}`).toContain(code(() => parseProject(JSON.stringify(copy))));
        }
      }
    }
  });

  it('refuses to write an invalid project', () => {
    expect(() => serializeProject({ ...sample, name: 3 } as unknown as Project)).toThrow();
  });
});
