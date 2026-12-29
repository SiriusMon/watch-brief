(() => {
  const state = {
    index: { issues: [], picks: [] },
    currentDate: null,
    currentIssue: null,
    activeView: "issue",
    releaseFilter: "ALL",
    picksFilter: "ALL",
    picksQuery: "",
    issueCache: new Map(),
  };

  const els = {
    archiveStrip: document.getElementById("archiveStrip"),
    archiveSelect: document.getElementById("archiveSelect"),
    dateStripBar: document.getElementById("dateStripBar"),
    picksCountBadge: document.getElementById("picksCountBadge"),
    issueView: document.getElementById("issueView"),
    picksView: document.getElementById("picksView"),
    issueContainer: document.getElementById("issueContainer"),
    picksGrid: document.getElementById("picksGrid"),
    picksSearchInput: document.getElementById("picksSearchInput"),
    picksFilterPills: document.getElementById("picksFilterPills"),
    prevIssueBtn: document.getElementById("prevIssueBtn"),
    nextIssueBtn: document.getElementById("nextIssueBtn"),
    themeToggle: document.getElementById("themeToggle"),
    themeIcon: document.getElementById("themeIcon"),
    tabButtons: document.querySelectorAll(".seed-tab"),
    brandHomeLink: document.getElementById("brandHomeLink"),
  };

  const FALLBACK_HTML = `
    <div class="img-fallback">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
        <rect x="8" y="2" width="8" height="3" rx="1"/>
        <rect x="8" y="19" width="8" height="3" rx="1"/>
        <circle cx="12" cy="12" r="7"/>
        <path d="M12 8.5V12l2.5 1.5" stroke-linecap="round"/>
      </svg>
      <span>이미지 준비 중</span>
    </div>
  `;

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    if (!url || typeof url !== "string") return "";
    const trimmed = url.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : "";
  }

  function formatShortDate(dateStr, dayKo) {
    const parts = String(dateStr || "").split("-");
    if (parts.length !== 3) return dateStr;
    const shortDay = dayKo ? dayKo.slice(0, 1) : "";
    return shortDay ? `${parts[1]}.${parts[2]} (${shortDay})` : `${parts[1]}.${parts[2]}`;
  }

  function formatFullKoDate(dateStr, dayKo) {
    const parts = String(dateStr || "").split("-");
    if (parts.length !== 3) return dateStr;
    return `${parts[0]}.${parts[1]}.${parts[2]} ${dayKo || ""}`.trim();
  }

  function isUnknownValue(val) {
    const s = String(val ?? "").trim();
    return !s || s === "미공개" || s === "확인 필요" || s === "원문 확인" || s === "가격 미공개";
  }

  function cleanSpec(val, fallback = "미공개") {
    const s = String(val ?? "").trim();
    if (!s || s === "확인 필요" || s === "원문 확인") return fallback;
    return s;
  }

  function renderReadableParagraphs(text, className = "") {
    const raw = String(text ?? "").trim();
    if (!raw) return "";
    const cls = className ? ` class="${className}"` : "";
    let blocks = raw
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);
    if (blocks.length === 1 && blocks[0].length > 110) {
      const sentences = blocks[0]
        .split(/(?<=[.!?])\s+(?=[가-힣A-Za-z0-9'"(])/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (sentences.length >= 3) {
        const grouped = [];
        for (let i = 0; i < sentences.length; i += 2) {
          grouped.push(sentences.slice(i, i + 2).join(" "));
        }
        blocks = grouped;
      }
    }
    return blocks.map((b) => `<p${cls}>${escapeHtml(b)}</p>`).join("");
  }

  function renderImage(imageUrl, alt) {
    const clean = safeUrl(imageUrl);
    if (!clean) return FALLBACK_HTML;
    return `<img src="${escapeHtml(clean)}" alt="${escapeHtml(alt)}" loading="lazy" referrerpolicy="no-referrer" data-watch-img="1" />`;
  }

  function wireImageFallbacks(container) {
    if (!container) return;
    container.querySelectorAll("img[data-watch-img]").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          const parent = img.parentElement;
          if (parent) parent.innerHTML = FALLBACK_HTML;
        },
        { once: true }
      );
    });
  }

  function initTheme() {
    const saved = localStorage.getItem("watchBriefTheme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(saved || (prefersDark ? "dark" : "light"));
  }

  function applyTheme(mode) {
    document.documentElement.setAttribute("data-seed-color-mode", mode);
    els.themeIcon.textContent = mode === "dark" ? "☀" : "☾";
    localStorage.setItem("watchBriefTheme", mode);
  }

  function switchView(view, updateHash = true) {
    state.activeView = view;
    els.tabButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    els.issueView.classList.toggle("hidden", view !== "issue");
    els.picksView.classList.toggle("hidden", view !== "picks");
    els.dateStripBar.classList.toggle("hidden", view !== "issue");

    if (view === "picks") {
      renderPicksGrid();
      if (updateHash) history.replaceState(null, "", "#picks");
    } else if (state.currentDate && updateHash) {
      history.replaceState(null, "", `#${state.currentDate}`);
    }
  }

  function renderDateStrip() {
    const issues = state.index.issues || [];
    els.picksCountBadge.textContent = String((state.index.picks || []).length);

    if (!issues.length) {
      els.archiveStrip.innerHTML = `<span class="strip-loading">발행된 호가 없습니다</span>`;
      return;
    }

    els.archiveStrip.innerHTML = issues
      .slice(0, 12)
      .map((item, idx) => {
        const active = item.date === state.currentDate;
        const sep = idx > 0 ? `<span class="strip-sep">|</span>` : "";
        return `
          ${sep}
          <button type="button" class="strip-item ${active ? "active" : ""}" data-date="${escapeHtml(item.date)}">
            ${active ? `<span class="strip-dot" aria-hidden="true"></span>` : ""}
            <span>${escapeHtml(formatShortDate(item.date, item.day_of_week_ko))} No.${item.edition_number || 1}</span>
            <span class="strip-item-label">— ${escapeHtml(item.pick_title || item.headline)}</span>
          </button>
        `;
      })
      .join("");

    els.archiveStrip.querySelectorAll(".strip-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchView("issue", false);
        loadIssue(btn.dataset.date);
      });
    });

    els.archiveSelect.innerHTML = issues
      .map(
        (i) =>
          `<option value="${escapeHtml(i.date)}" ${i.date === state.currentDate ? "selected" : ""}>No.${i.edition_number || 1} · ${escapeHtml(i.date)}</option>`
      )
      .join("");

    const idx = issues.findIndex((i) => i.date === state.currentDate);
    els.prevIssueBtn.disabled = idx < 0 || idx >= issues.length - 1;
    els.nextIssueBtn.disabled = idx <= 0;
  }

  function navigateRelative(delta) {
    const issues = state.index.issues || [];
    const idx = issues.findIndex((i) => i.date === state.currentDate);
    if (idx < 0) return;
    const targetIdx = idx - delta;
    if (targetIdx >= 0 && targetIdx < issues.length) {
      switchView("issue", false);
      loadIssue(issues[targetIdx].date);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  async function loadIssue(dateStr) {
    if (!dateStr) return;
    state.currentDate = dateStr;
    state.releaseFilter = "ALL";
    history.replaceState(null, "", `#${dateStr}`);
    renderDateStrip();

    if (state.issueCache.has(dateStr)) {
      state.currentIssue = state.issueCache.get(dateStr);
      renderCurrentIssue();
      return;
    }

    els.issueContainer.innerHTML = `<div class="state-box">브리핑을 불러오고 있습니다...</div>`;
    try {
      const resp = await fetch(`./data/issues/${encodeURIComponent(dateStr)}.json?t=${Date.now()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const issue = await resp.json();
      state.issueCache.set(dateStr, issue);
      state.currentIssue = issue;
      renderCurrentIssue();
    } catch {
      els.issueContainer.innerHTML = `<div class="state-box">${escapeHtml(dateStr)} 브리핑을 불러오지 못했습니다.</div>`;
    }
  }

  function renderCurrentIssue() {
    const issue = state.currentIssue;
    if (!issue) return;

    const pick = issue.pick_of_the_day || {};
    const allReleases = issue.releases || [];
    const filteredReleases = allReleases.filter((r) => {
      if (state.releaseFilter === "MICRO") return !!r.is_microbrand;
      if (state.releaseFilter === "MAJOR") return !r.is_microbrand;
      return true;
    });

    const microCount = allReleases.filter((r) => r.is_microbrand).length;
    const majorCount = allReleases.length - microCount;

    const sampleNotice = issue.is_sample
      ? `<div class="sample-notice">프리뷰 모드입니다. GitHub Actions 첫 실행이 완료되면 실제 큐레이션으로 교체됩니다.</div>`
      : "";

    const hasKnownKrw = !isUnknownValue(pick.price_krw_est);
    const hasKnownOrig = !isUnknownValue(pick.price_original);
    const pickPriceUnknown = !hasKnownKrw && !hasKnownOrig;
    const pickPriceKrw = hasKnownKrw
      ? String(pick.price_krw_est).trim()
      : hasKnownOrig
        ? String(pick.price_original).trim()
        : "가격 정보 미공개";
    const pickPriceOrig = hasKnownOrig ? String(pick.price_original).trim() : "";
    const showOrig = hasKnownKrw && hasKnownOrig && pickPriceOrig !== pickPriceKrw;

    const prosHtml = (pick.pros || []).map((p) => `<li>${escapeHtml(p)}</li>`).join("");
    const consHtml = (pick.cons || []).map((c) => `<li>${escapeHtml(c)}</li>`).join("");
    const pickUrl = safeUrl(pick.source_url);

    const releasesHtml = filteredReleases.length
      ? filteredReleases
          .map((item) => {
            const url = safeUrl(item.source_url);
            const priceKrw = cleanSpec(item.price_krw_est, "");
            const priceOrig = cleanSpec(item.price_original, "");
            const size = cleanSpec(item.case_size, "");
            const mvmt = cleanSpec(item.movement, "");
            const specParts = [];
            if (priceKrw && priceKrw !== "미공개") {
              specParts.push(`<span class="price-strong">${escapeHtml(priceKrw)}</span>`);
            } else if (priceOrig && priceOrig !== "미공개") {
              specParts.push(`<span class="price-strong">${escapeHtml(priceOrig)}</span>`);
            }
            if (size && size !== "미공개") specParts.push(`<span>${escapeHtml(size)}</span>`);
            if (mvmt && mvmt !== "미공개") specParts.push(`<span>${escapeHtml(mvmt)}</span>`);

            const rowTag = url ? "a" : "article";
            const linkAttrs = url ? `href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"` : "";

            return `
              <${rowTag} class="release-row" ${linkAttrs}>
                <div class="release-thumb">
                  ${renderImage(item.image_url, `${item.brand} ${item.model}`)}
                </div>
                <div class="release-info">
                  <div class="release-meta-line">
                    <span>${escapeHtml(item.brand || "")}</span>
                    <span>·</span>
                    ${
                      item.is_microbrand
                        ? `<span class="meta-micro">마이크로브랜드</span>`
                        : `<span>메이저</span>`
                    }
                    ${item.genre ? `<span>·</span><span>${escapeHtml(item.genre)}</span>` : ""}
                    <span>·</span>
                    <span>${escapeHtml(item.source_name || "")}</span>
                  </div>
                  <h3 class="release-name">${escapeHtml(item.model || "")}</h3>
                  ${
                    specParts.length
                      ? `<div class="release-spec-line">${specParts.join("<span>·</span>")}</div>`
                      : ""
                  }
                  <p class="release-summary">${escapeHtml(item.summary_ko || "")}</p>
                  <div class="release-footer">
                    <span class="release-highlight-text">${escapeHtml(item.highlight || "")}</span>
                    ${url ? `<span class="inline-link">원문 보기 ↗</span>` : ""}
                  </div>
                </div>
              </${rowTag}>
            `;
          })
          .join("")
      : `<div class="state-box">선택한 필터에 해당하는 신제품이 없습니다.</div>`;

    els.issueContainer.innerHTML = `
      ${sampleNotice}

      <header class="issue-header">
        <p class="issue-meta">No.${issue.edition_number || 1} · ${escapeHtml(formatFullKoDate(issue.date, issue.day_of_week_ko))} · ${escapeHtml(issue.fetched_sources_count ?? 11)}개 매체 수집</p>
        <h1 class="issue-headline">${escapeHtml(issue.headline || "")}</h1>
        <p class="issue-note">${escapeHtml(issue.editorial_note || "")}</p>
      </header>

      <figure class="wide-hero-figure">
        <div class="pick-photo-wrap">
          ${renderImage(pick.image_url, `${pick.brand} ${pick.model}`)}
        </div>
        <figcaption class="hero-caption">${escapeHtml(pick.brand || "")} ${escapeHtml(pick.model || "")}${pick.source_name ? ` · ${escapeHtml(pick.source_name)}` : ""}</figcaption>
      </figure>

      <div class="prose-col">
        <div class="pick-header-frame">
          <div class="pick-header-top">
            <span class="mono-kicker">오늘의 추천 시계</span>
            <div class="badge-line">
              <span class="seed-badge ${pick.is_microbrand ? "brand" : "neutral"}">
                ${pick.is_microbrand ? "마이크로브랜드" : "메이저"}
              </span>
              ${pick.genre ? `<span class="seed-badge neutral">${escapeHtml(pick.genre)}</span>` : ""}
            </div>
          </div>

          <div class="pick-brand">${escapeHtml(pick.brand || "")}</div>
          <h2 class="pick-model">${escapeHtml(pick.model || "")}</h2>

          <div class="pick-price-row">
            <span class="pick-price-main ${pickPriceUnknown ? "is-unknown" : ""}">${escapeHtml(pickPriceKrw)}</span>
            ${showOrig ? `<span class="pick-price-orig">(${escapeHtml(pickPriceOrig)})</span>` : ""}
          </div>

          <dl class="spec-row">
            <div>
              <dt>케이스</dt>
              <dd>${escapeHtml(cleanSpec(pick.case_size))}</dd>
            </div>
            <div>
              <dt>무브먼트</dt>
              <dd>${escapeHtml(cleanSpec(pick.movement))}</dd>
            </div>
            <div>
              <dt>방수</dt>
              <dd>${escapeHtml(cleanSpec(pick.water_resistance))}</dd>
            </div>
            <div>
              <dt>출처</dt>
              <dd>${escapeHtml(pick.source_name || "-")}</dd>
            </div>
          </dl>
        </div>

        <div class="pick-rationale-wrap">${renderReadableParagraphs(pick.why_picked || "", "pick-rationale")}</div>

        <div class="points-grid">
          <div class="points-col pros">
            <h4>좋은 점</h4>
            <ul>${prosHtml || "<li>스펙과 비율 균형 우수</li>"}</ul>
          </div>
          <div class="points-col cons">
            <h4>참고할 점</h4>
            <ul>${consHtml || "<li>실착 비율 확인 권장</li>"}</ul>
          </div>
        </div>

        <div class="pick-actions">
          <span class="source-caption">${escapeHtml(issue.generated_at_kst || "")} 기준</span>
          ${
            pickUrl
              ? `<a class="action-btn" href="${escapeHtml(pickUrl)}" target="_blank" rel="noopener noreferrer">원문 기사 보기 ↗</a>`
              : ""
          }
        </div>

        <section class="prose-section">
          <div class="section-top">
            <h2 class="section-title">신제품 브리핑 <span class="count-muted">${allReleases.length}</span></h2>
          </div>
          <div class="chip-group" id="releaseFilterPills">
            <button type="button" class="filter-chip ${state.releaseFilter === "ALL" ? "active" : ""}" data-rfilter="ALL">전체 ${allReleases.length}</button>
            <button type="button" class="filter-chip ${state.releaseFilter === "MICRO" ? "active" : ""}" data-rfilter="MICRO">마이크로브랜드 ${microCount}</button>
            <button type="button" class="filter-chip ${state.releaseFilter === "MAJOR" ? "active" : ""}" data-rfilter="MAJOR">메이저 ${majorCount}</button>
          </div>
          <div class="release-feed">
            ${releasesHtml}
          </div>
        </section>
      </div>
    `;

    wireImageFallbacks(els.issueContainer);

    document.querySelectorAll("#releaseFilterPills .filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.releaseFilter = btn.dataset.rfilter;
        renderCurrentIssue();
      });
    });
  }

  function renderPicksGrid() {
    const picks = state.index.picks || [];
    const q = state.picksQuery.trim().toLowerCase();
    const f = state.picksFilter;

    const filtered = picks.filter((p) => {
      if (f === "MICRO" && !p.is_microbrand) return false;
      if (f !== "ALL" && f !== "MICRO") {
        if (!(p.genre || "").toLowerCase().includes(f.toLowerCase())) return false;
      }
      if (q) {
        const hay = `${p.date} ${p.brand} ${p.model} ${p.genre} ${p.why_picked} ${p.movement}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      els.picksGrid.innerHTML = `<div class="state-box" style="grid-column: 1 / -1;">조건에 맞는 추천 시계가 없습니다.</div>`;
      return;
    }

    els.picksGrid.innerHTML = filtered
      .map((p) => {
        const url = safeUrl(p.source_url);
        const priceKrw = !isUnknownValue(p.price_krw_est)
          ? String(p.price_krw_est).trim()
          : !isUnknownValue(p.price_original)
            ? String(p.price_original).trim()
            : "가격 정보 미공개";
        return `
          <article class="pick-tile">
            <div class="pick-tile-photo">
              ${renderImage(p.image_url, `${p.brand} ${p.model}`)}
            </div>
            <div>
              <div class="pick-tile-meta">
                <span class="mono-text">${escapeHtml(formatShortDate(p.date, p.day_of_week_ko))}</span>
                <span>·</span>
                ${
                  p.is_microbrand
                    ? `<span class="meta-micro">마이크로브랜드</span>`
                    : `<span>메이저</span>`
                }
                ${p.genre ? `<span>·</span><span>${escapeHtml(p.genre)}</span>` : ""}
              </div>
              <h3 class="pick-tile-title">${escapeHtml(p.brand)} ${escapeHtml(p.model)}</h3>
              <div class="pick-tile-price">${escapeHtml(priceKrw)}</div>
            </div>
            <p class="pick-tile-why">${escapeHtml(p.why_picked || "")}</p>
            <div class="pick-tile-links">
              <button type="button" class="text-action jump-issue-btn" data-date="${escapeHtml(p.date)}">이날 브리핑 보기 →</button>
              ${url ? `<a class="text-action muted" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a>` : ""}
            </div>
          </article>
        `;
      })
      .join("");

    wireImageFallbacks(els.picksGrid);

    els.picksGrid.querySelectorAll(".jump-issue-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchView("issue", false);
        loadIssue(btn.dataset.date);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  function bindEvents() {
    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-seed-color-mode");
      applyTheme(current === "dark" ? "light" : "dark");
    });

    els.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    els.brandHomeLink.addEventListener("click", (e) => {
      e.preventDefault();
      switchView("issue", false);
      const latest = (state.index.issues || [])[0];
      if (latest) loadIssue(latest.date);
    });

    els.archiveSelect.addEventListener("change", (e) => loadIssue(e.target.value));
    els.prevIssueBtn.addEventListener("click", () => navigateRelative(-1));
    els.nextIssueBtn.addEventListener("click", () => navigateRelative(1));

    els.picksSearchInput.addEventListener("input", (e) => {
      state.picksQuery = e.target.value;
      renderPicksGrid();
    });

    els.picksFilterPills.querySelectorAll(".filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.picksFilterPills.querySelectorAll(".filter-chip").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.picksFilter = btn.dataset.filter;
        renderPicksGrid();
      });
    });

    document.addEventListener("keydown", (e) => {
      if (state.activeView !== "issue") return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      if (e.key === "ArrowLeft") navigateRelative(-1);
      if (e.key === "ArrowRight") navigateRelative(1);
    });
  }

  async function init() {
    initTheme();
    bindEvents();

    try {
      const resp = await fetch(`./data/index.json?t=${Date.now()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.index = await resp.json();
    } catch {
      els.issueContainer.innerHTML = `<div class="state-box">아직 발행된 브리핑이 없습니다.</div>`;
      return;
    }

    const issues = state.index.issues || [];
    if (!issues.length) {
      renderDateStrip();
      els.issueContainer.innerHTML = `<div class="state-box">아직 발행된 호가 없습니다.</div>`;
      return;
    }

    const hash = window.location.hash.replace(/^#/, "");
    if (hash === "picks") {
      state.currentDate = issues[0].date;
      renderDateStrip();
      switchView("picks", false);
      return;
    }

    const matched = issues.find((i) => i.date === hash);
    await loadIssue(matched ? matched.date : issues[0].date);
  }

  init();
})();
