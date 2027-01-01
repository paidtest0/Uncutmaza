import { isValidHttpUrl, sanitizeText, slugify } from './utils.js';

let cachedStreamHmacKey = null;

const SEO_KEYWORD_TAGS = [
  'hindi', 'ullu', 'primeshots', 'altbalaji', 'nuefliks', 'kooku', 'moodx', 'hothit',
  'voovi', 'desi', 'uncut', 'webseries', 'romantic', 'drama', 'bhabhi', 'aunty',
  'indian', 'south', 'tamil', 'telugu', 'bengali', 'bhojpuri', 'full', 'episodes', 'hd',
];

const OTT_PATTERNS = [
  { name: 'Ullu', rx: /\bullu\b/i },
  { name: 'PrimeShots', rx: /\bprime\s*shots?\b/i },
  { name: 'AltBalaji', rx: /\balt\s*balaji\b|\baltt\b/i },
  { name: 'Nuefliks', rx: /\bnuefliks\b/i },
  { name: 'Kooku', rx: /\bkooku\b/i },
  { name: 'MoodX', rx: /\bmood\s*x\b/i },
  { name: 'HotHit', rx: /\bhot\s*hit\b/i },
  { name: 'Voovi', rx: /\bvoovi\b/i },
  { name: 'Rabbit', rx: /\brabbit\b/i },
  { name: 'Fliz', rx: /\bfliz\b|\bflizmovies\b/i },
  { name: 'Besharams', rx: /\bbesharams?\b/i },
  { name: 'Hunter', rx: /\bhunters?\b/i },
];

function cleanXmlText(str) {
  if (!str) return '';
  let s = String(str).trim();
  if (s.startsWith('<![CDATA[')) {
    s = s.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1');
  }
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&amp;|&#038;|&#38;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&#8216;/g, '‘')
    .replace(/&#8217;/g, '’');
}

function extractXmlTag(block, tagName) {
  const lowerBlock = block.toLowerCase();
  const openPrefix = `<${tagName.toLowerCase()}`;
  let searchFrom = 0;
  while (true) {
    const startIdx = lowerBlock.indexOf(openPrefix, searchFrom);
    if (startIdx === -1) return '';
    const nextChar = lowerBlock[startIdx + openPrefix.length];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n' && nextChar !== '\r') {
      searchFrom = startIdx + openPrefix.length;
      continue;
    }
    const closeBracket = block.indexOf('>', startIdx);
    if (closeBracket === -1 || block[closeBracket - 1] === '/') return '';
    const endTag = `</${tagName.toLowerCase()}>`;
    const endIdx = lowerBlock.indexOf(endTag, closeBracket + 1);
    if (endIdx === -1) return '';
    return cleanXmlText(block.slice(closeBracket + 1, endIdx));
  }
}

function extractAllXmlTags(block, tagName, maxCount = 8) {
  const results = [];
  const lowerBlock = block.toLowerCase();
  const openPrefix = `<${tagName.toLowerCase()}`;
  let searchFrom = 0;
  while (results.length < maxCount) {
    const startIdx = lowerBlock.indexOf(openPrefix, searchFrom);
    if (startIdx === -1) break;
    const nextChar = lowerBlock[startIdx + openPrefix.length];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n' && nextChar !== '\r') {
      searchFrom = startIdx + openPrefix.length;
      continue;
    }
    const closeBracket = block.indexOf('>', startIdx);
    if (closeBracket === -1) break;
    const endTag = `</${tagName.toLowerCase()}>`;
    const endIdx = lowerBlock.indexOf(endTag, closeBracket + 1);
    if (endIdx === -1) break;
    const val = cleanXmlText(block.slice(closeBracket + 1, endIdx));
    if (val) results.push(val);
    searchFrom = endIdx + endTag.length;
  }
  return results;
}

function extractXmlAttr(block, tagName, attrName) {
  const rx = new RegExp(`<${tagName}[^>]+${attrName}=["']([^"']+)["']`, 'i');
  const m = block.match(rx);
  return m && m[1] ? cleanXmlText(m[1]) : '';
}

function parseSafeDateMs(rawDate) {
  if (!rawDate) return 0;
  const ms = Date.parse(String(rawDate).trim());
  if (!Number.isFinite(ms)) return 0;
  const minMs = Date.UTC(2010, 0, 1);
  const maxMs = Date.now() + 86400_000;
  if (ms < minMs || ms > maxMs) return 0;
  return ms;
}

function parseDurationSeconds(raw) {
  if (!raw) return 0;
  const str = String(raw).trim();
  if (/^\d+$/.test(str)) {
    return Math.max(0, Math.min(36000, Number.parseInt(str, 10) || 0));
  }
  const iso = str.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (iso) {
    const h = Number.parseInt(iso[1] || '0', 10) || 0;
    const m = Number.parseInt(iso[2] || '0', 10) || 0;
    const s = Number.parseInt(iso[3] || '0', 10) || 0;
    return h * 3600 + m * 60 + s;
  }
  const colon = str.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (colon) {
    const h = Number.parseInt(colon[1] || '0', 10) || 0;
    const m = Number.parseInt(colon[2] || '0', 10) || 0;
    const s = Number.parseInt(colon[3] || '0', 10) || 0;
    return h * 3600 + m * 60 + s;
  }
  return 0;
}

function slugToTitle(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname.replace(/^\/+|\/+$/g, '');
    const last = pathname.split('/').pop() || 'Web Series';
    return decodeURIComponent(last)
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return 'Web Series';
  }
}

function cleanCategoryCandidate(raw) {
  const cleaned = sanitizeText(cleanXmlText(raw), 60);
  if (!cleaned || cleaned.length < 2) return '';
  const lower = cleaned.toLowerCase();
  if (['uncategorized', 'none', 'home', 'all', 'video', 'videos', 'general', 'category', 'uncategorised'].includes(lower)) {
    return '';
  }
  return cleaned;
}

function extractCategoryFromUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    const m = pathname.match(/\/category\/([^/]+)/i);
    if (m && m[1]) {
      const name = decodeURIComponent(m[1]).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return cleanCategoryCandidate(name);
    }
  } catch {}
  return '';
}

function detectOttNetwork(title, desc, catName, loc, defaultOtt = '') {
  const hay = `${title} ${desc} ${catName} ${loc}`;
  for (const p of OTT_PATTERNS) {
    if (p.rx.test(hay)) return p.name;
  }
  return defaultOtt || 'Hindi Web Series';
}

