import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const dataModule = (value) => `data:text/javascript;base64,${Buffer.from(value).toString("base64")}`;
const configUrl = dataModule(`export const APP_CONFIG = {
  graph: { childrenEndpoint: "https://graph.microsoft.com/v1.0/drives/test/items/root/children", acceptedExt: [".mp4"] },
};`);

async function sourceUrl(name, imports = {}) {
  const source = await readFile(new URL(`../src/${name}.ts`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return dataModule(Object.entries(imports).reduce(
    (code, [path, url]) => code.replaceAll(JSON.stringify(path), JSON.stringify(url)), compiled));
}

const thumbnailUrl = await sourceUrl("cloud-thumbnail");
const imports = { "./config.js": configUrl, "./cloud-thumbnail.js": thumbnailUrl };
const thumbs = await import(thumbnailUrl);
const graph = await import(await sourceUrl("graph", imports));
const storage = await import(await sourceUrl("storage", imports));

const thumbnailFailure = () => Response.json({
  status: 406,
  title: "NotAcceptable",
  detail: "Substitution Stream for VideoThumbnailProcessingFailure found in slot",
  error: { code: "generalException", innererror: { code: "SubStreamCached_VideoThumbnailProcessingFailure" } },
}, { status: 406 });

function mockFetch(t, impl) {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = impl;
}

test("thumbnail 406 is handled both at Graph metadata and at the image host", async (t) => {
  const requests = [];
  mockFetch(t, async (url, options) => {
    requests.push({ url: new URL(url), options });
    return thumbnailFailure();
  });
  await assert.rejects(graph.fetchLatestThumbnailUrl("token", { id: "movie" }), thumbs.CloudThumbnailUnavailableError);
  assert.equal(requests[0].url.searchParams.get("$expand"), "thumbnails");
  await assert.rejects(thumbs.downloadCloudThumbnail("https://images.example/movie"), thumbs.CloudThumbnailUnavailableError);
  assert.equal(requests[1].options, undefined);
});

test("normal images still load and unrelated 406 is not silently hidden", async (t) => {
  mockFetch(t, async () => new Response("image bytes", { headers: { "Content-Type": "image/jpeg" } }));
  assert.equal((await thumbs.downloadCloudThumbnail("https://images.example/ok")).type, "image/jpeg");
  globalThis.fetch = async () => Response.json({ error: { code: "other" } }, { status: 406 });
  await assert.rejects(thumbs.downloadCloudThumbnail("https://images.example/bad"), /下載縮圖失敗：406/);
});

test("children sync drops only the thumbnail expansion and preserves pagination", async (t) => {
  const calls = [];
  mockFetch(t, async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer token");
    const parsed = new URL(url);
    calls.push(parsed);
    if (parsed.searchParams.has("$expand")) return thumbnailFailure();
    if (parsed.searchParams.has("$skiptoken")) return Response.json({ value: [{ id: "2", name: "2.mp4", file: {} }] });
    return Response.json({
      value: [{ id: "1", name: "1.mp4", file: {} }],
      "@odata.nextLink": "https://graph.microsoft.com/v1.0/drives/test/items/root/children?$skiptoken=opaque",
    });
  });
  const result = await graph.fetchAllVideosViaChildren("token");
  assert.deepEqual(result.map((track) => track.id), ["1", "2"]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].searchParams.get("$select"), calls[1].searchParams.get("$select"));
  assert.equal(calls[2].searchParams.get("$skiptoken"), "opaque");
});

test("an unrelated children error is still reported without any retry", async (t) => {
  let calls = 0;
  mockFetch(t, async () => {
    calls++;
    return Response.json({ error: { code: "other" } }, { status: 406 });
  });
  await assert.rejects(graph.fetchAllVideosViaChildren("token"), /Graph 讀取失敗: 406/);
  assert.equal(calls, 1);
});

test("actual playback URL retrieval does not request thumbnails", async (t) => {
  mockFetch(t, async (url) => {
    assert.equal(new URL(url).searchParams.has("$expand"), false);
    return Response.json({ "@microsoft.graph.downloadUrl": "https://media.example/original.mp4" });
  });
  const track = await graph.hydrateTrackStreamUrl("token", { id: "movie", thumbnailUrl: "https://images.example/fails" });
  assert.equal(track.streamUrl, "https://media.example/original.mp4");
});

test("stored unavailable results are not automatically retried until a new file revision", (t) => {
  const job = { id: "cloud:source:movie", sourceId: "source", trackId: "movie", type: "cloudThumbnailDownload" };
  let value = JSON.stringify({ background: { jobs: [
    { ...job, status: "failed", error: "取得最新縮圖失敗: 406 | VideoThumbnailProcessingFailure" },
    { ...job, id: "different", status: "failed", error: "下載縮圖失敗：503" },
  ] } });
  const previous = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = previous; });
  globalThis.localStorage = { getItem: () => value, setItem: (_key, data) => { value = data; } };
  const state = storage.loadState();
  const [legacy, temporary] = state.background.jobs;
  assert.equal(legacy.status, "unavailable");
  assert.equal(thumbs.cloudThumbnailAutoRetry(legacy, "old"), "bind-revision");
  legacy.thumbnailRevision = "old";
  storage.saveState(state);
  const [same] = storage.loadState().background.jobs;
  assert.equal(thumbs.cloudThumbnailAutoRetry(same, "old"), "keep");
  assert.equal(thumbs.cloudThumbnailAutoRetry(same, "new"), "retry");
  assert.equal(thumbs.cloudThumbnailAutoRetry(temporary, "old"), "retry");
});
