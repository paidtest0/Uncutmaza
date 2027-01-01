import { Router } from './router.js';
import { createDb } from './database.js';
import { authenticateRequest, getCorsHeaders, withSecurityHeaders } from './security.js';
import { errorResponse, isValidUuid, jsonResponse, sanitizeText } from './utils.js';
import { registerAuthRoutes } from './auth.js';
import { registerSeriesRoutes } from './series.js';
import { registerAdminRoutes } from './admin.js';
import { notifyTelegramAdmins, registerTelegramRoutes } from './telegram.js';
import { runSitemapSync } from './sitemap.js';

const router = new Router();

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatViewsCompact(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(num);
}

function renderSsrSeriesCard(s, idx = 99) {
  const eps = Array.isArray(s.episodes) ? s.episodes : [];
  const epCount = eps.length > 0 ? eps.length : 1;
  const epBadge = epCount > 1 ? `EP 1-${epCount}` : 'Full HD';
  const ottLabel = s.ott_network || s.categories?.name || 'UncutMoza';
  const safeThumb = escapeHtml(s.thumbnail_url || '/assets/images/og-cover.svg');
  let srcOrigin = '';
  if (s.source_url) {
    try { srcOrigin = new URL(s.source_url).origin; } catch {}
  }
  const safeOrigin = escapeHtml(srcOrigin);
  const href = `/watch?v=${encodeURIComponent(s.slug || s.id)}`;
  const eager = idx < 4 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
  const altText = `${s.title} - ${ottLabel} Uncut Web Series | UncutMoza`;

  return `
    <a class="video-card" href="${href}">
      <div class="video-thumb-wrap">
        <img class="video-thumb" src="${safeThumb}" alt="${escapeHtml(altText)}" ${eager} decoding="async" onload="window.__umThumbFit&&window.__umThumbFit(this)" onerror="window.__umThumbErr&&window.__umThumbErr(this,'${safeThumb.replace(/'/g, '%27')}','${safeOrigin.replace(/'/g, '%27')}')" />
        ${s.ott_network ? `<span class="badge badge-ott video-badge-tl">${escapeHtml(s.ott_network)}</span>` : ''}
        <span class="video-badge-br">${escapeHtml(epBadge)}</span>
      </div>
      <div class="video-body">
        <div class="video-title">${escapeHtml(s.title)}</div>
        <div class="video-meta">
          <span>👁 ${formatViewsCompact(s.views_count)}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.categories?.name || ottLabel)}</span>
        </div>
      </div>
    </a>
  `;
}

async function getSeoConfig(db) {
  try {
    const { data } = await db.selectOne('site_settings', { filters: { key: 'eq.seo_config' } });
    return data?.value || {};
  } catch {
    return {};
  }
}

function getVerificationTag(seoCfg, env) {
  const code = sanitizeText(seoCfg?.google_verification || env.GOOGLE_SITE_VERIFICATION || '', 120);
  return code ? `<meta name="google-site-verification" content="${escapeAttr(code)}" />\n` : '';
}

router.get('/api/health', async () =>
  jsonResponse({ ok: true, service: 'uncutmoza-worker', timestamp: new Date().toISOString() })
);

registerAuthRoutes(router);
registerSeriesRoutes(router);
registerAdminRoutes(router);
registerTelegramRoutes(router);

async function handleRobotsTxt(origin) {
  const body =
    `User-agent: *\n` +
    `Allow: /\n` +
    `Disallow: /api/\n` +
    `Disallow: /telegram/\n` +
    `Disallow: /admin\n` +
    `Disallow: /login\n` +
    `Sitemap: ${origin}/sitemap.xml\n`;

  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}

async function fetchPublishedSeriesForSitemap(db) {
  const all = [];
  for (let page = 0; page < 3; page += 1) {
    const { data } = await db.select('series', {
      select: 'id,slug,title,description,ott_network,thumbnail_url,source_url,duration_seconds,updated_at,created_at,categories(name),series_tags(tags(name))',
      filters: { is_published: 'eq.true' },
      order: 'created_at.desc',
      limit: 1000,
      offset: page * 1000,
    });
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < 1000 || all.length >= 2500) break;
  }
  return all;
}

