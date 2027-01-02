const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { Context, HTTP } = require('koishi')
const plugin = require('..')
const { registerShareParser } = require('../lib/share')
const { startAnnouncePolling, scheduleDaily } = require('../lib/schedule')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const session = { token: 'a'.repeat(64), authBind: 'b'.repeat(64) }
const csrf = 'c'.repeat(64)
const reveal = 'POST /api/v1/admin/developer-access/password/revelations'
const refresh = 'GET /api/v1/auth/csrf'
const announcement = { id: 8, title: '<标题>', content: '第一行\n第二行', version: 'v2', created_at: '2026-12-01T18:00:00Z' }
const stats = { total: 90, translated: 45, leaderboard: [{ user_id: 2, username: '甲<乙', count: 7 }] }

// 让 Koishi 自己序列化请求、解析非 2xx 响应；夹具只在回环地址监听。
async function setup(t, routes, overrides = {}, beforeLoad) {
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const key = `${req.method} ${req.url}`
    const request = { key, headers: req.headers, body: raw ? JSON.parse(raw) : null }
    requests.push(request)
    const route = routes[key]
    const reply = typeof route === 'function' ? route(request) : route
    if (reply === null) return res.destroy()
    const [status, body] = reply || [404, { error: { code: 'NOT_FOUND', message: '未找到' } }]
    res.writeHead(status, { 'content-type': Buffer.isBuffer(body) ? 'image/png' : 'application/json' })
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ctx = new Context()
  t.after(async () => {
    await ctx.stop()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  const config = plugin.Config({
    baseUrl: `${origin}/api/v1///`,
    shareRelayUrl: `${origin}/api/relay`,
    shareParseEnabled: false,
    ...overrides,
  })
  ctx.plugin(HTTP)
  beforeLoad?.(ctx)
  ctx.plugin(plugin, config)
  await ctx.start()
  const service = ctx.picpony
  assert.ok(service instanceof plugin.PicponyService)
  const run = (name, authority = 1) => ctx.$commander.get(name).execute({
    session: { user: authority ? { authority } : null, text: key => key },
  })
  return { requests, config, service, run, origin, ctx }
}

function assertAnonymous(requests) {
  for (const { headers } of requests) {
    assert.equal(headers.authorization, undefined)
    assert.equal(headers.cookie, undefined)
    assert.equal(headers['x-csrf-token'], undefined)
  }
}

test('匿名命令处理空公告、日期和榜单，不需要会话或 Puppeteer', async t => {
  const latest = 'GET /api/v1/announcements/latest'
  const routes = {
    [latest]: [200, { announcement: null }],
    'GET /api/v1/dictionary/tags?page=1&limit=1': [200, { stats }],
  }
  const { requests, run } = await setup(t, routes)
  assert.equal(plugin.Config({}).baseUrl, 'https://api.picpony.top/api/v1')
  assert.match(String(await run('ppstatus')), /auth_bind/)
  assert.equal(String(await run('notice')), '暂无公告')
  routes[latest] = [200, { announcement }]
  assert.match(String(await run('notice')), /2026-12-02/)
  assert.match(String(await run('rank')), /甲&lt;乙 · 7[\s\S]+45 \/ 90/)
  assert.equal(requests.length, 3)
  assertAnonymous(requests)
})

test('资料读取使用同一会话的 Bearer 和 auth_bind，按 v1 解析头像，不展示私密字段', async t => {
  const user = { id: 9, role: 'admin', username: '测试', email: 'hidden@example.invalid', avatar: '/api/v1/media/abc' }
  const { run, service, origin, requests } = await setup(t, { 'GET /api/v1/me': [200, { user }] }, session)
  const output = String(await run('ppstatus'))
  assert.ok(output.includes(`${origin}/api/v1/media/abc`))
  assert.match(output, /UID: 9/)
  assert.ok(!output.includes(user.email))
  assert.equal(service.avatarUrl(null), '')
  assert.equal(service.avatarUrl('https://static.example/ava'), 'https://static.example/ava')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, `Bearer ${session.token}`)
  assert.equal(requests[0].headers.cookie, `auth_bind=${session.authBind}`)
  assert.equal(requests[0].headers['x-csrf-token'], undefined)
  assert.equal(requests[0].body, null)
})

test('默认只有管理员可显式查看维护码；并发请求共用 CSRF，保留前导零', async t => {
  const { ctx, run, requests } = await setup(t, {
    [refresh]: [200, { csrf_token: csrf }],
    [reveal]: [200, { password: '01234567', generation: 3, ready: true }],
  }, session)
  assert.equal(await run('code'), 'internal.low-authority')
  assert.match(String(await run('code', 0)), /无法确认/)
  assert.match(String(await run('code', 3)), /Puppeteer/)
  assert.equal(requests.length, 0)
  const cards = []
  ctx.set('puppeteer', { render: async html => { cards.push(html); return Buffer.from('card') } })
  const results = await Promise.all([run('code', 3), run('code', 3)])
  assert.ok(results.every(result => result.type === 'img'))
  assert.ok(cards.length === 2 && cards.every(html => html.includes('01234567')))
  assert.deepEqual(requests.map(r => r.key), [refresh, reveal, reveal])
  for (const { headers, key, body } of requests) {
    assert.equal(headers.authorization, `Bearer ${session.token}`)
    assert.equal(headers.cookie, `auth_bind=${session.authBind}`)
    assert.equal(headers['x-csrf-token'], key === reveal ? csrf : undefined)
    assert.deepEqual(body, key === reveal ? {} : null)
  }
})

test('维护码遵从 Koishi 的命令权限调整，仍拒绝无用户身份的请求', async t => {
  const { ctx, service, run, requests } = await setup(t, {
    [reveal]: [200, { password: '01234567' }],
  }, { ...session, csrfToken: csrf })
  service.puppeteer = { render: async () => Buffer.from('card') }
  const command = ctx.$commander.get('code')
  assert.deepEqual(command.config.permissions, ['authority:3'])

  command.config.permissions = ['authority:1']
  assert.match(String(await run('code', 0)), /无法确认/)
  assert.equal((await run('code', 1)).type, 'img')
  command.config.permissions = ['authority:4']
  assert.equal(await run('code', 3), 'internal.low-authority')
  assert.equal((await run('code', 4)).type, 'img')
  assert.deepEqual(requests.map(request => request.key), [reveal, reveal])
})

test('复用同名命令时保留其权限设置，普通用户仍不能请求维护码', async t => {
  const { ctx, service, run, requests } = await setup(t, {
    [reveal]: [200, { password: '01234567' }],
  }, { ...session, csrfToken: csrf }, ctx => {
    ctx.command('code', '已有命令', { authority: 1 })
  })
  service.puppeteer = { render: async () => Buffer.from('card') }
  assert.equal(ctx.$commander.get('code').config.authority, 1)
  assert.equal(await run('code', 2), 'internal.low-authority')
  assert.equal(requests.length, 0)
  assert.equal((await run('code', 3)).type, 'img')
  assert.deepEqual(requests.map(request => request.key), [reveal])
})

test('仅在明确的 CSRF_MISMATCH 后刷新一次，不重试权限错误、服务异常或无效成功响应', async t => {
  const mismatch = [403, { error: { code: 'CSRF_MISMATCH', message: '令牌无效' } }]
  const routes = {
    [refresh]: [200, { csrf_token: csrf }],
    [reveal]: r => r.headers['x-csrf-token'] === csrf ? [200, { password: '00112233' }] : mismatch,
  }
  const { service, requests } = await setup(t, routes, { ...session, csrfToken: 'd'.repeat(64) })
  assert.equal(await service.getDeveloperPassword(), '00112233')
  assert.deepEqual(requests.splice(0).map(r => r.key), [reveal, refresh, reveal])
  for (const status of [403, 429, 503]) {
    routes[reveal] = [status, { error: { code: 'REFUSED', message: '操作被拒绝' } }]
    await assert.rejects(service.getDeveloperPassword(), { code: 'REFUSED', message: '操作被拒绝', status })
    assert.deepEqual(requests.splice(0).map(r => r.key), [reveal])
  }
  routes[reveal] = [200, { generation: 4 }]
  await assert.rejects(service.getDeveloperPassword(), /维护码格式/)
  assert.deepEqual(requests.splice(0).map(r => r.key), [reveal])
  routes[reveal] = mismatch
  await assert.rejects(service.getDeveloperPassword(), { code: 'CSRF_MISMATCH' })
  assert.deepEqual(requests.map(r => r.key), [reveal, refresh, reveal])
})

test('断连后不重放维护码请求，凭据和底层错误不会发到聊天里', async t => {
  const routes = {
    [reveal]: () => null,
    'GET /api/v1/me': [401, { error: { code: 'AUTH_REQUIRED', message: '请重新登录' } }],
  }
  const { run, requests, service } = await setup(t, routes, { ...session, csrfToken: csrf })
  service.puppeteer = { render: async () => Buffer.from('unused') }
  assert.equal(String(await run('code', 3)), '请求失败：无法连接 PicPony')
  assert.equal(String(await run('ppstatus')), '请求失败：请重新登录')
  assert.deepEqual(requests.map(r => r.key), [reveal, 'GET /api/v1/me'])
})

const shareId = 'ABCDEFGHIJKLMNOP12345678'
const linkPath = `GET /api/v1/share-links/${shareId}`
const link = {
  share_id: shareId,
  share_type: 'image',
  image_id: 99,
  target_url: 'https://picpony.top/pic/99',
  target_path: '/pic/99',
  preview_status: 'cached',
  preview_image_url: `https://picpony.top/api/v1/share-links/${shareId}/preview-image`,
}

const relay = 'GET /api/relay?url=' + encodeURIComponent('https://derpibooru.org/api/v1/json/images/99')
const lookup = 'POST /api/v1/dictionary/translations'

function sendLink(service, config, count = 1) {
  return new Promise(resolve => {
    const messages = []
    const session = {
      content: `https://dev.picpony.top/s/${shareId}`,
      send(message) {
        messages.push(message)
        if (messages.length === count) resolve(messages)
      },
    }
    registerShareParser({ middleware: handler => handler(session, () => {}) }, service, config)
  })
}

test('分享、图库、查译、预览和公开命令均不转发登录凭据，译名保留 OC 和画师身份', { timeout: 5000 }, async t => {
  const png = Buffer.alloc(80)
  png.set([137, 80, 78, 71, 13, 10, 26, 10])
  const image = { id: 99, tags: ['safe', 'artist:Sample', 'oc:Sample', 'character:Sample', 'SAMPLE'], format: 'png' }
  const routes = {
    [linkPath]: [200, link],
    [relay]: [200, { image }],
    [lookup]: [200, {
      translations: { 'artist:sample': '画师名', 'oc:sample': '原创名', sample: '角色名' },
      categories: { sample: 'character' },
    }],
    [`${linkPath}/preview-image`]: [200, png],
    'GET /api/v1/dictionary/tags?page=1&limit=1': [200, { stats }],
    'GET /api/v1/announcements/latest': [200, { announcement }],
  }
  const { service, config, run, requests } = await setup(t, routes, { ...session, csrfToken: csrf })
  const [[art, text]] = await sendLink(service, config)
  assert.equal(art.type, 'img')
  for (const label of ['画师：画师名', 'OC：原创名', '角色：角色名']) assert.ok(text.attrs.content.includes(label))
  assert.deepEqual(requests.find(r => r.key === lookup).body, { tags: ['safe', 'artist:sample', 'oc:sample', 'sample'] })
  assert.deepEqual(requests.map(r => r.key).sort(), [linkPath, relay, lookup, `${linkPath}/preview-image`].sort())
  await run('rank')
  await run('notice')
  assertAnonymous(requests)
  image.tags.push('questionable')
  requests.length = 0
  const [filtered] = await sendLink(service, config)
  assert.match(String(filtered), /已隐藏图片预览/)
  assert.deepEqual(requests.map(r => r.key), [linkPath, relay, lookup])
})

test('默认先发送原格式预览，再单独发送不含预览图的分享数据卡片', { timeout: 5000 }, async t => {
  const gif = Buffer.alloc(80)
  gif.write('GIF89a')
  const card = Buffer.from('card')
  const image = {
    id: 99, format: 'gif', tags: ['safe', 'artist:Sample', 'sky'],
    width: 640, height: 480, score: 12, upvotes: 14, downvotes: 2,
  }
  const routes = {
    [linkPath]: [200, link],
    [relay]: [200, { image }],
    [lookup]: [200, { translations: { 'artist:sample': '甲&乙', sky: '天空' }, categories: {} }],
    [`${linkPath}/preview-image`]: [200, gif],
  }
  const { service, config, requests } = await setup(t, routes)
  assert.equal(config.shareRenderMode, 'card')
  const rendered = []
  service.puppeteer = { render: async html => { rendered.push(html); return card } }
  const messages = await sendLink(service, config, 2)
  assert.deepEqual(messages.map(m => m.type), ['img', 'img'])
  assert.equal(messages[0].attrs.src, `data:image/gif;base64,${gif.toString('base64')}`)
  assert.equal(messages[1].attrs.src, `data:image/png;base64,${card.toString('base64')}`)
  assert.equal(rendered.length, 1)
  assert.doesNotMatch(rendered[0], /<img\b|data:image\//)
  for (const detail of ['PicPony #99', '动图 GIF', '甲&amp;乙', '天空', '评分 12', '640×480', link.target_url]) {
    assert.ok(rendered[0].includes(detail), detail)
  }

  delete routes[`${linkPath}/preview-image`]
  const [noPreview] = await sendLink(service, config)
  assert.equal(noPreview.attrs.src, messages[1].attrs.src)
  assert.ok(rendered[1].includes(link.target_url))

  image.tags.push('questionable')
  requests.length = 0
  const [filtered] = await sendLink(service, config)
  assert.equal(filtered.attrs.src, messages[1].attrs.src)
  assert.match(rendered[2], /已隐藏图片预览/)
  assert.deepEqual(requests.map(r => r.key), [linkPath, relay, lookup])
})

test('显式文本模式跳过渲染，卡片渲染失败仍回复图文', { timeout: 5000 }, async t => {
  const { service, config } = await setup(t, {
    [linkPath]: [200, link],
    [relay]: [200, { image: { id: 99, tags: ['safe'] } }],
  })
  service.downloadImageBuffer = async () => ({ buffer: Buffer.from('preview'), mime: 'image/png' })
  let attempts = 0
  service.puppeteer = { render: async () => { attempts++; throw new Error('渲染失败') } }
  const text = await sendLink(service, { ...config, shareRenderMode: 'text' })
  assert.equal(attempts, 0)
  assert.deepEqual(text[0].map(m => m.type), ['img', 'text'])
  assert.deepEqual(await sendLink(service, config), text)
  assert.equal(attempts, 1)
})

test('被屏蔽、已过期或不可用的预览不访问图库；无效和 404 短链不抓取网页', { timeout: 5000 }, async t => {
  const routes = {}
  const { service, config, requests } = await setup(t, routes)
  assert.equal(await service.resolveShareLink('bad'), null)
  assert.equal(await service.resolveShareLink(shareId), null)
  for (const preview_status of ['blocked', 'expired', 'unavailable']) {
    routes[linkPath] = [200, { ...link, preview_status, preview_image_url: null }]
    const [result] = await sendLink(service, config)
    assert.equal(result.type, 'text')
    assert.ok(result.attrs.content.includes(link.target_url))
  }
  assert.deepEqual(requests.map(r => r.key), Array(4).fill(linkPath))
})

test('公告与榜单卡片安全插入新站内容，日期按东八区显示', async t => {
  const { service } = await setup(t, {})
  let rendered
  service.puppeteer = { render: async html => { rendered = html; return Buffer.from('card') } }
  await service.renderAnnouncementCard({ ...announcement, content: '<script>bad</script> $& {{date}}' })
  assert.ok(rendered.includes('&lt;标题&gt;'))
  assert.ok(rendered.includes('&lt;script&gt;bad&lt;/script&gt; $&amp; {{date}}'))
  assert.ok(rendered.includes('2026-12-02'))
  assert.ok(rendered.includes(announcement.version))
  await service.renderRankCard(stats)
  assert.ok(rendered.includes('甲&lt;乙'))
  assert.ok(rendered.includes('50.0%'))
})

test('定时维护码走同一受保护请求，公告只在版本变化并成功发送后更新记录', { timeout: 5000 }, async t => {
  const { service, config, requests } = await setup(t, { [reveal]: [200, { password: '01234567' }] }, {
    ...session, csrfToken: csrf, scheduleTargetGroup: 'codes', announceTargetGroup: 'notices',
  })
  const baseDir = mkdtempSync(join(tmpdir(), 'picpony-ess-test-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  const sent = []
  let tick, start
  const clock = {
    baseDir,
    bots: [{ sendMessage: async (target, message) => sent.push([target, message.type]) }],
    setTimeout(fn) { start = fn },
    setInterval(fn) { tick = fn },
  }
  let latest = announcement
  const notices = { getAnnouncement: async () => latest }
  startAnnouncePolling(clock, notices, config)
  await tick()
  latest = null
  await tick()
  latest = { ...announcement, version: 'v3' }
  const bot = clock.bots.pop()
  await tick()
  clock.bots.push(bot)
  await tick()
  await tick()
  assert.deepEqual(sent, [['notices', 'text']])

  let delivered
  const done = new Promise(resolve => { delivered = resolve })
  service.puppeteer = { render: async () => Buffer.from('card') }
  bot.sendMessage = (target, message) => delivered([target, message.type])
  scheduleDaily(clock, service, config)
  start()
  assert.deepEqual(await done, ['codes', 'img'])
  assert.deepEqual(requests.map(r => r.key), [reveal])
  assert.equal(requests[0].headers['x-csrf-token'], csrf)
})
