import { describe, expect, test } from "bun:test";
import { extOf, mediaKind, mimeOfPath, prepareInput, VIDEO_QUESTION, type Media, type PrepareDeps } from "../src";

const photo: Media = { kind: "image", path: "/m/a.jpg", mime: "image/jpeg" };
const heic: Media = { kind: "image", path: "/m/b.heic", mime: "image/heic" };
const clip: Media = { kind: "video", path: "/m/c.mp4", mime: "video/mp4", name: "clip.mp4" };
const frame = (i: number): Media => ({ kind: "image", path: `/m/c-frame${i}.jpg`, mime: "image/jpeg" });

function deps(answer: boolean | Error, frames?: Error) {
  const asked: string[] = [];
  const extracted: Media[] = [];
  const d: PrepareDeps = {
    ask: async (q) => {
      asked.push(q);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    frames: async (v) => {
      extracted.push(v);
      if (frames) throw frames;
      return [
        { media: frame(1), at: 0.5 },
        { media: frame(2), at: 1.5 },
      ];
    },
  };
  return { d, asked, extracted };
}

const IMAGES = { image: true, video: false };

describe("prepareInput", () => {
  test("text only: no question, no change", async () => {
    const { d, asked } = deps(true);
    expect(await prepareInput({ text: "hi" }, IMAGES, d)).toEqual({ input: { text: "hi" }, notes: [] });
    expect(asked).toEqual([]);
  });

  test("an image the model reads stays; no question for images", async () => {
    const { d, asked } = deps(true);
    expect((await prepareInput({ text: "look", media: [photo] }, IMAGES, d)).input).toEqual({ text: "look", media: [photo] });
    expect(asked).toEqual([]);
  });

  test("an image format the model does not read, or a model with no images: a note", async () => {
    const { d } = deps(true);
    const r = await prepareInput({ text: "", media: [heic] }, IMAGES, d);
    expect(r.input).toEqual({ text: "[image b.heic was not read: the format image/heic is not supported]" });
    const none = await prepareInput({ text: "x", media: [photo] }, { image: false, video: false }, d);
    expect(none.input).toEqual({ text: "x\n\n[image a.jpg was not read: this model cannot read images]" });
  });

  test("a model that reads video gets the video, with no question", async () => {
    const { d, asked } = deps(false);
    expect((await prepareInput({ text: "", media: [clip] }, { image: true, video: true }, d)).input.media).toEqual([clip]);
    expect(asked).toEqual([]);
  });

  test("video and yes: frames as images, and a note with the times", async () => {
    const { d, asked, extracted } = deps(true);
    const r = await prepareInput({ text: "what happens?", media: [photo, clip] }, IMAGES, d);
    expect(asked).toEqual([VIDEO_QUESTION]);
    expect(extracted).toEqual([clip]);
    expect(r.input.media).toEqual([photo, frame(1), frame(2)]);
    expect(r.notes).toEqual(["[video clip.mp4: 2 frames at 0.5s, 1.5s; the audio is not read]"]);
    expect(r.input.text).toBe(`what happens?\n\n${r.notes[0]}`);
  });

  test("video and no (or no answer): ffmpeg does not run", async () => {
    for (const answer of [false, new Error("send failed")]) {
      const { d, extracted } = deps(answer);
      const r = await prepareInput({ text: "", media: [clip] }, IMAGES, d);
      expect(extracted).toEqual([]);
      expect(r.input).toEqual({ text: "[video clip.mp4 was not read: the sender did not allow frame extraction]" });
    }
  });

  test("one question for all videos of a message", async () => {
    const { d, asked, extracted } = deps(true);
    await prepareInput({ text: "", media: [clip, { ...clip, name: "b.mp4" }] }, IMAGES, d);
    expect(asked).toHaveLength(1);
    expect(extracted).toHaveLength(2);
  });

  test("ffmpeg fails: a note with the reason", async () => {
    const { d } = deps(true, new Error("ffmpeg is not installed"));
    const r = await prepareInput({ text: "", media: [clip] }, IMAGES, d);
    expect(r.input).toEqual({ text: "[video clip.mp4 was not read: ffmpeg is not installed]" });
  });

  test("a model with no images: no question for video", async () => {
    const { d, asked } = deps(true);
    const r = await prepareInput({ text: "", media: [clip] }, { image: false, video: false }, d);
    expect(asked).toEqual([]);
    expect(r.notes).toEqual(["[video clip.mp4 was not read: this model cannot read video or images]"]);
  });
});

describe("media helpers", () => {
  test("kinds, MIME types by extension, extensions", () => {
    expect(mediaKind("image/png")).toBe("image");
    expect(mediaKind("video/mp4")).toBe("video");
    expect(mediaKind("application/pdf")).toBeUndefined();
    expect(mimeOfPath("C:\\pics\\A.JPG")).toBe("image/jpeg");
    expect(mimeOfPath("/v/clip.mov")).toBe("video/quicktime");
    expect(mimeOfPath("/x/notes.txt")).toBeUndefined();
    expect(extOf("image/jpeg")).toBe("jpg");
    expect(extOf("video/mp4")).toBe("mp4");
    expect(extOf("video/3gpp")).toBe("3gpp");
  });
});