async function handleDynamicSitemap(origin, db) {
  const [seriesList, { data: categories }] = await Promise.all([
    fetchPublishedSeriesForSitemap(db),
    db.select('categories', {
      select: 'slug,updated_at',
      filters: { is_active: 'eq.true' },
      order: 'sort_order.asc',
      limit: 200,
    }),
  ]);

  const staticPages = [
    { path: '/', priority: '1.0', freq: 'hourly' },
    { path: '/videos', priority: '0.9', freq: 'hourly' },
    { path: '/categories', priority: '0.8', freq: 'daily' },
    { path: '/contact', priority: '0.5', freq: 'monthly' },
    { path: '/terms', priority: '0.4', freq: 'monthly' },
    { path: '/privacy', priority: '0.4', freq: 'monthly' },
    { path: '/content-removal', priority: '0.4', freq: 'monthly' },
  ];

  const urlsXml = [];

  for (const p of staticPages) {
    urlsXml.push(
      `  <url>\n` +
        `    <loc>${escapeXml(origin + p.path)}</loc>\n` +
        `    <changefreq>${p.freq}</changefreq>\n` +
        `    <priority>${p.priority}</priority>\n` +
        `  </url>`
    );
  }

  for (const c of categories || []) {
    const lastmod = c.updated_at ? new Date(c.updated_at).toISOString() : '';
    urlsXml.push(
      `  <url>\n` +
        `    <loc>${escapeXml(`${origin}/videos?category=${encodeURIComponent(c.slug)}`)}</loc>\n` +
        (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : '') +
        `    <changefreq>daily</changefreq>\n` +
        `    <priority>0.75</priority>\n` +
        `  </url>`
    );
  }

  for (const s of seriesList) {
    const watchUrl = `${origin}/watch?v=${encodeURIComponent(s.slug || s.id)}`;
    const lastmod = s.updated_at || s.created_at ? new Date(s.updated_at || s.created_at).toISOString() : '';
    const title = escapeXml((s.title || 'UncutMoza Web Series').slice(0, 100));
    const desc = escapeXml((s.description || `Watch ${s.title} all episodes free on UncutMoza.`).slice(0, 300));
    let thumbRaw = s.thumbnail_url || '';
    if (s.source_url && thumbRaw && !thumbRaw.startsWith('/')) {
      try {
        const srcOrig = new URL(s.source_url).origin;
        thumbRaw = `${origin}/api/media/thumb?u=${encodeURIComponent(thumbRaw)}&r=${encodeURIComponent(srcOrig)}`;
      } catch {}
    } else if (thumbRaw.startsWith('/')) {
      thumbRaw = `${origin}${thumbRaw}`;
    }
    const thumb = thumbRaw ? escapeXml(thumbRaw) : '';
    const dur = Number(s.duration_seconds) > 0 ? Number(s.duration_seconds) : 0;
    const catTag = s.categories?.name ? `      <video:category>${escapeXml(s.categories.name)}</video:category>\n` : '';
    const vTags = (s.series_tags || [])
      .map((st) => st.tags?.name)
      .filter(Boolean)
      .slice(0, 5)
      .map((t) => `      <video:tag>${escapeXml(t)}</video:tag>\n`)
      .join('');

    urlsXml.push(
      `  <url>\n` +
        `    <loc>${escapeXml(watchUrl)}</loc>\n` +
        (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : '') +
        `    <changefreq>weekly</changefreq>\n` +
        `    <priority>0.85</priority>\n` +
        (thumb
          ? `    <video:video>\n` +
            `      <video:thumbnail_loc>${thumb}</video:thumbnail_loc>\n` +
            `      <video:title>${title}</video:title>\n` +
            `      <video:description>${desc}</video:description>\n` +
            catTag +
            vTags +
            (dur > 0 ? `      <video:duration>${dur}</video:duration>\n` : '') +
            `      <video:family_friendly>no</video:family_friendly>\n` +
            `    </video:video>\n`
          : '') +
        `  </url>`
    );
  }

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n` +
    `${urlsXml.join('\n')}\n` +
    `</urlset>`;

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800, s-maxage=3600',
    },
  });
}

async function handleSsrHomePage(request, baseOrigin, env) {
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status !== 200 || !(assetRes.headers.get('content-type') || '').includes('text/html')) {
    return assetRes;
  }

  try {
    const db = createDb(env);
    const [{ data: seriesList, count }, seoCfg] = await Promise.all([
      db.select('series', {
        select: 'id,title,slug,ott_network,thumbnail_url,source_url,duration_seconds,views_count,episodes,categories(id,name,slug)',
        filters: { is_published: 'eq.true' },
        order: 'created_at.desc,id.desc',
        limit: 24,
        countExact: true,
      }),
      getSeoConfig(db),
    ]);

    const homeSeo = seoCfg?.pages?.home || {};
    const seoTitle = homeSeo.title || 'UncutMoza — Free Desi XXX Web Series, Ullu & Hot Web Series Online';
    const seoDesc = homeSeo.description || 'Watch and download Desi uncut web series, Ullu web series, PrimeShots, and hot web series all episodes in one place free on UncutMoza.';
    const seoKeywords = homeSeo.keywords || 'UncutMoza, Uncut Web Series, Ullu Web Series, Desi Web Series, Hot Web Series, All Episodes in One Place';

    const cardsHtml = (seriesList || []).map((s, idx) => renderSsrSeriesCard(s, idx)).join('');

    const websiteSchema = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'UncutMoza',
      url: `${baseOrigin}/`,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${baseOrigin}/videos?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    }).replace(/</g, '\\u003c');

    const itemListJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: seoTitle,
      url: `${baseOrigin}/`,
      description: seoDesc,
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: count || (seriesList || []).length,
        itemListElement: (seriesList || []).slice(0, 12).map((s, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: `${baseOrigin}/watch?v=${encodeURIComponent(s.slug || s.id)}`,
          name: s.title,
        })),
      },
    }).replace(/</g, '\\u003c');

    const headExtras =
      getVerificationTag(seoCfg, env) +
      `<link rel="canonical" href="${escapeAttr(baseOrigin)}/" />\n` +
      `<script type="application/ld+json">${websiteSchema}</script>\n` +
      `<script type="application/ld+json">${itemListJsonLd}</script>\n`;

    const rewritten = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(seoTitle); } })
      .on('meta[name="description"]', { element(el) { el.setAttribute('content', seoDesc); } })
      .on('meta[name="keywords"]', { element(el) { el.setAttribute('content', seoKeywords); } })
      .on('head', { element(el) { el.append(headExtras, { html: true }); } })
      .on('#latest-series-grid', {
        element(el) {
          el.setAttribute('data-ssr', '1');
          if (cardsHtml) el.setInnerContent(cardsHtml, { html: true });
        },
      })
      .transform(assetRes);

    const headers = new Headers(rewritten.headers);
    headers.set('Cache-Control', 'public, max-age=10, s-maxage=20');
    return new Response(rewritten.body, { status: 200, headers });
  } catch {
    return assetRes;
  }
}

async function handleSsrWatchPage(request, url, baseOrigin, env) {
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status !== 200 || !(assetRes.headers.get('content-type') || '').includes('text/html')) {
    return assetRes;
  }

  const slugOrId = sanitizeText(url.searchParams.get('v') || '', 150);
  if (!slugOrId) return assetRes;

  try {
    const db = createDb(env);
    const filterKey = isValidUuid(slugOrId) ? 'id' : 'slug';
    const [{ data: item }, seoCfg] = await Promise.all([
      db.selectOne('series', {
        select: 'id,title,slug,description,ott_network,cast_names,thumbnail_url,source_url,duration_seconds,episodes,is_published,created_at,categories(name,slug),series_tags(tags(name,slug))',
        filters: { [filterKey]: `eq.${slugOrId}`, is_published: 'eq.true' },
      }),
      getSeoConfig(db),
    ]);

    if (!item) return assetRes;

    const catName = item.categories?.name || item.ott_network || 'Web Series';
    const catSlug = item.categories?.slug || '';
    const epCount = Array.isArray(item.episodes) && item.episodes.length > 0 ? item.episodes.length : 1;
    const seoTitle = `${item.title} (${epCount > 1 ? `All ${epCount} Episodes` : 'Full HD'}) — UncutMoza`;
    const seoDesc = sanitizeText(
      item.description || `Watch and download ${item.title} (${catName}) all episodes free in HD on UncutMoza.`,
      160
    );
    const tagObjs = (item.series_tags || []).map((st) => st.tags).filter(Boolean);
    const seoKeywords = [item.title, item.ott_network, catName, ...tagObjs.map((t) => t.name), 'UncutMoza', 'Uncut Web Series', 'Free Download']
      .filter(Boolean)
      .join(', ');
    const canonicalUrl = `${baseOrigin}/watch?v=${encodeURIComponent(item.slug || item.id)}`;

    let seoImage = item.thumbnail_url || `${baseOrigin}/assets/images/og-cover.svg`;
    if (item.source_url && item.thumbnail_url) {
      try {
        const srcOrig = new URL(item.source_url).origin;
        seoImage = `${baseOrigin}/api/media/thumb?u=${encodeURIComponent(item.thumbnail_url)}&r=${encodeURIComponent(srcOrig)}`;
      } catch {}
    }

    const breadcrumbItems = [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${baseOrigin}/` },
      ...(catSlug
        ? [{ '@type': 'ListItem', position: 2, name: catName, item: `${baseOrigin}/videos?category=${encodeURIComponent(catSlug)}` }]
        : [{ '@type': 'ListItem', position: 2, name: 'Web Series', item: `${baseOrigin}/videos` }]),
      { '@type': 'ListItem', position: 3, name: item.title, item: canonicalUrl },
    ];

    const breadcrumbJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbItems,
    }).replace(/</g, '\\u003c');

    const seriesJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'TVSeries',
      name: item.title,
      description: seoDesc,
      image: seoImage,
      numberOfEpisodes: epCount,
      inLanguage: item.language || 'Hindi',
      datePublished: item.created_at || new Date().toISOString(),
    }).replace(/</g, '\\u003c');

    const videoJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: item.title,
      description: seoDesc,
      thumbnailUrl: [seoImage],
      uploadDate: item.created_at || new Date().toISOString(),
      ...(Number(item.duration_seconds) > 0 ? { duration: `PT${Number(item.duration_seconds)}S` } : {}),
    }).replace(/</g, '\\u003c');

    const breadcrumbHtml =
      `<a href="/">Home</a> <span class="breadcrumb-sep">›</span> ` +
      (catSlug
        ? `<a href="/videos?category=${encodeURIComponent(catSlug)}">${escapeHtml(catName)}</a>`
        : `<a href="/videos">Web Series</a>`) +
      ` <span class="breadcrumb-sep">›</span> <span>${escapeHtml(item.title)}</span>`;

    const tagsHtml = tagObjs
      .map((t) => `<a href="/videos?tag=${encodeURIComponent(t.slug)}" class="badge badge-ott">#${escapeHtml(t.name)}</a>`)
      .join(' ');

    const extraHeadTags =
      getVerificationTag(seoCfg, env) +
      `<meta name="keywords" content="${escapeAttr(seoKeywords)}" />\n` +
      `<meta property="og:title" content="${escapeAttr(seoTitle)}" />\n` +
      `<meta property="og:description" content="${escapeAttr(seoDesc)}" />\n` +
      `<meta property="og:image" content="${escapeAttr(seoImage)}" />\n` +
      `<meta property="og:url" content="${escapeAttr(canonicalUrl)}" />\n` +
      `<meta name="twitter:card" content="summary_large_image" />\n` +
      `<link rel="canonical" href="${escapeAttr(canonicalUrl)}" />\n` +
      `<script id="um-breadcrumb-jsonld" type="application/ld+json">${breadcrumbJsonLd}</script>\n` +
      `<script id="um-series-jsonld" type="application/ld+json">${seriesJsonLd}</script>\n` +
      `<script id="um-video-jsonld" type="application/ld+json">${videoJsonLd}</script>\n`;

    const rewritten = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(seoTitle); } })
      .on('meta[name="description"]', { element(el) { el.setAttribute('content', seoDesc); } })
      .on('head', { element(el) { el.append(extraHeadTags, { html: true }); } })
      .on('#watch-breadcrumb', { element(el) { el.setInnerContent(breadcrumbHtml, { html: true }); } })
      .on('#watch-title', { element(el) { el.setInnerContent(item.title); } })
      .on('#watch-desc', { element(el) { el.setInnerContent(item.description || seoDesc); } })
      .on('#watch-tags', { element(el) { if (tagsHtml) el.setInnerContent(tagsHtml, { html: true }); } })
      .transform(assetRes);

    const headers = new Headers(rewritten.headers);
    headers.set('Cache-Control', 'public, max-age=120, s-maxage=300');
    return new Response(rewritten.body, { status: 200, headers });
  } catch {
    return assetRes;
  }
}