function isNonPostSitemapUrl(urlStr) {
  const lower = String(urlStr || '').toLowerCase();
  return /(?:page|photos_tag|category|post_tag|tag|author|actors|vid_actor|vid_director|vid_playlist|product_cat|elementor)-?sitemap/i.test(
    lower
  );
}

function buildAutoTags(title, catName, ottName, explicitTags = []) {
  const map = new Map();
  const addTag = (raw) => {
    const clean = sanitizeText(cleanXmlText(raw), 36);
    if (!clean || clean.length < 2) return;
    const lower = clean.toLowerCase();
    if (/leaked|hidden[\s_-]?cam|underage|minor|rape|forced/i.test(lower)) return;
    const sl = slugify(clean, false);
    if (sl && !map.has(sl) && map.size < 7) {
      map.set(sl, { name: clean.replace(/\b\w/g, (c) => c.toUpperCase()), slug: sl });
    }
  };

  for (const t of explicitTags) addTag(t);
  if (ottName) addTag(ottName);
  if (catName) addTag(catName);

  const lowerTitle = String(title || '').toLowerCase();
  for (const kw of SEO_KEYWORD_TAGS) {
    if (lowerTitle.includes(kw)) addTag(kw);
  }
  if (map.size < 2) addTag('Uncut Web Series');
  return Array.from(map.values());
}

function buildSeoDescription(title, rawDesc, catName, ottName, epCount, tags) {
  const cleaned = sanitizeText(cleanXmlText(rawDesc), 500);
  const isGeneric =
    !cleaned ||
    cleaned.length < 45 ||
    /streaming free anytime|enjoy thousands of|xxx scenes for endless/i.test(cleaned);

  if (!isGeneric) return cleaned;

  const studio = ottName || catName || 'Uncut Web Series';
  const epLabel = epCount > 1 ? `all ${epCount} episodes` : 'full episode';
  const tagText = tags.length ? tags.map((t) => t.name).slice(0, 4).join(', ') : 'HD Web Series';
  return `Watch and download ${title} (${studio}) ${epLabel} in one place free in HD on UncutMoza. Stream ${tagText} with zero sign-up and fast mobile playback.`;
}

function normalizeUrl(raw, baseUrl = '') {
  if (!raw) return '';
  let s = String(raw)
    .trim()
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;|&#038;|&#38;/g, '&');
  if (s.startsWith('//')) s = `https:${s}`;
  if (baseUrl) {
    try {
      return new URL(s, baseUrl).href;
    } catch {
      return s;
    }
  }
  return s;
}

