import { isValidHttpUrl, isValidUuid, jsonResponse, readJson, sanitizeText, slugify } from './utils.js';
import { debugTestSitemap, purgePublicFeedCache, runSitemapSync } from './sitemap.js';

function getAllowedIds(env) {
  const raw = `${env.TELEGRAM_ADMIN_IDS || ''},${env.OWNER_IDS || ''},${env.ADMIN_IDS || ''}`;
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function escMd(str) {
  return String(str || '').replace(/([_*`\[])/g, '\\$1');
}

async function tgCall(env, method, payload) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

export async function notifyTelegramAdmins(env, text) {
  const ids = Array.from(getAllowedIds(env));
  if (!ids.length || !env.TELEGRAM_BOT_TOKEN) return;
  await Promise.all(
    ids.map((chatId) =>
      tgCall(env, 'sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'Markdown',
        disable_web_page_preview: true,
      })
    )
  );
}

async function sendMsg(env, chatId, text, replyMarkup = null) {
  const payload = {
    chat_id: chatId,
    text,
    parse_mode: 'Markdown',
    disable_web_page_preview: true,
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  const res = await tgCall(env, 'sendMessage', payload);
  if (!res?.ok) {
    delete payload.parse_mode;
    return tgCall(env, 'sendMessage', payload);
  }
  return res;
}

function mainKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '➕ Add Series', callback_data: 'cmd:add' },
        { text: '🎬 Manage Series', callback_data: 'cmd:ser' },
      ],
      [
        { text: '🌐 Sitemap & Auto-Trigger', callback_data: 'cmd:sm' },
      ],
      [
        { text: '💰 Ads & Earning', callback_data: 'cmd:ads' },
        { text: '🗂 Categories', callback_data: 'cmd:cats' },
      ],
      [
        { text: '⚙️ SEO & Site', callback_data: 'cmd:seo' },
        { text: '🚩 DMCA Reports', callback_data: 'cmd:rep' },
      ],
      [
        { text: '📢 Announcement', callback_data: 'cmd:ann' },
        { text: '📊 Live Stats', callback_data: 'cmd:stats' },
      ],
    ],
  };
}

async function getSetting(db, key) {
  const { data } = await db.selectOne('site_settings', { filters: { key: `eq.${key}` } });
  return data?.value || {};
}

async function saveSetting(db, key, value, isPublic = true) {
  await db.upsert('site_settings', { key, value, is_public: isPublic }, 'key');
}

async function getStatsText(db) {
  const [
    { count: totalSeries },
    { count: openReports },
    { data: viewsRows },
    { data: settingsRows },
  ] = await Promise.all([
    db.select('series', { select: 'id', filters: { is_published: 'eq.true' }, limit: 1, countExact: true }),
    db.select('reports', { select: 'id', filters: { status: 'eq.open' }, limit: 1, countExact: true }),
    db.select('series', { select: 'views_count', limit: 1000 }),
    db.select('site_settings', { select: 'key,value' }),
  ]);

  const totalViews = (viewsRows || []).reduce((s, r) => s + Number(r.views_count || 0), 0);
  const settings = {};
  for (const r of settingsRows || []) settings[r.key] = r.value;

  const adsOn = settings.ads_config?.enabled !== false;
  const sm = settings.sitemap_config || {};
  const interval = sm.sync_interval_minutes || 60;

  return (
    `🎬 *UncutMoza Bot Control Room*\n\n` +
    `📺 *Published Series:* ${totalSeries || 0}\n` +
    `👁 *Total Views:* ${totalViews.toLocaleString()}\n` +
    `🚩 *Open Reports:* ${openReports || 0}\n` +
    `💰 *Ads:* ${adsOn ? '🟢 ON' : '🔴 OFF'}\n` +
    `⏱ *Auto-Trigger:* ${sm.enabled ? `🟢 ON (Every ${interval}m)` : '🔴 OFF'}\n` +
    `📝 *Last Sync:* ${escMd(sm.last_result || 'Never')}`
  );
}

async function sendSitemapPanel(env, db, chatId) {
  const sm = await getSetting(db, 'sitemap_config');
  const extras = Array.isArray(sm.video_sitemaps) ? sm.video_sitemaps : [];
  const interval = Number(sm.sync_interval_minutes || 60);
  const maxItems = Number(sm.max_items_per_sync || 15);

  const extraText = extras.length
    ? extras.map((u, i) => `${i + 1}. ${escMd(u)}`).join('\n')
    : 'None';

  const msg =
    `🌐 *Sitemap & Auto-Trigger Control*\n\n` +
    `⚡ *Auto-Trigger:* ${sm.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}\n` +
    `⏱ *Timer Interval:* Every *${interval} min*\n` +
    `📦 *Max Per Sync:* ${maxItems} series\n\n` +
    `🔗 *Main Sitemap Index:*\n${escMd(sm.sitemap_index_url || 'Not set')}\n\n` +
    `📄 *Extra Sitemaps (${extras.length}):*\n${extraText}\n\n` +
    `📝 *Last Sync:* ${escMd(sm.last_result || 'Never')}`;

  const kb = {
    inline_keyboard: [
      [
        { text: '🔄 Sync Now', callback_data: 'sm:sync' },
        { text: sm.enabled ? '🔴 Turn Auto OFF' : '🟢 Turn Auto ON', callback_data: 'sm:toggle' },
      ],
      [
        { text: '🔗 Set Main URL', callback_data: 'sm:setidx' },
        { text: '➕ Add Extra URLs', callback_data: 'sm:addextra' },
      ],
      [
        { text: '🧪 Test URL', callback_data: 'sm:test' },
        { text: '🗑 Clear Extra', callback_data: 'sm:clrextra' },
      ],
      [
        { text: `${interval === 15 ? '✅ ' : ''}15m`, callback_data: 'sm:int:15' },
        { text: `${interval === 30 ? '✅ ' : ''}30m`, callback_data: 'sm:int:30' },
        { text: `${interval === 60 ? '✅ ' : ''}1h`, callback_data: 'sm:int:60' },
        { text: `${interval === 180 ? '✅ ' : ''}3h`, callback_data: 'sm:int:180' },
        { text: `${interval === 360 ? '✅ ' : ''}6h`, callback_data: 'sm:int:360' },
      ],
      [
        { text: '🔢 Max Items/Sync', callback_data: 'sm:setmax' },
        { text: '🏠 Main Menu', callback_data: 'cmd:menu' },
      ],
    ],
  };
  await sendMsg(env, chatId, msg, kb);
}

async function sendAdsPanel(env, db, chatId) {
  const ads = await getSetting(db, 'ads_config');
  const mark = (k) => (String(ads[k] || '').trim() ? '✅' : '⬜');
  const msg =
    `💰 *Ads & Monetization Control*\n\n` +
    `*Master Switch:* ${ads.enabled !== false ? '🟢 ENABLED' : '🔴 DISABLED'}\n\n` +
    `${mark('header_banner')} Header Banner\n` +
    `${mark('infeed_banner')} In-Feed Banner\n` +
    `${mark('player_top_ad')} Above Player Ad\n` +
    `${mark('player_bottom_ad')} Below Player Ad\n` +
    `${mark('download_ad')} Episodes / Download Ad\n` +
    `${mark('global_script')} Global Popunder / Script\n\n` +
    `Tap any slot below to paste new HTML/JS code (or send \`clear\` to empty):`;

  const kb = {
    inline_keyboard: [
      [{ text: ads.enabled !== false ? '🔴 Turn Ads OFF' : '🟢 Turn Ads ON', callback_data: 'ad:toggle' }],
      [
        { text: `${mark('header_banner')} Header`, callback_data: 'ad:set:header_banner' },
        { text: `${mark('infeed_banner')} In-Feed`, callback_data: 'ad:set:infeed_banner' },
      ],
      [
        { text: `${mark('player_top_ad')} Player Top`, callback_data: 'ad:set:player_top_ad' },
        { text: `${mark('player_bottom_ad')} Player Bot`, callback_data: 'ad:set:player_bottom_ad' },
      ],
      [
        { text: `${mark('download_ad')} Download`, callback_data: 'ad:set:download_ad' },
        { text: `${mark('global_script')} Popunder`, callback_data: 'ad:set:global_script' },
      ],
      [{ text: '🏠 Main Menu', callback_data: 'cmd:menu' }],
    ],
  };
  await sendMsg(env, chatId, msg, kb);
}

async function sendSeoPanel(env, db, chatId) {
  const [site, seo] = await Promise.all([getSetting(db, 'site_config'), getSetting(db, 'seo_config')]);
  const msg =
    `⚙️ *SEO & Site Controls*\n\n` +
    `🔍 *Google Verification:* ${seo.google_verification ? escMd(seo.google_verification) : 'Not set'}\n` +
    `🔞 *18+ Age Gate:* ${site.age_gate_enabled !== false ? '🟢 ON' : '🔴 OFF'}\n` +
    `🛠 *Maintenance Mode:* ${site.maintenance_mode ? '🟡 ON' : '🟢 OFF'}`;

  const kb = {
    inline_keyboard: [
      [{ text: '🔍 Set Google Verification Code', callback_data: 'seo:gverify' }],
      [
        { text: site.age_gate_enabled !== false ? '🔞 Turn Age Gate OFF' : '🔞 Turn Age Gate ON', callback_data: 'seo:age' },
        { text: site.maintenance_mode ? '🟢 Maint OFF' : '🛠 Maint ON', callback_data: 'seo:maint' },
      ],
      [{ text: '🏠 Main Menu', callback_data: 'cmd:menu' }],
    ],
  };
  await sendMsg(env, chatId, msg, kb);
}

async function sendSeriesManagePanel(env, chatId) {
  await sendMsg(env, chatId, '🎬 *Manage Web Series*', {
    inline_keyboard: [
      [
        { text: '➕ Add Web Series', callback_data: 'cmd:add' },
        { text: '📋 Latest 8 Series', callback_data: 'ser:list' },
      ],
      [
        { text: '🔍 Search & Delete', callback_data: 'ser:find' },
        { text: '🏠 Main Menu', callback_data: 'cmd:menu' },
      ],
    ],
  });
}

async function sendCategoriesPanel(env, db, chatId) {
  const { data: cats } = await db.select('categories', { order: 'sort_order.asc,name.asc', limit: 25 });
  const rows = (cats || []).slice(0, 10).map((c) => [
    { text: `${c.is_ott_network ? '📺' : '🎬'} ${c.name}`, callback_data: 'cmd:cats' },
    { text: '🗑 Delete', callback_data: `cat:del:${c.id}` },
  ]);
  rows.unshift([{ text: '➕ Add Category / OTT Network', callback_data: 'cat:add' }]);
  rows.push([{ text: '🏠 Main Menu', callback_data: 'cmd:menu' }]);
  await sendMsg(env, chatId, `🗂 *Categories & OTT Networks (${(cats || []).length})*`, { inline_keyboard: rows });
}

async function getSession(db, chatId) {
  const { data } = await db.selectOne('telegram_sessions', { filters: { chat_id: `eq.${String(chatId)}` } });
  return data?.state || null;
}

async function setSession(db, chatId, state) {
  await db.upsert('telegram_sessions', { chat_id: String(chatId), state }, 'chat_id');
}

async function clearSession(db, chatId) {
  await db.remove('telegram_sessions', { chat_id: `eq.${String(chatId)}` }).catch(() => {});
}

function parseEpisodeLines(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const episodes = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes('|')) {
      const [lbl, stream, dl] = line.split('|').map((p) => p.trim());
      if (isValidHttpUrl(stream)) {
        episodes.push({
          label: sanitizeText(lbl || `Episode ${episodes.length + 1}`, 50),
          streaming_url: stream,
          download_url: isValidHttpUrl(dl) ? dl : '',
        });
      }
    } else if (isValidHttpUrl(line)) {
      episodes.push({
        label: `Episode ${episodes.length + 1}`,
        streaming_url: line,
        download_url: /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(line) ? line : '',
      });
    }
  }
  return episodes;
}

async function handleWizardStep(env, db, chatId, text, origin) {
  const sess = await getSession(db, chatId);
  if (!sess) return false;

  if (text.toLowerCase() === '/cancel' || text.toLowerCase() === 'cancel') {
    await clearSession(db, chatId);
    await sendMsg(env, chatId, '❌ Cancelled.', mainKeyboard());
    return true;
  }

  // Sitemap Index URL
  if (sess.mode === 'sm_setidx') {
    const url = text.trim();
    if (url.toLowerCase() !== 'clear' && !isValidHttpUrl(url)) {
      await sendMsg(env, chatId, '⚠️ Valid `https://...` sitemap URL bhejo (ya `clear` / `/cancel`):');
      return true;
    }
    const sm = await getSetting(db, 'sitemap_config');
    sm.sitemap_index_url = url.toLowerCase() === 'clear' ? '' : url;
    await saveSetting(db, 'sitemap_config', sm, false);
    await clearSession(db, chatId);
    await sendSitemapPanel(env, db, chatId);
    return true;
  }

  // Add Extra Sitemaps
  if (sess.mode === 'sm_addextra') {
    const urls = text.split(/\r?\n|\s+/).map((u) => u.trim()).filter((u) => isValidHttpUrl(u));
    if (!urls.length) {
      await sendMsg(env, chatId, '⚠️ Koi valid URL nahi mila. `https://...` URLs bhejo (one per line):');
      return true;
    }
    const sm = await getSetting(db, 'sitemap_config');
    const existing = Array.isArray(sm.video_sitemaps) ? sm.video_sitemaps : [];
    for (const u of urls) {
      if (!existing.includes(u)) existing.push(u);
    }
    sm.video_sitemaps = existing;
    await saveSetting(db, 'sitemap_config', sm, false);
    await clearSession(db, chatId);
    await sendMsg(env, chatId, `✅ Added ${urls.length} sitemap URL(s)!`);
    await sendSitemapPanel(env, db, chatId);
    return true;
  }

  // Test Sitemap URL
  if (sess.mode === 'sm_test') {
    const url = text.trim();
    if (!isValidHttpUrl(url)) {
      await sendMsg(env, chatId, '⚠️ Valid `https://...` URL bhejo:');
      return true;
    }
    await clearSession(db, chatId);
    const res = await debugTestSitemap(url);
    await sendMsg(
      env,
      chatId,
      res.ok
        ? `🧪 *Sitemap Test Result:*\nIndex: ${res.isIndex}\nChild Sitemaps: ${res.childCount}\nItems Found: ${res.itemCount}`
        : `❌ *Test Failed:* ${escMd(res.error)}`,
      mainKeyboard()
    );
    return true;
  }

  // Max Items Per Sync
  if (sess.mode === 'sm_setmax') {
    const n = Number.parseInt(text.trim(), 10);
    if (!Number.isFinite(n) || n < 1 || n > 20) {
      await sendMsg(env, chatId, '⚠️ Enter a number between `1` and `20`:');
      return true;
    }
    const sm = await getSetting(db, 'sitemap_config');
    sm.max_items_per_sync = n;
    await saveSetting(db, 'sitemap_config', sm, false);
    await clearSession(db, chatId);
    await sendSitemapPanel(env, db, chatId);
    return true;
  }

  // Search Series to Delete/Feature
  if (sess.mode === 'ser_find') {
    const q = sanitizeText(text, 80).replace(/[,()]/g, ' ');
    await clearSession(db, chatId);
    const { data: list } = await db.select('series', {
      select: 'id,title,slug,ott_network,is_featured',
      or: `(title.ilike.*${q}*,ott_network.ilike.*${q}*)`,
      order: 'created_at.desc',
      limit: 8,
    });
    if (!list?.length) {
      await sendMsg(env, chatId, '❌ No matching web series found.', mainKeyboard());
      return true;
    }
    for (const s of list) {
      await sendMsg(env, chatId, `🎬 *${escMd(s.title)}*\nOTT: ${escMd(s.ott_network || '-')}`, {
        inline_keyboard: [
          [
            { text: s.is_featured ? '⭐ Unfeature' : '⭐ Feature', callback_data: `ser:feat:${s.id}` },
            { text: '🗑 Delete', callback_data: `ser:del:${s.id}` },
          ],
        ],
      });
    }
    return true;
  }

  // Set Ad Slot Code
  if (sess.mode === 'ad_set' && sess.slot) {
    const ads = await getSetting(db, 'ads_config');
    ads[sess.slot] = text.trim().toLowerCase() === 'clear' ? '' : text;
    await saveSetting(db, 'ads_config', ads, true);
    await purgePublicFeedCache(origin);
    await clearSession(db, chatId);
    await sendMsg(env, chatId, `✅ Ad slot *${escMd(sess.slot)}* updated!`);
    await sendAdsPanel(env, db, chatId);
    return true;
  }

  // Add Category
  if (sess.mode === 'cat_add') {
    const name = sanitizeText(text, 60);
    if (!name) {
      await sendMsg(env, chatId, '⚠️ Send a valid category name:');
      return true;
    }
    await db.upsert(
      'categories',
      { name, slug: slugify(name, false), is_active: true, is_ott_network: true },
      'slug'
    );
    await purgePublicFeedCache(origin);
    await clearSession(db, chatId);
    await sendCategoriesPanel(env, db, chatId);
    return true;
  }

  // Google Site Verification Code
  if (sess.mode === 'seo_gverify') {
    let code = text.trim();
    const m = code.match(/content=["']([^"']+)["']/i);
    if (m && m[1]) code = m[1];
    const seo = await getSetting(db, 'seo_config');
    seo.google_verification = code.toLowerCase() === 'clear' ? '' : sanitizeText(code, 120);
    await saveSetting(db, 'seo_config', seo, true);
    await purgePublicFeedCache(origin);
    await clearSession(db, chatId);
    await sendSeoPanel(env, db, chatId);
    return true;
  }

  // Announcement
  if (sess.mode === 'announce') {
    const msg = sanitizeText(text, 300);
    if (!msg) {
      await sendMsg(env, chatId, '⚠️ Send valid announcement text (or `/cancel`):');
      return true;
    }
    await db.insert('announcements', { title: 'Notice', message: msg, is_active: true });
    await clearSession(db, chatId);
    await purgePublicFeedCache(origin);
    await sendMsg(env, chatId, `✅ *Announcement Live:*\n${escMd(msg)}`, mainKeyboard());
    return true;
  }

  // Multi-Episode Add Web Series Wizard
  if (sess.mode === 'add_series') {
    if (sess.step === 'title') {
      const title = sanitizeText(text, 180);
      if (!title) {
        await sendMsg(env, chatId, '⚠️ Valid Web Series Title bhejo:');
        return true;
      }
      await setSession(db, chatId, { ...sess, title, step: 'ott' });
      await sendMsg(env, chatId, `✅ Title: *${escMd(title)}*\n\n2️⃣ Send *OTT Network / Category* (e.g. \`Ullu\`, \`PrimeShots\`, \`Hindi Web Series\`) or \`skip\`:`);
      return true;
    }

    if (sess.step === 'ott') {
      const ott = text.toLowerCase() === 'skip' ? 'Hindi Web Series' : sanitizeText(text, 60);
      await setSession(db, chatId, { ...sess, ott, step: 'thumb' });
      await sendMsg(env, chatId, `✅ OTT: *${escMd(ott)}*\n\n3️⃣ Send *Thumbnail Image URL* (https://...) or \`skip\`:`);
      return true;
    }

    if (sess.step === 'thumb') {
      const thumb = text.toLowerCase() === 'skip' ? '/assets/images/og-cover.svg' : text.trim();
      if (thumb !== '/assets/images/og-cover.svg' && !isValidHttpUrl(thumb)) {
        await sendMsg(env, chatId, '⚠️ Invalid URL. Send `https://...` image URL or `skip`:');
        return true;
      }
      await setSession(db, chatId, { ...sess, thumb, step: 'episodes' });
      await sendMsg(
        env,
        chatId,
        `4️⃣ Send *Episode Stream URLs* (one per line, OR \`Episode 1 | StreamURL | DownloadURL\`):\n\nExample:\n\`Episode 1 | https://.../ep1.mp4\`\n\`Episode 2 | https://.../ep2.mp4\``
      );
      return true;
    }

    if (sess.step === 'episodes') {
      const episodes = parseEpisodeLines(text);
      if (!episodes.length) {
        await sendMsg(env, chatId, '⚠️ Valid HTTP/HTTPS stream URLs bhejo (or `/cancel`):');
        return true;
      }

      const { data: catRow } = await db.upsert(
        'categories',
        { name: sess.ott, slug: slugify(sess.ott, false), is_active: true },
        'slug'
      );
      const catId = catRow?.[0]?.id || null;
      const slug = slugify(sess.title, true);

      const { data: created, error } = await db.insert('series', {
        title: sess.title,
        slug,
        description: `Watch and download ${sess.title} (${sess.ott}) all ${episodes.length} episodes free in HD on UncutMoza.`,
        category_id: catId,
        ott_network: sess.ott,
        language: 'Hindi',
        quality: 'HD',
        thumbnail_url: sess.thumb,
        streaming_url: episodes[0].streaming_url,
        download_url: episodes[0].download_url || '',
        episodes,
        is_published: true,
      });

      await clearSession(db, chatId);
      if (error || !created?.[0]) {
        await sendMsg(env, chatId, `❌ Error: ${escMd(error?.message || 'Unknown')}`, mainKeyboard());
        return true;
      }

      await purgePublicFeedCache(origin);
      const watchUrl = `${origin}/watch?v=${encodeURIComponent(created[0].slug)}`;
      await sendMsg(
        env,
        chatId,
        `🎉 *Published!*\n*Title:* ${escMd(sess.title)}\n*Episodes:* ${episodes.length}\n*URL:* ${escMd(watchUrl)}`,
        mainKeyboard()
      );
      return true;
    }
  }

  return false;
}

async function handleCommand(env, db, chatId, cmd, origin) {
  if (cmd === 'cmd:menu' || cmd === '/start' || cmd === '/menu') {
    await clearSession(db, chatId);
    await sendMsg(env, chatId, await getStatsText(db), mainKeyboard());
    return;
  }

  if (cmd === 'cmd:stats' || cmd === '/stats') {
    await sendMsg(env, chatId, await getStatsText(db), mainKeyboard());
    return;
  }

  if (cmd === 'cmd:add' || cmd === '/add') {
    await setSession(db, chatId, { mode: 'add_series', step: 'title' });
    await sendMsg(env, chatId, '🎬 *Add New Web Series*\n\n1️⃣ Send *Web Series Title* (or `/cancel`):');
    return;
  }

  if (cmd === 'cmd:ser') {
    await sendSeriesManagePanel(env, chatId);
    return;
  }

  if (cmd === 'ser:find') {
    await setSession(db, chatId, { mode: 'ser_find' });
    await sendMsg(env, chatId, '🔍 Send *Series Title or OTT keyword* to search (or `/cancel`):');
    return;
  }

  if (cmd === 'ser:list') {
    const { data: list } = await db.select('series', {
      select: 'id,title,ott_network,is_featured',
      order: 'created_at.desc',
      limit: 8,
    });
    if (!list?.length) {
      await sendMsg(env, chatId, 'No web series published yet.', mainKeyboard());
      return;
    }
    for (const s of list) {
      await sendMsg(env, chatId, `🎬 *${escMd(s.title)}* (${escMd(s.ott_network || '-')})`, {
        inline_keyboard: [
          [
            { text: s.is_featured ? '⭐ Unfeature' : '⭐ Feature', callback_data: `ser:feat:${s.id}` },
            { text: '🗑 Delete', callback_data: `ser:del:${s.id}` },
          ],
        ],
      });
    }
    return;
  }

  if (cmd.startsWith('ser:del:')) {
    const id = cmd.slice(8);
    if (isValidUuid(id)) {
      await db.remove('series', { id: `eq.${id}` });
      await purgePublicFeedCache(origin);
      await sendMsg(env, chatId, '🗑 Web series deleted!', mainKeyboard());
    }
    return;
  }

  if (cmd.startsWith('ser:feat:')) {
    const id = cmd.slice(9);
    if (isValidUuid(id)) {
      const { data: row } = await db.selectOne('series', { select: 'is_featured', filters: { id: `eq.${id}` } });
      const next = !(row?.is_featured === true);
      await db.update('series', { id: `eq.${id}` }, { is_featured: next });
      await purgePublicFeedCache(origin);
      await sendMsg(env, chatId, next ? '⭐ Marked as Featured!' : 'Removed from Featured.', mainKeyboard());
    }
    return;
  }

  // Sitemap & Auto-Trigger
  if (cmd === 'cmd:sm' || cmd === '/sitemap') {
    await sendSitemapPanel(env, db, chatId);
    return;
  }

  if (cmd === 'sm:sync' || cmd === '/sync') {
    await sendMsg(env, chatId, '🔄 Syncing sitemaps now... please wait.');
    const res = await runSitemapSync(db, { force: true, origin });
    await sendMsg(
      env,
      chatId,
      res.ok ? `✅ *Sync Done!*\n${escMd(res.summary)}` : `❌ *Sync Error:* ${escMd(res.error)}`
    );
    await sendSitemapPanel(env, db, chatId);
    return;
  }

  if (cmd === 'sm:toggle') {
    const sm = await getSetting(db, 'sitemap_config');
    sm.enabled = !(sm.enabled === true);
    await saveSetting(db, 'sitemap_config', sm, false);
    await sendSitemapPanel(env, db, chatId);
    return;
  }

  if (cmd === 'sm:setidx') {
    await setSession(db, chatId, { mode: 'sm_setidx' });
    await sendMsg(env, chatId, '🔗 Send your *Main Sitemap Index URL* (e.g. `https://example.com/sitemap_index.xml`) or `clear` / `/cancel`:');
    return;
  }

  if (cmd === 'sm:addextra') {
    await setSession(db, chatId, { mode: 'sm_addextra' });
    await sendMsg(env, chatId, '➕ Send *Extra Post/Video Sitemap URLs* (one per line) or `/cancel`:');
    return;
  }

  if (cmd === 'sm:clrextra') {
    const sm = await getSetting(db, 'sitemap_config');
    sm.video_sitemaps = [];
    await saveSetting(db, 'sitemap_config', sm, false);
    await sendSitemapPanel(env, db, chatId);
    return;
  }

  if (cmd === 'sm:test') {
    await setSession(db, chatId, { mode: 'sm_test' });
    await sendMsg(env, chatId, '🧪 Send any *Sitemap URL* to test:');
    return;
  }

  if (cmd === 'sm:setmax') {
    await setSession(db, chatId, { mode: 'sm_setmax' });
    await sendMsg(env, chatId, '🔢 Send *Max Items Per Sync* (`1` to `20`):');
    return;
  }

  if (cmd.startsWith('sm:int:')) {
    const mins = Number.parseInt(cmd.slice(7), 10) || 60;
    const sm = await getSetting(db, 'sitemap_config');
    sm.sync_interval_minutes = mins;
    sm.enabled = true;
    await saveSetting(db, 'sitemap_config', sm, false);
    await sendMsg(env, chatId, `⏱ Auto-Trigger set to *Every ${mins} minutes* (Enabled)!`);
    await sendSitemapPanel(env, db, chatId);
    return;
  }

  // Ads
  if (cmd === 'cmd:ads' || cmd === '/ads') {
    await sendAdsPanel(env, db, chatId);
    return;
  }

  if (cmd === 'ad:toggle') {
    const ads = await getSetting(db, 'ads_config');
    ads.enabled = !(ads.enabled !== false);
    await saveSetting(db, 'ads_config', ads, true);
    await purgePublicFeedCache(origin);
    await sendAdsPanel(env, db, chatId);
    return;
  }

  if (cmd.startsWith('ad:set:')) {
    const slot = cmd.slice(7);
    await setSession(db, chatId, { mode: 'ad_set', slot });
    await sendMsg(env, chatId, `💰 Paste HTML/JS ad code for *${escMd(slot)}* (or send \`clear\` / \`/cancel\`):`);
    return;
  }

  // Categories
  if (cmd === 'cmd:cats') {
    await sendCategoriesPanel(env, db, chatId);
    return;
  }

  if (cmd === 'cat:add') {
    await setSession(db, chatId, { mode: 'cat_add' });
    await sendMsg(env, chatId, '🗂 Send new *Category / OTT Network Name* (e.g. `Ullu`, `Bhojpuri Hot`):');
    return;
  }

  if (cmd.startsWith('cat:del:')) {
    const id = cmd.slice(8);
    if (isValidUuid(id)) {
      await db.remove('categories', { id: `eq.${id}` });
      await purgePublicFeedCache(origin);
    }
    await sendCategoriesPanel(env, db, chatId);
    return;
  }

  // SEO & Site
  if (cmd === 'cmd:seo') {
    await sendSeoPanel(env, db, chatId);
    return;
  }

  if (cmd === 'seo:gverify') {
    await setSession(db, chatId, { mode: 'seo_gverify' });
    await sendMsg(env, chatId, '🔍 Paste your *Google Search Console verification token* (or full `<meta ...>` tag, or `clear`):');
    return;
  }

  if (cmd === 'seo:age') {
    const site = await getSetting(db, 'site_config');
    site.age_gate_enabled = !(site.age_gate_enabled !== false);
    await saveSetting(db, 'site_config', site, true);
    await purgePublicFeedCache(origin);
    await sendSeoPanel(env, db, chatId);
    return;
  }

  if (cmd === 'seo:maint') {
    const site = await getSetting(db, 'site_config');
    site.maintenance_mode = !(site.maintenance_mode === true);
    await saveSetting(db, 'site_config', site, true);
    await purgePublicFeedCache(origin);
    await sendSeoPanel(env, db, chatId);
    return;
  }

  // Announcements
  if (cmd === 'cmd:ann' || cmd === '/announce') {
    await sendMsg(env, chatId, '📢 *Announcement Control*', {
      inline_keyboard: [
        [
          { text: '➕ Set Top Notice', callback_data: 'ann:set' },
          { text: '🗑 Clear All Notices', callback_data: 'ann:clr' },
        ],
        [{ text: '🏠 Main Menu', callback_data: 'cmd:menu' }],
      ],
    });
    return;
  }

  if (cmd === 'ann:set') {
    await setSession(db, chatId, { mode: 'announce' });
    await sendMsg(env, chatId, '📢 Send the *Announcement text* to show at top of site (or `/cancel`):');
    return;
  }

  if (cmd === 'ann:clr') {
    await db.update('announcements', { is_active: 'eq.true' }, { is_active: false });
    await purgePublicFeedCache(origin);
    await sendMsg(env, chatId, '🗑 All active announcements cleared.', mainKeyboard());
    return;
  }

  // Reports & DMCA
  if (cmd === 'cmd:rep' || cmd === '/reports') {
    const { data: reports } = await db.select('reports', {
      select: 'id,series_id,report_type,subject,details,created_at',
      filters: { status: 'eq.open' },
      order: 'created_at.desc',
      limit: 5,
    });
    if (!reports || !reports.length) {
      await sendMsg(env, chatId, '✅ No open DMCA or broken-link reports!', mainKeyboard());
      return;
    }
    for (const r of reports) {
      const kb = {
        inline_keyboard: [
          [
            { text: '✅ Resolve', callback_data: `rep:res:${r.id}` },
            ...(r.series_id ? [{ text: '🗑 Delete Series', callback_data: `rep:del:${r.id}` }] : []),
          ],
        ],
      };
      await sendMsg(
        env,
        chatId,
        `🚩 *${escMd(r.report_type.toUpperCase())}*\n*Subject:* ${escMd(r.subject)}\n*Details:* ${escMd(String(r.details || '').slice(0, 220))}`,
        kb
      );
    }
    return;
  }

  if (cmd.startsWith('rep:res:')) {
    const repId = cmd.slice(8);
    if (isValidUuid(repId)) {
      await db.update('reports', { id: `eq.${repId}` }, { status: 'resolved' });
      await sendMsg(env, chatId, '✅ Report resolved.', mainKeyboard());
    }
    return;
  }

  if (cmd.startsWith('rep:del:')) {
    const repId = cmd.slice(8);
    if (isValidUuid(repId)) {
      const { data: rep } = await db.selectOne('reports', { select: 'series_id', filters: { id: `eq.${repId}` } });
      if (rep?.series_id) {
        await db.remove('series', { id: `eq.${rep.series_id}` });
        await purgePublicFeedCache(origin);
      }
      await db.update('reports', { id: `eq.${repId}` }, { status: 'resolved', admin_note: 'Series removed via Telegram' });
      await sendMsg(env, chatId, '🗑 Reported series deleted & ticket resolved.', mainKeyboard());
    }
  }
}

export function registerTelegramRoutes(router) {
  router.post('/telegram/webhook', async (request, ctx) => {
    const secret = ctx.env.TELEGRAM_WEBHOOK_SECRET || '';
    if (secret) {
      const headerToken = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (headerToken !== secret) {
        return jsonResponse({ ok: false, error: 'Unauthorized webhook' }, 403);
      }
    }

    const update = await readJson(request);
    if (!update) return jsonResponse({ ok: true });

    const allowed = getAllowedIds(ctx.env);
    const origin = (ctx.env.SITE_URL || new URL(request.url).origin).replace(/\/+$/, '');

    const cb = update.callback_query;
    if (cb) {
      const chatId = String(cb.message?.chat?.id || cb.from?.id || '');
      if (!allowed.has(chatId)) return jsonResponse({ ok: true });

      ctx.waitUntil(
        (async () => {
          await tgCall(ctx.env, 'answerCallbackQuery', { callback_query_id: cb.id });
          await handleCommand(ctx.env, ctx.db, chatId, cb.data || '', origin);
        })()
      );
      return jsonResponse({ ok: true });
    }

    const msg = update.message;
    if (msg && msg.text) {
      const chatId = String(msg.chat?.id || msg.from?.id || '');
      if (!allowed.has(chatId)) return jsonResponse({ ok: true });

      const text = msg.text.trim();
      ctx.waitUntil(
        (async () => {
          if (text.startsWith('/') && text !== '/cancel') {
            await handleCommand(ctx.env, ctx.db, chatId, text.split(' ')[0].toLowerCase(), origin);
            return;
          }
          const handled = await handleWizardStep(ctx.env, ctx.db, chatId, text, origin);
          if (!handled) {
            await handleCommand(ctx.env, ctx.db, chatId, '/menu', origin);
          }
        })()
      );
    }

    return jsonResponse({ ok: true });
  });
}