async function handleSsrBrowsePage(request, url, baseOrigin, env) {
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status !== 200 || !(assetRes.headers.get('content-type') || '').includes('text/html')) {
    return assetRes;
  }

  const catSlug = sanitizeText(url.searchParams.get('category') || '', 80);
  const tagSlug = sanitizeText(url.searchParams.get('tag') || '', 80);
  const ott = sanitizeText(url.searchParams.get('ott') || '', 50);
  const pageNum = Number.parseInt(url.searchParams.get('page') || '1', 10) || 1;

  try {
    const db = createDb(env);
    const seoCfg = await getSeoConfig(db);
    const browseCfg = seoCfg?.pages?.videos || {};

    let seoTitle = browseCfg.title || 'All Uncut Web Series & Full Episodes — UncutMoza';
    let seoDesc = browseCfg.description || 'Browse all Desi, Ullu, PrimeShots, Nuefliks, and hot uncut web series free to watch and download on UncutMoza.';
    let seoKeywords = browseCfg.keywords || 'UncutMoza, Web Series, Hindi Uncut Series, Full Episodes Free';
    let heading = '🎬 All Web Series';
    let canonicalUrl = `${baseOrigin}/videos`;
    let breadcrumbHtml = `<a href="/">Home</a> <span class="breadcrumb-sep">›</span> <span>All Web Series</span>`;

    if (catSlug) {
      const { data: cat } = await db.selectOne('categories', {
        select: 'name,slug,description',
        filters: { slug: `eq.${catSlug}`, is_active: 'eq.true' },
      });
      if (cat) {
        seoTitle = `${cat.name} Full Episodes Free — UncutMoza`;
        seoDesc = sanitizeText(cat.description || `Watch and download ${cat.name} all episodes free in HD on UncutMoza.`, 160);
        seoKeywords = `${cat.name}, ${cat.name} Free Download, UncutMoza, Web Series`;
        heading = `🎬 ${cat.name}`;
        canonicalUrl = `${baseOrigin}/videos?category=${encodeURIComponent(cat.slug)}`;
        breadcrumbHtml = `<a href="/">Home</a> <span class="breadcrumb-sep">›</span> <a href="/categories">Categories</a> <span class="breadcrumb-sep">›</span> <span>${escapeHtml(cat.name)}</span>`;
      }
    } else if (ott) {
      seoTitle = `${ott} Web Series All Episodes Free — UncutMoza`;
      seoDesc = `Stream and download all ${ott} uncut web series episodes in one place free on UncutMoza.`;
      heading = `📺 ${ott} Series`;
      canonicalUrl = `${baseOrigin}/videos?ott=${encodeURIComponent(ott)}`;
      breadcrumbHtml = `<a href="/">Home</a> <span class="breadcrumb-sep">›</span> <span>${escapeHtml(ott)}</span>`;
    } else if (tagSlug) {
      seoTitle = `#${tagSlug} Web Series — UncutMoza`;
      heading = `🏷 #${tagSlug}`;
      canonicalUrl = `${baseOrigin}/videos?tag=${encodeURIComponent(tagSlug)}`;
      breadcrumbHtml = `<a href="/">Home</a> <span class="breadcrumb-sep">›</span> <a href="/videos">Web Series</a> <span class="breadcrumb-sep">›</span> <span>#${escapeHtml(tagSlug)}</span>`;
    }

    if (pageNum > 1) {
      seoTitle = `${seoTitle} (Page ${pageNum})`;
      canonicalUrl += (canonicalUrl.includes('?') ? '&' : '?') + `page=${pageNum}`;
    }

    const rewritten = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(seoTitle); } })
      .on('meta[name="description"]', { element(el) { el.setAttribute('content', seoDesc); } })
      .on('meta[name="keywords"]', { element(el) { el.setAttribute('content', seoKeywords); } })
      .on('link[rel="canonical"]', { element(el) { el.setAttribute('href', canonicalUrl); } })
      .on('head', { element(el) { el.append(getVerificationTag(seoCfg, env), { html: true }); } })
      .on('#videos-breadcrumb', { element(el) { el.setInnerContent(breadcrumbHtml, { html: true }); } })
      .on('h1.section-title', { element(el) { el.setInnerContent(heading); } })
      .transform(assetRes);

    const headers = new Headers(rewritten.headers);
    headers.set('Cache-Control', 'public, max-age=60, s-maxage=120');
    return new Response(rewritten.body, { status: 200, headers });
  } catch {
    return assetRes;
  }
}

