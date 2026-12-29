(() => {
  const state = {
    index: { issues: [], picks: [] },
    currentDate: null,
    currentIssue: null,
    activeView: "issue",
    releaseFilter: "ALL",
    picksFilter: "ALL",
    picksQuery: "",
    archiveQuery: "",
    issueCache: new Map(),
  };

  const els = {
    archiveList: document.getElementById("archiveList"),
    archiveSearchInput: document.getElementById("archiveSearchInput"),
    issueCountLabel: document.getElementById("issueCountLabel"),
    picksCountBadge: document.getElementById("picksCountBadge"),
    issueView: document.getElementById("issueView"),
    picksView: document.getElementById("picksView"),
    issueContainer: document.getElementById("issueContainer"),
    picksGrid: document.getElementById("picksGrid"),
    picksSearchInput: document.getElementById("picksSearchInput"),
    picksFilterPills: document.getElementById("picksFilterPills"),
    mobileDateSelect: document.getElementById("mobileDateSelect"),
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

  function formatKoDate(dateStr, dayKo) {
    const parts = String(dateStr || "").split("-");
    if (parts.length !== 3) return dateStr;
    const m = Number(parts[1]);
    const d = Number(parts[2]);
    const shortDay = dayKo ? dayKo.slice(0, 1) : "";
    return shortDay ? `${m}월 ${d}일 (${shortDay})` : `${m}월 ${d}일`;
  }

  function formatFullKoDate(dateStr, dayKo) {
    const parts = String(dateStr || "").split("-");
    if (parts.length !== 3) return dateStr;
    return `${parts[0]}년 ${Number(parts[1])}월 ${Number(parts[2])}일 ${dayKo || ""}`.trim();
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

  // SEED Color Mode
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

  // Tabs
  function switchView(view, updateHash = true) {
    state.activeView = view;
    els.tabButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    els.issueView.classList.toggle("hidden", view !== "issue");
    els.picksView.classList.toggle("hidden", view !== "picks");

    if (view === "picks") {
      renderPicksGrid();
      if (updateHash) history.replaceState(null, "", "#picks");
    } else if (state.currentDate && updateHash) {
      history.replaceState(null, "", `#${state.currentDate}`);
    }
  }

  // Sidebar Date Rail
  function renderArchiveSidebar() {
    const issues = state.index.issues || [];
    els.issueCountLabel.textContent = `${issues.length}건`;
    els.picksCountBadge.textContent = String((state.index.picks || []).length);

    const q = state.archiveQuery.trim().toLowerCase();
    const filtered = q
      ? issues.filter((i) =>
          `${i.date} ${i.headline} ${i.pick_title} ${i.pick_genre}`.toLowerCase().includes(q)
        )
      : issues;

    if (!filtered.length) {
      els.archiveList.innerHTML = `<li class="rail-empty">검색 결과가 없습니다.</li>`;
    } else {
      els.archiveList.innerHTML = filtered
        .map((item) => {
          const active = item.date === state.currentDate && state.activeView === "issue";
          return `
            <li>
              <button type="button" class="date-item ${active ? "active" : ""}" data-date="${escapeHtml(item.date)}">
                <div class="date-item-top">
                  <span>${escapeHtml(formatKoDate(item.date, item.day_of_week_ko))}</span>
                  <span class="date-item-no">No.${item.edition_number || 1}</span>
                </div>
                <div class="date-item-sub">${escapeHtml(item.pick_title || item.headline)}</div>
              </button>
            </li>
          `;
        })
        .join("");

      els.archiveList.querySelectorAll(".date-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          switchView("issue", false);
          loadIssue(btn.dataset.date);
        });
      });
    }

    els.mobileDateSelect.innerHTML = issues
      .map(
        (i) =>
          `<option value="${escapeHtml(i.date)}" ${i.date === state.currentDate ? "selected" : ""}>${escapeHtml(formatKoDate(i.date, i.day_of_week_ko))} · No.${i.edition_number || 1}</option>`
      )
      .join("");

    updatePrevNextButtons();
  }

  function updatePrevNextButtons() {
    const issues = state.index.issues || [];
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
    }
  }

  // Load Issue
  async function loadIssue(dateStr) {
    if (!dateStr) return;
    state.currentDate = dateStr;
    state.releaseFilter = "ALL";
    history.replaceState(null, "", `#${dateStr}`);
    renderArchiveSidebar();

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
    } catch (err) {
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
      ? `<div class="sample-notice">프리뷰 모드입니다. GitHub Actions에서 첫 실행을 완료하면 실제 큐레이션으로 교체됩니다.</div>`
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
            const linkAttrs = url
              ? `href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"`
              : "";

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
        <div class="issue-meta">
          <strong>No.${issue.edition_number || 1}</strong>
          <span>·</span>
          <span>${escapeHtml(formatFullKoDate(issue.date, issue.day_of_week_ko))}</span>
          <span>·</span>
          <span>${escapeHtml(issue.fetched_sources_count ?? 11)}개 매체 수집</span>
        </div>
        <h1 class="issue-headline">${escapeHtml(issue.headline || "")}</h1>
        <p class="issue-note">${escapeHtml(issue.editorial_note || "")}</p>
      </header>

      <section class="section-block">
        <div class="section-top">
          <h2 class="section-title">오늘의 추천 시계</h2>
        </div>

        <div class="pick-photo-wrap">
          ${renderImage(pick.image_url, `${pick.brand} ${pick.model}`)}
        </div>

        <div class="badge-line">
          <span class="seed-badge ${pick.is_microbrand ? "brand" : "neutral"}">
            ${pick.is_microbrand ? "마이크로브랜드" : "메이저"}
          </span>
          ${pick.genre ? `<span class="seed-badge neutral">${escapeHtml(pick.genre)}</span>` : ""}
        </div>

        <div class="pick-brand">${escapeHtml(pick.brand || "")}</div>
        <h3 class="pick-model">${escapeHtml(pick.model || "")}</h3>

        <div class="pick-price-row">
          <span class="pick-price-main ${pickPriceUnknown ? "is-unknown" : ""}">${escapeHtml(pickPriceKrw)}</span>
          ${showOrig ? `<span class="pick-price-orig">(${escapeHtml(pickPriceOrig)})</span>` : ""}
        </div>

        <div class="spec-row">
          <div class="spec-cell">
            <span class="spec-label">케이스</span>
            <span class="spec-value">${escapeHtml(cleanSpec(pick.case_size))}</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">무브먼트</span>
            <span class="spec-value">${escapeHtml(cleanSpec(pick.movement))}</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">방수</span>
            <span class="spec-value">${escapeHtml(cleanSpec(pick.water_resistance))}</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">출처</span>
            <span class="spec-value">${escapeHtml(pick.source_name || "-")}</span>
          </div>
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
      </section>

      <section class="section-block">
        <div class="section-top">
          <h2 class="section-title">신제품 브리핑 <span class="count-muted">${allReleases.length}</span></h2>
          <div class="chip-group" id="releaseFilterPills">
            <button type="button" class="filter-chip ${state.releaseFilter === "ALL" ? "active" : ""}" data-rfilter="ALL">전체 ${allReleases.length}</button>
            <button type="button" class="filter-chip ${state.releaseFilter === "MICRO" ? "active" : ""}" data-rfilter="MICRO">마이크로브랜드 ${microCount}</button>
            <button type="button" class="filter-chip ${state.releaseFilter === "MAJOR" ? "active" : ""}" data-rfilter="MAJOR">메이저 ${majorCount}</button>
          </div>
        </div>

        <div class="release-feed">
          ${releasesHtml}
        </div>
      </section>
    `;

    wireImageFallbacks(els.issueContainer);

    document.querySelectorAll("#releaseFilterPills .filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.releaseFilter = btn.dataset.rfilter;
        renderCurrentIssue();
      });
    });
  }

  // Picks Archive Grid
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
                <span>${escapeHtml(formatKoDate(p.date, p.day_of_week_ko))}</span>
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
              <button type="button" class="text-action jump-issue-btn" data-date="${escapeHtml(p.date)}">이날 브리핑 보기</button>
              ${
                url
                  ? `<a class="text-action muted" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a>`
                  : ""
              }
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

    els.archiveSearchInput.addEventListener("input", (e) => {
      state.archiveQuery = e.target.value;
      renderArchiveSidebar();
    });

    els.mobileDateSelect.addEventListener("change", (e) => {
      loadIssue(e.target.value);
    });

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
      els.archiveList.innerHTML = `<li class="rail-empty">내역 없음</li>`;
      return;
    }

    const issues = state.index.issues || [];
    if (!issues.length) {
      renderArchiveSidebar();
      els.issueContainer.innerHTML = `<div class="state-box">아직 발행된 호가 없습니다.</div>`;
      return;
    }

    const hash = window.location.hash.replace(/^#/, "");
    if (hash === "picks") {
      state.currentDate = issues[0].date;
      renderArchiveSidebar();
      switchView("picks", false);
      return;
    }

    const matched = issues.find((i) => i.date === hash);
    await loadIssue(matched ? matched.date : issues[0].date);
  }

  init();
})();
