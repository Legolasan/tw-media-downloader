const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { app, extractMedia } = require('./server');

test('a job uses one allowlisted host for profile and timeline', async t => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const calls = [];
  const original = https.get;
  t.after(() => { https.get = original; });
  https.get = (url, options, callback) => {
    calls.push([url.host, url.pathname, options.headers['X-API-Key']]);
    const retired = url.host === 'api.twitterapi.io';
    const body = url.pathname.endsWith('/info') ? { data: { id: '123' } }
      : { status: 'success', data: { tweets: [] }, has_next_page: false };
    const res = Readable.from([retired ? 'Gone' : JSON.stringify(body)]);
    res.statusCode = retired ? 410 : 200;
    callback(res);
    return res;
  };

  const start = provider => fetch(`http://127.0.0.1:${server.address().port}/api/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'alice', limit: 3, provider, apiKey: 'test-key' })
  });
  assert.equal((await start('https://untrusted.example')).status, 400);
  assert.equal(calls.length, 0);
  const legacy = await start();
  assert.equal(legacy.status, 400);
  assert.match((await legacy.json()).error, /410/);
  const result = await start('blipbird');
  assert.equal(result.status, 200);
  const { jobId } = await result.json();
  assert.match(jobId, /^[a-f0-9]{16}$/);
  t.after(() => fs.rmdirSync(path.join(os.tmpdir(), 'tw-job-' + jobId)));
  assert.deepEqual(calls, [
    ['api.twitterapi.io', '/twitter/user/info', 'test-key'],
    ['api.blipbird.com', '/twitter/user/info', 'test-key'],
    ['api.blipbird.com', '/twitter/user/last_tweets', 'test-key']
  ]);
});

test('distinct photos without id_str survive, duplicate entity copies do not', () => {
  const photos = ['a', 'b'].map(id => ({ type: 'photo', media_url_https: `https://img.example/${id}.jpg` }));
  const items = extractMedia({ id: '7', extendedEntities: { media: photos }, entities: { media: photos } });
  assert.equal(items.length, 2);
  assert.notEqual(items[0].name, items[1].name);
  assert.match(items[0].name, /^7_\d+\.jpg$/);
});

test('accepts an MP4 without bitrate but prefers the highest rated one', () => {
  const video = { type: 'video', id_str: '12', video_info: { variants: [
    { content_type: 'video/mp4', url: 'https://img.example/a.mp4' }
  ] } };
  const tweet = { id: '7', entities: { media: [video] } };
  assert.equal(extractMedia(tweet)[0].url, 'https://img.example/a.mp4');
  video.video_info.variants.push({ content_type: 'video/mp4', bitrate: 500, url: 'https://img.example/b.mp4' });
  const [item] = extractMedia(tweet);
  assert.equal(item.url, 'https://img.example/b.mp4');
  assert.equal(item.name, '7_12.mp4');
});