async function handleSsrStaticSeoPage(request, pageKey, env) {
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status !== 200 || !(assetRes.headers.get('content-type') || '').includes('text/html')) {
    return assetRes;
  }

  try {
    const db = createDb(env);
    const seoCfg = await getSeoConfig(db);
    const pageMeta = seoCfg?.pages?.[pageKey] || {};
    let rewriter = new HTMLRewriter().on('head', {
      element(el) {
        const tag = getVerificationTag(seoCfg, env);
        if (tag) el.append(tag, { html: true });
      },
    });
    if (pageMeta.title) rewriter = rewriter.on('title', { element(el) { el.setInnerContent(pageMeta.title); } });
    if (pageMeta.description) rewriter = rewriter.on('meta[name="description"]', { element(el) { el.setAttribute('content', pageMeta.description); } });
    if (pageMeta.keywords) rewriter = rewriter.on('meta[name="keywords"]', { element(el) { el.setAttribute('content', pageMeta.keywords); } });

    const rewritten = rewriter.transform(assetRes);
    const headers = new Headers(rewritten.headers);
    headers.set('Cache-Control', 'public, max-age=60, s-maxage=120');
    return new Response(rewritten.body, { status: 200, headers });
  } catch {
    return assetRes;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const baseOrigin = env.SITE_URL ? env.SITE_URL.replace(/\/+$/, '') : url.origin;
    const corsHeaders = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === '/robots.txt') {
      return handleRobotsTxt(baseOrigin);
    }

    if (url.pathname === '/sitemap.xml') {
      try {
        const db = createDb(env);
        return await handleDynamicSitemap(baseOrigin, db);
      } catch {
        return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`, {
          status: 200,
          headers: { 'Content-Type': 'application/xml; charset=utf-8' },
        });
      }
    }

    if (url.pathname === '/' || url.pathname === '/index' || url.pathname === '/index.html') {
      return handleSsrHomePage(request, baseOrigin, env);
    }

    if (url.pathname === '/watch' || url.pathname === '/watch.html') {
      return handleSsrWatchPage(request, url, baseOrigin, env);
    }

    if (url.pathname === '/videos' || url.pathname === '/videos.html') {
      return handleSsrBrowsePage(request, url, baseOrigin, env);
    }

    if (url.pathname === '/categories' || url.pathname === '/categories.html') {
      return handleSsrStaticSeoPage(request, 'categories', env);
    }

    if (url.pathname.startsWith('/api/') || url.pathname === '/telegram/webhook') {
      try {
        const db = createDb(env);
        const auth = url.pathname.startsWith('/api/')
          ? await authenticateRequest(request, db)
          : null;

        const response = await router.handle(request, {
          env,
          db,
          auth,
          waitUntil: (promise) => ctx.waitUntil(promise),
        });

        return withSecurityHeaders(response, corsHeaders);
      } catch (err) {
        console.error('Worker unhandled error:', err);
        return withSecurityHeaders(
          errorResponse(err?.message || 'Internal server error.', 500, 'INTERNAL_ERROR'),
          corsHeaders
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return errorResponse('Not found.', 404, 'NOT_FOUND');
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          const db = createDb(env);
          const origin = env.SITE_URL ? env.SITE_URL.replace(/\/+$/, '') : 'https://uncutmoza.com';
          const syncRes = await runSitemapSync(db, { force: false, origin });
          if (syncRes?.imported > 0) {
            const safeSummary = String(syncRes.summary || '').replace(/([_*`\[])/g, '\\$1');
            await notifyTelegramAdmins(env, `🔄 *Auto-Sync Update*\n${safeSummary}`);
          }
          console.log('Scheduled sitemap sync:', syncRes);
        } catch (err) {
          console.error('Scheduled cron error:', err);
        }
      })()
    );
  },
};