function isLikelyStreamOrEmbed(urlStr) {
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) return false;
  if (/googletagmanager\.com|google-analytics\.com|doubleclick\.net|facebook\.com\/plugins|platform\.twitter|histats\.com/i.test(urlStr)) {
    return false;
  }
  if (/\.(?:jpg|jpeg|png|webp|gif|svg|css|js|ico|woff2?|ttf)(?:[?#]|$)/i.test(urlStr)) return false;
  if (/\.(?:mp4|m3u8|webm|mov|m4v|ts)(?:[?#]|$)/i.test(urlStr)) return true;
  if (/\/(?:e|embed|embed-|stream|video|media|play|player|hls|dl|v)\//i.test(urlStr)) return true;
  if (/streamta|streamtape|dood|filemoon|vidhide|streamwish|mixdrop|voe\.sx|upstream|lulustream|mediadelivery|abyss\.to/i.test(urlStr)) {
    return true;
  }
  return false;
}

function isLikelyGoodThumbUrl(urlStr) {
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) return false;
  const lower = urlStr.toLowerCase();
  if (lower.startsWith('data:') || lower.includes('.svg') || lower.includes('gravatar.com')) return false;
  if (/flamingtext|site-icon|brand-logo|header-logo|custom-logo|wp-content\/themes\//i.test(lower)) return false;
  if (/(?:^|[/_-])(logo|favicon|icon|avatar|spinner|loader|blank|pixel|1x1|placeholder|banner|badge)(?:[._-]|$)/i.test(lower)) {
    return false;
  }
  return true;
}

function pickLargestFromSrcset(srcsetStr, baseUrl) {
  if (!srcsetStr) return '';
  let bestUrl = '';
  let bestWidth = -1;
  for (const entry of srcsetStr.split(',')) {
    const parts = entry.trim().split(/\s+/);
    if (!parts[0]) continue;
    const widthVal = parts[1] && parts[1].endsWith('w') ? Number.parseInt(parts[1], 10) : 0;
    const abs = normalizeUrl(parts[0], baseUrl);
    if (isLikelyGoodThumbUrl(abs) && widthVal >= bestWidth) {
      bestWidth = widthVal;
      bestUrl = abs;
    }
  }
  return bestUrl;
}

function extractThumbFromHtml(normHtml, baseUrl) {
  const bodyHtml = normHtml
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ');

  const videoSpecificPatterns = [
    /(?:data-poster|poster)\s*=\s*["']([^"']+)["']/gi,
    /"thumbnailUrl"\s*:\s*(?:\[\s*)?["']([^"']+)["']/gi,
    /(?:image|poster|thumb|thumbnail|preview|cover)\s*[:=]\s*["']([^"']+\.(?:jpg|jpeg|webp|avif|png)(?:\?[^"']*)?)["']/gi,
  ];

  for (const rx of videoSpecificPatterns) {
    let m;
    while ((m = rx.exec(bodyHtml)) !== null) {
      const candidate = normalizeUrl(m[1], baseUrl);
      if (isLikelyGoodThumbUrl(candidate)) return candidate;
    }
  }

  const metaPatterns = [
    /<meta[^>]+(?:property|name|itemprop)=["'](?:og:image(?::secure_url|:url)?|twitter:image(?::src)?|thumbnailUrl|thumbnail)["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["'](?:og:image(?::secure_url|:url)?|twitter:image(?::src)?|thumbnailUrl|thumbnail)["']/gi,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/gi,
  ];

  for (const rx of metaPatterns) {
    let m;
    while ((m = rx.exec(normHtml)) !== null) {
      const candidate = normalizeUrl(m[1], baseUrl);
      if (isLikelyGoodThumbUrl(candidate)) return candidate;
    }
  }

  const featSrcsetRx = /<img[^>]+class=["'][^"']*(?:wp-post-image|post-thumbnail|video-thumb|thumb-img|featured)[^"']*["'][^>]+(?:data-srcset|srcset)=["']([^"']+)["']/i;
  const featSrcsetMatch = bodyHtml.match(featSrcsetRx);
  if (featSrcsetMatch && featSrcsetMatch[1]) {
    const best = pickLargestFromSrcset(featSrcsetMatch[1], baseUrl);
    if (best) return best;
  }

  const featImgRx = /<img[^>]+class=["'][^"']*(?:wp-post-image|post-thumbnail|video-thumb|thumb-img|featured)[^"']*["'][^>]+(?:data-full-src|data-src|data-lazy-src|data-original|data-litespeed-src|src)=["']([^"']+)["']/gi;
  let fm;
  while ((fm = featImgRx.exec(bodyHtml)) !== null) {
    const candidate = normalizeUrl(fm[1], baseUrl);
    if (isLikelyGoodThumbUrl(candidate)) return candidate;
  }

  const wpDatedRx = /(?:https?:)?\/\/[^"'\s<>\\)]+\/wp-content\/uploads\/\d{4}\/\d{2}\/[^"'\s<>\\)]+\.(?:jpg|jpeg|webp|avif|png)(?:\?[^"'\s<>\\)]*)?/gi;
  let wpMatch;
  while ((wpMatch = wpDatedRx.exec(bodyHtml)) !== null) {
    const candidate = normalizeUrl(wpMatch[0], baseUrl);
    if (isLikelyGoodThumbUrl(candidate)) return candidate;
  }

  const imgJpgRx = /<img[^>]+(?:data-full-src|data-src|data-lazy-src|data-original|data-litespeed-src|src)=["']([^"']+\.(?:jpg|jpeg|webp|avif)(?:\?[^"']*)?)["']/gi;
  let imgMatch;
  while ((imgMatch = imgJpgRx.exec(bodyHtml)) !== null) {
    const candidate = normalizeUrl(imgMatch[1], baseUrl);
    if (isLikelyGoodThumbUrl(candidate)) return candidate;
  }

  return '';
}

export function isHlsStreamUrl(urlStr) {
  return /\.m3u8(?:[?#]|$)/i.test(String(urlStr || ''));
}

export function extractSeriesFromHtml(html, baseUrl = '') {
  if (!html) {
    return { streamUrl: '', streams: [], downloadUrl: '', thumbUrl: '', title: '', description: '', categoryName: '', tags: [], durationSeconds: 0 };
  }
  const normHtml = html
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;|&#038;|&#38;/g, '&');

  const streamPatterns = [
    /https?:\/\/[^"'\s<>\\)]+\.m3u8(?:\?[^"'\s<>\\)]*)?/gi,
    /https?:\/\/[^"'\s<>\\)]+\.mp4(?:\?[^"'\s<>\\)]*)?/gi,
    /https?:\/\/[^"'\s<>\\)]+\.webm(?:\?[^"'\s<>\\)]*)?/gi,
    /"contentUrl"\s*:\s*["']([^"']+)["']/gi,
    /"embedUrl"\s*:\s*["']([^"']+)["']/gi,
    /(?:file|video_url|hls|mp4|stream_url)\s*:\s*["']([^"']+)["']/gi,
    /<source[^>]+(?:src|data-src|data-lazy-src|data-litespeed-src)=["']([^"']+)["']/gi,
    /<video[^>]+(?:src|data-src|data-lazy-src|data-mp4|data-video)=["']([^"']+)["']/gi,
    /<meta[^>]+(?:property|name)=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']+)["']/gi,
    /<iframe[^>]+(?:src|data-src|data-lazy-src|data-litespeed-src)=["']([^"']+)["']/gi,
  ];

  const streamSet = new Set();
  for (const rx of streamPatterns) {
    let m;
    while ((m = rx.exec(normHtml)) !== null) {
      const candidate = normalizeUrl(m[1] || m[0], baseUrl);
      if (isLikelyStreamOrEmbed(candidate) && !streamSet.has(candidate)) {
        streamSet.add(candidate);
        if (streamSet.size >= 15) break;
      }
    }
    if (streamSet.size >= 15) break;
  }

  const streams = Array.from(streamSet);
  const streamUrl = streams[0] || '';
  const downloadUrl = streams.find((u) => /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(u)) || '';
  const thumbUrl = extractThumbFromHtml(normHtml, baseUrl);

  const durMatch =
    normHtml.match(/"duration"\s*:\s*["']([^"']+)["']/i) ||
    normHtml.match(/<meta[^>]+(?:property|itemprop)=["'](?:video:)?duration["'][^>]+content=["']([^"']+)["']/i) ||
    normHtml.match(/data-duration=["']([^"']+)["']/i);
  const durationSeconds = durMatch ? parseDurationSeconds(durMatch[1]) : 0;

  const titleMatch =
    normHtml.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    normHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i) ||
    normHtml.match(/<h1[^>]*>([^<]+)<\/h1>/i) ||
    normHtml.match(/<title[^>]*>([^<]+)<\/title>/i);

  const descMatch =
    normHtml.match(/<meta[^>]+(?:property|name)=["'](?:og:)?description["'][^>]+content=["']([^"']+)["']/i) ||
    normHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:)?description["']/i);

  const catPatterns = [
    /<meta[^>]+property=["']article:section["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:section["']/i,
    /<meta[^>]+name=["']category["'][^>]+content=["']([^"']+)["']/i,
    /"articleSection"\s*:\s*"([^"]+)"/i,
    /<a[^>]+rel=["'][^"']*category[^"']*["'][^>]*>([^<]+)<\/a>/i,
    /<a[^>]+href=["'][^"']*\/category\/[^"']+["'][^>]*>([^<]+)<\/a>/i,
  ];

  let categoryName = '';
  for (const rx of catPatterns) {
    const m = normHtml.match(rx);
    if (m && m[1]) {
      const candidate = cleanCategoryCandidate(m[1]);
      if (candidate) {
        categoryName = candidate;
        break;
      }
    }
  }
  if (!categoryName) categoryName = extractCategoryFromUrl(baseUrl);

  const tags = [];
  const tagMatches = normHtml.matchAll(/<meta[^>]+property=["']article:tag["'][^>]+content=["']([^"']+)["']/gi);
  for (const tm of tagMatches) {
    if (tm[1]) tags.push(tm[1]);
    if (tags.length >= 6) break;
  }

  return {
    streamUrl,
    streams,
    downloadUrl,
    thumbUrl,
    title: titleMatch ? cleanXmlText(titleMatch[1]) : '',
    description: descMatch ? cleanXmlText(descMatch[1]) : '',
    categoryName,
    tags,
    durationSeconds,
  };
}

async function fetchTextLimited(url, maxBytes = 1500000, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let referer = '';
  try {
    referer = `${new URL(url).origin}/`;
  } catch {}
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/xml, application/rss+xml, text/xml, text/html, */*',
        ...(referer ? { Referer: referer } : {}),
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) return await res.text();

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let result = '';
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      result += decoder.decode(value, { stream: true });
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    result += decoder.decode();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveFreshSeriesFromLoc(loc, db, existingItem = null) {
  if (!isValidHttpUrl(loc)) return null;
  try {
    const html = await fetchTextLimited(loc, 260000, 8000);
    const extracted = extractSeriesFromHtml(html, loc);
    if (!extracted.streamUrl && !extracted.thumbUrl) return null;

    if (db && existingItem?.id) {
      const updates = {};
      if (extracted.streamUrl && !existingItem.streaming_url) updates.streaming_url = extracted.streamUrl;
      if (extracted.streams.length > 1 && (!Array.isArray(existingItem.episodes) || existingItem.episodes.length <= 1)) {
        updates.episodes = extracted.streams.map((sUrl, i) => ({
          label: `Episode ${i + 1}`,
          streaming_url: sUrl,
          download_url: /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(sUrl) ? sUrl : '',
        }));
      }
      const missingThumb =
        !existingItem.thumbnail_url ||
        existingItem.thumbnail_url.includes('og-cover.svg') ||
        existingItem.thumbnail_url.toLowerCase().includes('flamingtext');
      if (extracted.thumbUrl && missingThumb) updates.thumbnail_url = extracted.thumbUrl;
      if (extracted.durationSeconds > 0 && !existingItem.duration_seconds) updates.duration_seconds = extracted.durationSeconds;
      if (Object.keys(updates).length > 0) {
        await db.update('series', { id: `eq.${existingItem.id}` }, updates);
      }
    }
    return extracted;
  } catch {
    return null;
  }
}

export async function handleThumbProxy(request, ctx) {
  const url = new URL(request.url);
  const target = (url.searchParams.get('u') || '').trim();
  const refParam = (url.searchParams.get('r') || '').trim();

  if (!isValidHttpUrl(target)) {
    return new Response('Bad image URL', { status: 400 });
  }

  const cacheKey = new Request(url.toString(), { method: 'GET' });
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
  } catch {}

  const referers = [];
  if (isValidHttpUrl(refParam)) referers.push(`${new URL(refParam).origin}/`);
  try {
    referers.push(`${new URL(target).origin}/`);
  } catch {}
  referers.push('');

  for (const ref of referers) {
    try {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      };
      if (ref) headers.Referer = ref;

      const upstream = await fetch(target, { headers, redirect: 'follow', signal: AbortSignal.timeout(7500) });
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      const isOctetImage = ct.includes('octet-stream') && /\.(jpg|jpeg|png|webp|avif|gif)(\?|$)/i.test(target);
      if (upstream.ok && (ct.startsWith('image/') || isOctetImage)) {
        const resHeaders = new Headers();
        resHeaders.set('Content-Type', ct.startsWith('image/') ? ct : 'image/jpeg');
        resHeaders.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
        const response = new Response(upstream.body, { status: 200, headers: resHeaders });
        ctx.waitUntil(caches.default.put(cacheKey, response.clone()).catch(() => {}));
        return response;
      }
      await upstream.body?.cancel().catch(() => {});
    } catch {}
  }

  return new Response('Image unavailable', { status: 404 });
}

async function getStreamHmacKey(env) {
  if (cachedStreamHmacKey) return cachedStreamHmacKey;
  const raw = env.CRON_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || 'um-stream-key';
  cachedStreamHmacKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  return cachedStreamHmacKey;
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64) {
  const pad = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export async function signStreamToken(env, { url, sourceUrl = '', seriesId = '' }) {
  const payload = {
    u: url,
    l: sourceUrl,
    v: seriesId,
    exp: Date.now() + 3 * 60 * 60 * 1000,
  };
  const b64 = toBase64Url(JSON.stringify(payload));
  const key = await getStreamHmacKey(env);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(b64));
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${b64}.${sigHex}`;
}

async function verifyStreamToken(env, token) {
  if (!token || !token.includes('.')) return null;
  const [b64, sigHex] = token.split('.');
  if (!b64 || !sigHex || sigHex.length !== 64) return null;
  try {
    const key = await getStreamHmacKey(env);
    const sigBytes = new Uint8Array(sigHex.match(/.{2}/g).map((h) => Number.parseInt(h, 16)));
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(b64));
    if (!ok) return null;
    const payload = JSON.parse(fromBase64Url(b64));
    if (!payload?.u || (payload.exp && Date.now() > payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

function buildRefererList(targetUrl, sourceUrl = '') {
  const list = [];
  const push = (val) => {
    if (val !== undefined && !list.includes(val)) list.push(val);
  };
  try {
    if (sourceUrl) push(`${new URL(sourceUrl).origin}/`);
  } catch {}
  try {
    push(`${new URL(targetUrl).origin}/`);
  } catch {}
  push('');
  return list;
}

function isHtmlResp(res) {
  const ct = (res?.headers?.get('content-type') || '').toLowerCase();
  return ct.includes('text/html') || ct.includes('application/xhtml');
}

async function fetchMediaWithReferers(targetUrl, sourceUrl, request) {
  const referers = buildRefererList(targetUrl, sourceUrl);
  const range = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  let lastRes = null;

  for (const ref of referers) {
    try {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      };
      if (ref) headers.Referer = ref;
      if (range) headers.Range = range;
      if (ifRange) headers['If-Range'] = ifRange;

      const upstream = await fetch(targetUrl, { headers, redirect: 'follow' });
      if (upstream.ok && !isHtmlResp(upstream)) {
        return upstream;
      }
      lastRes = upstream;
      const retryable = upstream.status === 401 || upstream.status === 403 || isHtmlResp(upstream);
      if (!retryable) return upstream;
      await upstream.body?.cancel().catch(() => {});
    } catch {}
  }
  return lastRes;
}

async function rewriteHlsPlaylist(text, baseUrl, sourceUrl, seriesId, env) {
  const lines = text.split(/\r?\n/);
  const out = await Promise.all(
    lines.map(async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        const matches = [...trimmed.matchAll(/URI=(["'])([^"']+)\1/g)];
        if (!matches.length) return line;
        let updated = line;
        for (const m of matches) {
          const abs = normalizeUrl(m[2], baseUrl);
          if (abs) {
            const tok = await signStreamToken(env, { url: abs, sourceUrl, seriesId });
            updated = updated.replace(m[0], `URI="/api/media/stream?k=${encodeURIComponent(tok)}"`);
          }
        }
        return updated;
      }
      const abs = normalizeUrl(trimmed, baseUrl);
      if (!abs) return line;
      const tok = await signStreamToken(env, { url: abs, sourceUrl, seriesId });
      return `/api/media/stream?k=${encodeURIComponent(tok)}`;
    })
  );
  return out.join('\n');
}

export async function handleSignedStreamProxy(request, ctx) {
  const url = new URL(request.url);
  const token = url.searchParams.get('k') || '';
  const payload = await verifyStreamToken(ctx.env, token);
  if (!payload) {
    return new Response('Forbidden', { status: 403 });
  }

  let target = normalizeUrl(payload.u);
  const sourceUrl = payload.l || '';

  try {
    let upstream = await fetchMediaWithReferers(target, sourceUrl, request);

    if ((!upstream || !upstream.ok || isHtmlResp(upstream)) && sourceUrl) {
      const resolved = await resolveFreshSeriesFromLoc(sourceUrl, ctx.db, payload.v ? { id: payload.v } : null);
      if (resolved?.streamUrl && resolved.streamUrl !== target) {
        await upstream?.body?.cancel().catch(() => {});
        target = resolved.streamUrl;
        upstream = await fetchMediaWithReferers(target, sourceUrl, request);
      }
    }

    if (!upstream || !upstream.ok || isHtmlResp(upstream)) {
      const st = upstream && !upstream.ok ? upstream.status : 502;
      await upstream?.body?.cancel().catch(() => {});
      return new Response('Stream unavailable', { status: st });
    }

    const ct = (upstream.headers.get('content-type') || '').toLowerCase();
    if (isHlsStreamUrl(target) || isHlsStreamUrl(upstream.url || '') || ct.includes('mpegurl')) {
      const text = await upstream.text();
      const rewritten = await rewriteHlsPlaylist(text, upstream.url || target, sourceUrl, payload.v || '', ctx.env);
      return new Response(rewritten, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
        },
      });
    }

    const resHeaders = new Headers();
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const val = upstream.headers.get(h);
      if (val) resHeaders.set(h, val);
    }

    const resCt = (resHeaders.get('content-type') || '').toLowerCase();
    if (!resCt || resCt.includes('octet-stream') || resCt.startsWith('text/plain')) {
      if (/\.webm(?:[?#]|$)/i.test(target)) resHeaders.set('content-type', 'video/webm');
      else if (/\.ts(?:[?#]|$)/i.test(target)) resHeaders.set('content-type', 'video/mp2t');
      else resHeaders.set('content-type', 'video/mp4');
    }

    if (!resHeaders.has('accept-ranges')) resHeaders.set('accept-ranges', 'bytes');
    resHeaders.set('Content-Disposition', 'inline');
    resHeaders.set('Cache-Control', 'private, max-age=3600');

    return new Response(upstream.body, {
      status: upstream.status,
      headers: resHeaders,
    });
  } catch {
    return new Response('Stream unavailable', { status: 502 });
  }
}

function findMatchingExistingCategory(categoriesList, title, desc, loc) {
  const hay = `${title} ${desc} ${loc}`.toLowerCase();
  for (const cat of categoriesList) {
    const tokens = `${cat.name} ${cat.slug}`
      .toLowerCase()
      .split(/[\s\-_]+/)
      .filter((w) => w.length >= 3);
    if (tokens.some((tok) => hay.includes(tok))) {
      return cat;
    }
  }
  return null;
}

async function resolveOrCreateCategory(db, categoryCache, categoriesList, rawCatName, title, desc, loc, fallbackCatId) {
  const cleanName = cleanCategoryCandidate(rawCatName);
  if (cleanName) {
    const catSlug = slugify(cleanName, false);
    if (catSlug) {
      if (categoryCache.bySlug.has(catSlug)) return categoryCache.bySlug.get(catSlug);
      const lowerName = cleanName.toLowerCase();
      if (categoryCache.byName.has(lowerName)) return categoryCache.byName.get(lowerName);

      const isOtt = OTT_PATTERNS.some((p) => p.rx.test(cleanName));
      const { data: createdRows } = await db.upsert(
        'categories',
        { name: cleanName, slug: catSlug, is_active: true, is_ott_network: isOtt },
        'slug'
      );

      const created = Array.isArray(createdRows) ? createdRows[0] : createdRows;
      if (created?.id) {
        categoryCache.bySlug.set(created.slug, created);
        categoryCache.byName.set(created.name.toLowerCase(), created);
        categoriesList.push(created);
        return created;
      }
    }
  }

  const matched = findMatchingExistingCategory(categoriesList, title, desc, loc);
  if (matched) return matched;

  if (fallbackCatId) {
    const fb = categoriesList.find((c) => c.id === fallbackCatId);
    if (fb) return fb;
  }
  return categoriesList[0] || null;
}

async function batchAttachTags(db, pendingTagLinks) {
  if (!pendingTagLinks.length) return;
  const uniqueTags = new Map();
  for (const item of pendingTagLinks) {
    for (const t of item.tags) {
      if (!uniqueTags.has(t.slug)) uniqueTags.set(t.slug, t);
    }
  }
  const tagPayloads = Array.from(uniqueTags.values());
  if (!tagPayloads.length) return;

  await db.upsert('tags', tagPayloads, 'slug');
  const slugs = tagPayloads.map((t) => t.slug);
  const { data: tagRows } = await db.select('tags', {
    filters: { slug: `in.(${slugs.join(',')})` },
  });
  const slugToId = new Map((tagRows || []).map((r) => [r.slug, r.id]));

  const joinRows = [];
  for (const item of pendingTagLinks) {
    for (const t of item.tags) {
      const tid = slugToId.get(t.slug);
      if (tid) joinRows.push({ series_id: item.seriesId, tag_id: tid });
    }
  }
  if (joinRows.length) {
    await db.upsert('series_tags', joinRows, 'series_id,tag_id');
  }
}

async function fetchAllExistingSourceUrls(db) {
  const existingSet = new Set();
  for (let page = 0; page < 10; page += 1) {
    const { data } = await db.select('series', {
      select: 'source_url',
      filters: { source_url: 'not.is.null' },
      order: 'created_at.desc',
      limit: 1000,
      offset: page * 1000,
    });
    if (!data || data.length === 0) break;
    for (const row of data) {
      if (row.source_url) existingSet.add(row.source_url);
    }
    if (data.length < 1000) break;
  }
  return existingSet;
}

async function repairMissingThumbnails(db, maxRepairs = 3) {
  const { data: brokenRows } = await db.select('series', {
    select: 'id,source_url,thumbnail_url,streaming_url',
    filters: { source_url: 'not.is.null' },
    or: '(thumbnail_url.eq./assets/images/og-cover.svg,thumbnail_url.ilike.*flamingtext*)',
    order: 'created_at.desc',
    limit: maxRepairs,
  });

  if (!brokenRows || brokenRows.length === 0) return 0;

  let repaired = 0;
  for (const row of brokenRows) {
    try {
      const html = await fetchTextLimited(row.source_url, 260000, 7500);
      const extracted = extractSeriesFromHtml(html, row.source_url);
      if (extracted.thumbUrl && isLikelyGoodThumbUrl(extracted.thumbUrl)) {
        await db.update('series', { id: `eq.${row.id}` }, { thumbnail_url: extracted.thumbUrl });
        repaired += 1;
      } else {
        await db.update('series', { id: `eq.${row.id}` }, { thumbnail_url: '/assets/images/og-cover.svg?checked=1' });
      }
    } catch {}
  }
  return repaired;
}

async function parseFeedOrSitemap(feedUrl, maxItems = 2000) {
  const xml = await fetchTextLimited(feedUrl, 1500000, 12000);
  const lowerXml = xml.toLowerCase();

  if (lowerXml.includes('<sitemapindex')) {
    const childEntries = [];
    let pos = 0;
    while (childEntries.length < 60) {
      const start = lowerXml.indexOf('<sitemap', pos);
      if (start === -1) break;
      const afterTag = lowerXml[start + 8];
      if (afterTag !== '>' && afterTag !== ' ' && afterTag !== '\n' && afterTag !== '\r' && afterTag !== '\t') {
        pos = start + 8;
        continue;
      }
      const end = lowerXml.indexOf('</sitemap>', start);
      if (end === -1) break;
      const block = xml.slice(start, end);
      const loc = extractXmlTag(block, 'loc');
      const lastmod = extractXmlTag(block, 'lastmod');
      if (isValidHttpUrl(loc) && !isNonPostSitemapUrl(loc)) {
        childEntries.push({ loc, lastmodMs: parseSafeDateMs(lastmod) });
      }
      pos = end + 10;
    }
    childEntries.sort((a, b) => {
      if (b.lastmodMs !== a.lastmodMs) return b.lastmodMs - a.lastmodMs;
      const score = (u) => (/series|video|post/i.test(u) ? 0 : 1);
      return score(a.loc) - score(b.loc);
    });
    return { isIndex: true, childUrls: childEntries.map((e) => e.loc), items: [] };
  }

  if (lowerXml.includes('<rss') || lowerXml.includes('<feed')) {
    const items = [];
    const tag = lowerXml.includes('<item') ? 'item' : 'entry';
    let pos = 0;
    while (items.length < maxItems) {
      const start = lowerXml.indexOf(`<${tag}`, pos);
      if (start === -1) break;
      const end = lowerXml.indexOf(`</${tag}>`, start);
      if (end === -1) break;
      const block = xml.slice(start, end);
      const loc = extractXmlTag(block, 'link') || extractXmlAttr(block, 'link', 'href') || extractXmlTag(block, 'guid');
      const rawStream =
        extractXmlAttr(block, 'media:content', 'url') ||
        extractXmlAttr(block, 'enclosure', 'url') ||
        extractXmlTag(block, 'video:content_loc');
      const rawThumb =
        extractXmlAttr(block, 'media:thumbnail', 'url') ||
        extractXmlTag(block, 'video:thumbnail_loc');
      const title = extractXmlTag(block, 'title') || (loc ? slugToTitle(loc) : '');
      const desc = extractXmlTag(block, 'description') || extractXmlTag(block, 'summary') || '';
      const cat = cleanCategoryCandidate(extractXmlTag(block, 'category')) || extractCategoryFromUrl(loc);
      const pubMs = parseSafeDateMs(extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'updated'));
      const normThumb = normalizeUrl(rawThumb, loc);
      if (isValidHttpUrl(loc)) {
        items.push({
          loc,
          title: sanitizeText(title || 'Untitled Web Series', 180),
          desc: sanitizeText(desc, 2500),
          thumbUrl: isLikelyGoodThumbUrl(normThumb) ? normThumb : '',
          streamUrl: isLikelyStreamOrEmbed(normalizeUrl(rawStream, loc)) ? normalizeUrl(rawStream, loc) : '',
          duration: 0,
          categoryName: cat,
          tags: extractAllXmlTags(block, 'category'),
          publishedMs: pubMs,
          sitemapUrl: feedUrl,
        });
      }
      pos = end + tag.length + 3;
    }
    items.sort((a, b) => b.publishedMs - a.publishedMs);
    return { isIndex: false, childUrls: [], items };
  }

  const items = [];
  let pos = 0;
  while (items.length < maxItems) {
    const start = lowerXml.indexOf('<url', pos);
    if (start === -1) break;
    const afterTag = lowerXml[start + 4];
    if (afterTag !== '>' && afterTag !== ' ' && afterTag !== '\n' && afterTag !== '\r' && afterTag !== '\t') {
      pos = start + 4;
      continue;
    }
    const end = lowerXml.indexOf('</url>', start);
    if (end === -1) break;

    const block = xml.slice(start, end);
    const loc = extractXmlTag(block, 'loc');
    const rawStream =
      extractXmlTag(block, 'video:content_loc') ||
      extractXmlTag(block, 'video:player_loc') ||
      extractXmlAttr(block, 'media:content', 'url');
    const streamUrl = normalizeUrl(rawStream, loc);
    const rawThumb =
      extractXmlTag(block, 'video:thumbnail_loc') ||
      extractXmlTag(block, 'image:loc') ||
      extractXmlAttr(block, 'media:thumbnail', 'url');
    const normThumb = normalizeUrl(rawThumb, loc);
    const title = extractXmlTag(block, 'video:title') || (loc ? slugToTitle(loc) : '');
    const desc = extractXmlTag(block, 'video:description') || '';
    const duration = parseDurationSeconds(extractXmlTag(block, 'video:duration'));
    const pubMs = parseSafeDateMs(extractXmlTag(block, 'video:publication_date') || extractXmlTag(block, 'lastmod'));
    const xmlCategory =
      cleanCategoryCandidate(extractXmlTag(block, 'video:category')) ||
      cleanCategoryCandidate(extractXmlTag(block, 'category')) ||
      extractCategoryFromUrl(loc);
    const xmlTags = extractAllXmlTags(block, 'video:tag');

    if (isValidHttpUrl(loc)) {
      items.push({
        loc,
        title: sanitizeText(title || 'Untitled Web Series', 180),
        desc: sanitizeText(desc, 2500),
        thumbUrl: isLikelyGoodThumbUrl(normThumb) ? normThumb : '',
        streamUrl: isLikelyStreamOrEmbed(streamUrl) ? streamUrl : '',
        duration,
        categoryName: xmlCategory,
        tags: xmlTags,
        publishedMs: pubMs,
        sitemapUrl: feedUrl,
      });
    }
    pos = end + 6;
  }

  items.sort((a, b) => b.publishedMs - a.publishedMs);
  return { isIndex: false, childUrls: [], items };
}

export async function debugTestSitemap(arg1, arg2) {
  const targetUrl = typeof arg1 === 'string' ? arg1 : typeof arg2 === 'string' ? arg2 : '';
  if (!isValidHttpUrl(targetUrl)) return { ok: false, error: 'Invalid sitemap URL' };
  try {
    const parsed = await parseFeedOrSitemap(targetUrl, 100);
    return {
      ok: true,
      isIndex: parsed.isIndex,
      childCount: parsed.childUrls.length,
      itemCount: parsed.items.length,
      sample: parsed.items.slice(0, 3),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function purgePublicFeedCache(origin = 'https://uncutmoza.com') {
  const cleanOrigin = String(origin || 'https://uncutmoza.com').replace(/\/+$/, '');
  const urlsToPurge = [
    `${cleanOrigin}/`,
    `${cleanOrigin}/index.html`,
    `${cleanOrigin}/api/public/config`,
    `${cleanOrigin}/api/series?limit=24&page=1&sort=newest`,
    `${cleanOrigin}/api/series?limit=24&page=1&sort=popular`,
    `${cleanOrigin}/api/series?featured=true&limit=8`,
    `${cleanOrigin}/api/categories`,
  ];
  await Promise.all(
    urlsToPurge.map((u) => caches.default.delete(new Request(u, { method: 'GET' })).catch(() => false))
  );
}

export async function runSitemapSync(db, { force = false, origin = '' } = {}) {
  const { data: cfgRow } = await db.selectOne('site_settings', {
    filters: { key: 'eq.sitemap_config' },
  });

  const cfg = cfgRow?.value || {};
  if (!force && cfg.enabled !== true) {
    return { ok: true, skipped: true, reason: 'Sitemap auto-sync is disabled.' };
  }

  if (!force && cfg.last_synced_at) {
    const intervalMins = Math.max(15, Number.parseInt(cfg.sync_interval_minutes || '60', 10) || 60);
    const lastMs = Date.parse(cfg.last_synced_at);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < intervalMins * 60_000 - 45_000) {
      return { ok: true, skipped: true, reason: `Waiting for ${intervalMins}m interval.` };
    }
  }

  let externalFetches = 0;
  const maxExternalFetches = 20;
  const errors = [];
  const rawSources = [];

  if (Array.isArray(cfg.video_sitemaps)) {
    for (const u of cfg.video_sitemaps) {
      if (isValidHttpUrl(u) && !isNonPostSitemapUrl(u)) rawSources.push(u.trim());
    }
  }
  if (isValidHttpUrl(cfg.sitemap_index_url)) {
    const idxUrl = cfg.sitemap_index_url.trim();
    if (!rawSources.includes(idxUrl)) rawSources.unshift(idxUrl);
  }

  if (rawSources.length === 0) {
    return { ok: false, error: 'No valid post/series sitemap URLs configured.' };
  }

  const repairedThumbs = await repairMissingThumbnails(db, 3).catch(() => 0);
  externalFetches += repairedThumbs > 0 ? 3 : 0;

  const sources = [];
  let indexExpansions = 0;
  for (const sUrl of rawSources) {
    if (/sitemap(_index)?\.xml$/i.test(sUrl) && indexExpansions < 3 && externalFetches < 10) {
      indexExpansions += 1;
      externalFetches += 1;
      try {
        const parsed = await parseFeedOrSitemap(sUrl, 2000);
        if (parsed.isIndex && parsed.childUrls.length > 0) {
          for (const ch of parsed.childUrls) {
            if (!sources.includes(ch) && !isNonPostSitemapUrl(ch)) sources.push(ch);
          }
          continue;
        }
      } catch (err) {
        errors.push(`${sUrl}: ${err.message}`);
        continue;
      }
    }
    if (!sources.includes(sUrl)) sources.push(sUrl);
  }

  if (sources.length === 0) {
    return { ok: false, error: errors[0] || 'Could not load any sitemaps.' };
  }

  const maxPerSync = Math.max(1, Math.min(20, Number.parseInt(cfg.max_items_per_sync || '15', 10) || 15));

  const [existingSet, { data: allCategories }] = await Promise.all([
    fetchAllExistingSourceUrls(db),
    db.select('categories', { order: 'sort_order.asc,created_at.asc' }),
  ]);

  const categoriesList = [...(allCategories || [])];
  const categoryCache = {
    bySlug: new Map(categoriesList.map((c) => [c.slug, c])),
    byName: new Map(categoriesList.map((c) => [c.name.toLowerCase(), c])),
  };

  let importedCount = 0;
  const initialCatCount = categoriesList.length;
  const pendingTagLinks = [];

  const startIdx = Number.isFinite(cfg.next_source_index) ? cfg.next_source_index % sources.length : 0;
  let lastScannedIdx = startIdx;

  for (let offset = 0; offset < sources.length; offset += 1) {
    if (importedCount >= maxPerSync || externalFetches >= maxExternalFetches) break;
    const idx = (startIdx + offset) % sources.length;
    lastScannedIdx = idx;
    const smUrl = sources[idx];

    try {
      externalFetches += 1;
      const parsed = await parseFeedOrSitemap(smUrl, 2000);

      if (parsed.isIndex && parsed.childUrls.length > 0) {
        for (const ch of parsed.childUrls) {
          if (!sources.includes(ch) && !isNonPostSitemapUrl(ch)) sources.push(ch);
        }
        continue;
      }

      for (const item of parsed.items) {
        if (importedCount >= maxPerSync || externalFetches >= maxExternalFetches) break;
        if (existingSet.has(item.loc)) continue;

        let finalStream = item.streamUrl;
        let finalStreamsList = item.streamUrl ? [item.streamUrl] : [];
        let finalDownload = '';
        let finalThumb = item.thumbUrl;
        let finalTitle = item.title;
        let finalDesc = item.desc;
        let finalCategory = item.categoryName;
        let finalDuration = item.duration || 0;
        let finalTags = [...(item.tags || [])];

        const needsHtmlForStream = !finalStream || !finalThumb || !finalDesc || !finalDuration;
        const needsHtmlForCat = !finalCategory && !findMatchingExistingCategory(categoriesList, finalTitle, finalDesc, item.loc);

        if (needsHtmlForStream || needsHtmlForCat) {
          if (externalFetches >= maxExternalFetches) break;
          externalFetches += 1;
          try {
            const html = await fetchTextLimited(item.loc, 260000, 8000);
            const resolved = extractSeriesFromHtml(html, item.loc);
            if (!finalStream && resolved.streamUrl) finalStream = resolved.streamUrl;
            if (resolved.streams?.length) finalStreamsList = resolved.streams;
            if (resolved.downloadUrl) finalDownload = resolved.downloadUrl;
            if (!finalThumb && resolved.thumbUrl) finalThumb = resolved.thumbUrl;
            if ((!finalTitle || finalTitle === 'Web Series') && resolved.title) finalTitle = resolved.title;
            if (!finalDesc && resolved.description) finalDesc = resolved.description;
            if (!finalCategory && resolved.categoryName) finalCategory = resolved.categoryName;
            if (!finalDuration && resolved.durationSeconds) finalDuration = resolved.durationSeconds;
            if (resolved.tags?.length) finalTags.push(...resolved.tags);
          } catch {}
        }

        if (!finalStream && finalStreamsList.length === 0) continue;
        if (!finalThumb) finalThumb = '/assets/images/og-cover.svg';

        const ottName = detectOttNetwork(finalTitle, finalDesc, finalCategory, item.loc, cfg.default_ott_network || '');
        const catObj = await resolveOrCreateCategory(
          db,
          categoryCache,
          categoriesList,
          finalCategory || ottName,
          finalTitle,
          finalDesc,
          item.loc,
          cfg.default_category_id || null
        );

        const episodesPayload = finalStreamsList.map((sUrl, epIdx) => ({
          label: finalStreamsList.length > 1 ? `Episode ${epIdx + 1}` : 'Full Episode',
          streaming_url: sUrl,
          download_url: /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(sUrl) ? sUrl : '',
        }));

        const autoTags = buildAutoTags(finalTitle, catObj?.name || finalCategory, ottName, finalTags);
        const seoDescription = buildSeoDescription(finalTitle, finalDesc, catObj?.name || finalCategory, ottName, episodesPayload.length, autoTags);
        const createdAtIso = new Date(Date.now() - importedCount * 1000).toISOString();

        const { data: insertedRows, error: insErr } = await db.insert('series', {
          title: sanitizeText(finalTitle, 180),
          slug: slugify(finalTitle, true),
          description: seoDescription,
          category_id: catObj?.id || null,
          ott_network: ottName,
          language: 'Hindi',
          quality: 'HD',
          thumbnail_url: finalThumb,
          streaming_url: finalStream || episodesPayload[0]?.streaming_url || '',
          download_url: finalDownload,
          duration_seconds: finalDuration,
          episodes: episodesPayload,
          is_published: true,
          source_url: item.loc,
          sitemap_source: smUrl,
          created_at: createdAtIso,
        });

        if (insErr) {
          errors.push(`DB insert: ${insErr.message}`);
        } else if (insertedRows?.[0]?.id) {
          importedCount += 1;
          existingSet.add(item.loc);
          if (autoTags.length) {
            pendingTagLinks.push({ seriesId: insertedRows[0].id, tags: autoTags });
          }
        }
      }
    } catch (err) {
      errors.push(`${smUrl.replace(/^https?:\/\//, '').slice(0, 35)}: ${err.message}`);
    }
  }

  await batchAttachTags(db, pendingTagLinks).catch(() => {});

  if (importedCount > 0 || repairedThumbs > 0) {
    await purgePublicFeedCache(origin || 'https://uncutmoza.com');
  }

  const nextSourceIndex = (lastScannedIdx + 1) % sources.length;
  const newCategoriesCount = categoriesList.length - initialCatCount;
  const errDetail = errors.length ? ` | Errors: ${errors.slice(0, 2).join('; ')}` : '';
  const summary =
    `Imported ${importedCount} web series` +
    (repairedThumbs > 0 ? `, repaired ${repairedThumbs} thumbs` : '') +
    (newCategoriesCount > 0 ? `, +${newCategoriesCount} categories` : '') +
    ` (Total tracked: ${existingSet.size})` +
    errDetail;

  await db.upsert(
    'site_settings',
    {
      key: 'sitemap_config',
      value: {
        ...cfg,
        next_source_index: nextSourceIndex,
        last_synced_at: new Date().toISOString(),
        last_result: summary,
      },
      is_public: false,
    },
    'key'
  );

  return { ok: true, imported: importedCount, repaired_thumbs: repairedThumbs, new_categories: newCategoriesCount, errors, summary };
}
