(() => {
  const state = {
    index: { issues: [], picks: [] },
    currentDate: null,
    currentIssue: null,
    activeView: "issue", // 'issue' | 'picks'
    releaseFilter: "ALL", // 'ALL' | 'MICRO' | 'MAJOR'
    picksFilter: "ALL",
    picksQuery: "",
    archiveQuery: "",
    issueCache: new Map(),
  };

  const els = {
    archiveSidebar: document.getElementById("archiveSidebar"),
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
    tabButtons: document.querySelectorAll(".tab-btn"),
    brandHomeLink: document.getElementById("brandHomeLink"),
  };

  const WATCH_PLACEHOLDER_SVG = `
    <svg class="watch-placeholder" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="23" y="4" width="18" height="10" rx="2"/>
      <rect x="23" y="50" width="18" height="10" rx="2"/>
      <circle cx="32" cy="32" r="19"/>
      <circle cx="32" cy="32" r="15" stroke-dasharray="2 4"/>
      <path d="M32 21v11l7 5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="51" y="29" width="4" height="6" rx="1"/>
    </svg>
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
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return "";
  }

  function renderMedia(imageUrl, alt) {
    const clean = safeUrl(imageUrl);
    if (!clean) return WATCH_PLACEHOLDER_SVG;
    return `<img src="${escapeHtml(clean)}" alt="${escapeHtml(alt)}" loading="lazy" onerror="this.outerHTML=\`${WATCH_PLACEHOLDER_SVG.replace(/\n/g, "")}\`" />`;
  }

  // Theme handling
  function initTheme() {
    const saved = localStorage.getItem("watchBriefTheme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = saved || (prefersDark ? "dark" : "light");
    applyTheme(theme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    els.themeIcon.textContent = theme === "dark" ? "☀" : "☾";
    localStorage.setItem("watchBriefTheme", theme);
  }

  // View switching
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

  // Archive list rendering
  function renderArchiveSidebar() {
    const issues = state.index.issues || [];
    els.issueCountLabel.textContent = `${issues.length}호`;
    els.picksCountBadge.textContent = String((state.index.picks || []).length);

    const q = state.archiveQuery.trim().toLowerCase();
    const filtered = q
      ? issues.filter((i) =>
          `${i.date} ${i.headline} ${i.pick_title} ${i.pick_genre}`.toLowerCase().includes(q)
        )
      : issues;

    if (!filtered.length) {
      els.archiveList.innerHTML = `<li class="archive-empty">일치하는 호가 없습니다.</li>`;
    } else {
      els.archiveList.innerHTML = filtered
        .map((item) => {
          const active = item.date === state.currentDate && state.activeView === "issue";
          return `
            <li>
              <button type="button" class="archive-item ${active ? "active" : ""}" data-date="${escapeHtml(item.date)}">
                <div class="archive-item-top">
                  <span>${escapeHtml(item.date)} (${escapeHtml((item.day_of_week_ko || "").slice(0, 1))})</span>
                  <span class="archive-edition">No.${String(item.edition_number || 1).padStart(2, "0")}</span>
                </div>
                <div class="archive-item-pick">★ ${escapeHtml(item.pick_title || item.headline)}</div>
              </button>
            </li>
          `;
        })
        .join("");

      els.archiveList.querySelectorAll(".archive-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          switchView("issue", false);
          loadIssue(btn.dataset.date);
        });
      });
    }

    // Mobile dropdown
    els.mobileDateSelect.innerHTML = issues
      .map(
        (i) =>
          `<option value="${escapeHtml(i.date)}" ${i.date === state.currentDate ? "selected" : ""}>${escapeHtml(i.date)} (${escapeHtml(i.day_of_week_ko || "")}) · No.${i.edition_number || 1}</option>`
      )
      .join("");

    updatePrevNextButtons();
  }

  function updatePrevNextButtons() {
    const issues = state.index.issues || [];
    const idx = issues.findIndex((i) => i.date === state.currentDate);
    // issues are sorted newest first -> idx + 1 is older (prev), idx - 1 is newer (next)
    els.prevIssueBtn.disabled = idx < 0 || idx >= issues.length - 1;
    els.nextIssueBtn.disabled = idx <= 0;
  }

  function navigateRelative(delta) {
    // delta = -1 -> older issue, +1 -> newer issue
    const issues = state.index.issues || [];
    const idx = issues.findIndex((i) => i.date === state.currentDate);
    if (idx < 0) return;
    const targetIdx = idx - delta;
    if (targetIdx >= 0 && targetIdx < issues.length) {
      switchView("issue", false);
      loadIssue(issues[targetIdx].date);
    }
  }

  // Load & render an issue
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

    els.issueContainer.innerHTML = `<div class="loading-state">${escapeHtml(dateStr)} 브리핑을 불러오는 중...</div>`;
    try {
      const resp = await fetch(`./data/issues/${encodeURIComponent(dateStr)}.json?t=${Date.now()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const issue = await resp.json();
      state.issueCache.set(dateStr, issue);
      state.currentIssue = issue;
      renderCurrentIssue();
    } catch (err) {
      els.issueContainer.innerHTML = `
        <div class="empty-state">
          <p><strong>${escapeHtml(dateStr)}</strong> 브리핑을 불러오지 못했습니다.</p>
          <p>${escapeHtml(err.message)}</p>
        </div>
      `;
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
      ? `<div class="sample-banner"><strong>프리뷰 모드:</strong> 실제 RSS에서 수집한 기사로 만든 화면 미리보기입니다. GitHub Secrets에 <code>GEMINI_API_KEY</code>를 등록하면 매일 아침 한국어 큐레이션과 맞춤 추천 사유로 자동 발행됩니다.</div>`
      : "";

    const prosHtml = (pick.pros || []).map((p) => `<li>${escapeHtml(p)}</li>`).join("");
    const consHtml = (pick.cons || []).map((c) => `<li>${escapeHtml(c)}</li>`).join("");

    const releasesHtml = filteredReleases.length
      ? filteredReleases
          .map((item) => {
            const url = safeUrl(item.source_url);
            return `
              <article class="release-card">
                <div class="release-thumb">
                  ${renderMedia(item.image_url, `${item.brand} ${item.model}`)}
                </div>
                <div class="release-body">
                  <div class="badge-row">
                    <span class="badge ${item.is_microbrand ? "micro" : "major"}">
                      ${item.is_microbrand ? "마이크로브랜드" : "메이저/중견"}
                    </span>
                    ${item.genre ? `<span class="badge">${escapeHtml(item.genre)}</span>` : ""}
                    ${item.price_krw_est ? `<span class="badge price">${escapeHtml(item.price_krw_est)}</span>` : ""}
                  </div>
                  <div>
                    <div class="release-brand">${escapeHtml(item.brand)}</div>
                    <h3 class="release-title">${escapeHtml(item.model)}</h3>
                  </div>
                  <div class="release-specs">
                    <span>직경: <strong>${escapeHtml(item.case_size || "확인 필요")}</strong></span>
                    <span>무브먼트: <strong>${escapeHtml(item.movement || "확인 필요")}</strong></span>
                    <span>원문가: <strong>${escapeHtml(item.price_original || "미공개")}</strong></span>
                  </div>
                  <p class="release-summary">${escapeHtml(item.summary_ko || "")}</p>
                  ${item.highlight ? `<p class="release-highlight">${escapeHtml(item.highlight)}</p>` : ""}
                  <div class="card-footer-row">
                    <span>출처: ${escapeHtml(item.source_name || "")}</span>
                    ${
                      url
                        ? `<a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">원문 보기 ↗</a>`
                        : ""
                    }
                  </div>
                </div>
              </article>
            `;
          })
          .join("")
      : `<div class="empty-state">선택한 필터에 해당하는 신제품이 없습니다.</div>`;

    const pickUrl = safeUrl(pick.source_url);

    els.issueContainer.innerHTML = `
      ${sampleNotice}
      <section class="issue-hero-header">
        <div class="issue-meta-row">
          <span class="edition-chip">ISSUE NO.${String(issue.edition_number || 1).padStart(2, "0")}</span>
          <span>${escapeHtml(issue.date)} ${escapeHtml(issue.day_of_week_ko || "")}</span>
          <span>·</span>
          <span>수집 소스 ${escapeHtml(issue.fetched_sources_count ?? "-")}곳</span>
          <span>·</span>
          <span>생성 ${escapeHtml(issue.generated_at_kst || "")}</span>
        </div>
        <h1 class="issue-headline">${escapeHtml(issue.headline || "")}</h1>
        <p class="editorial-note">${escapeHtml(issue.editorial_note || "")}</p>
      </section>

      <div class="block-label">
        <div>
          <p class="eyebrow">PICK OF THE DAY</p>
          <h2 class="block-heading">오늘의 추천 시계</h2>
        </div>
      </div>

      <article class="pick-card">
        <div class="pick-media">
          <span class="pick-ribbon">★ TODAY'S PICK</span>
          ${renderMedia(pick.image_url, `${pick.brand} ${pick.model}`)}
        </div>
        <div class="pick-body">
          <div class="badge-row">
            <span class="badge ${pick.is_microbrand ? "micro" : "major"}">
              ${pick.is_microbrand ? "마이크로브랜드" : "메이저/중견"}
            </span>
            ${pick.genre ? `<span class="badge">${escapeHtml(pick.genre)}</span>` : ""}
            ${pick.price_krw_est ? `<span class="badge price">${escapeHtml(pick.price_krw_est)}</span>` : ""}
          </div>
          <div>
            <p class="pick-brand">${escapeHtml(pick.brand || "")}</p>
            <h3 class="pick-model">${escapeHtml(pick.model || "")}</h3>
          </div>
          <div class="spec-grid">
            <div class="spec-cell">
              <span>원문 가격</span>
              <strong>${escapeHtml(pick.price_original || "미공개")}</strong>
            </div>
            <div class="spec-cell">
              <span>케이스 크기</span>
              <strong>${escapeHtml(pick.case_size || "확인 필요")}</strong>
            </div>
            <div class="spec-cell">
              <span>무브먼트</span>
              <strong>${escapeHtml(pick.movement || "확인 필요")}</strong>
            </div>
            <div class="spec-cell">
              <span>방수</span>
              <strong>${escapeHtml(pick.water_resistance || "확인 필요")}</strong>
            </div>
          </div>
          <p class="why-box">${escapeHtml(pick.why_picked || "")}</p>
          <div class="pros-cons">
            <div class="pc-box pros">
              <h4>추천 포인트</h4>
              <ul>${prosHtml || "<li>스펙 균형 우수</li>"}</ul>
            </div>
            <div class="pc-box cons">
              <h4>체크포인트</h4>
              <ul>${consHtml || "<li>실착 비율 확인 권장</li>"}</ul>
            </div>
          </div>
          <div class="card-footer-row">
            <span>출처: ${escapeHtml(pick.source_name || "")}</span>
            ${
              pickUrl
                ? `<a class="source-btn" href="${escapeHtml(pickUrl)}" target="_blank" rel="noopener noreferrer">원문 기사 보기 ↗</a>`
                : ""
            }
          </div>
        </div>
      </article>

      <div class="block-label">
        <div>
          <p class="eyebrow">NEW RELEASES &amp; NEWS</p>
          <h2 class="block-heading">오늘의 신제품 브리핑 (${allReleases.length})</h2>
        </div>
        <div class="filter-pills" id="releaseFilterPills">
          <button type="button" class="pill ${state.releaseFilter === "ALL" ? "active" : ""}" data-rfilter="ALL">전체 (${allReleases.length})</button>
          <button type="button" class="pill ${state.releaseFilter === "MICRO" ? "active" : ""}" data-rfilter="MICRO">마이크로브랜드 (${microCount})</button>
          <button type="button" class="pill ${state.releaseFilter === "MAJOR" ? "active" : ""}" data-rfilter="MAJOR">메이저/중견 (${majorCount})</button>
        </div>
      </div>

      <div class="releases-grid">
        ${releasesHtml}
      </div>
    `;

    document.querySelectorAll("#releaseFilterPills .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.releaseFilter = btn.dataset.rfilter;
        renderCurrentIssue();
      });
    });
  }

  // Picks Gallery View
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
      els.picksGrid.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;">조건에 맞는 추천 시계가 아직 없습니다.</div>`;
      return;
    }

    els.picksGrid.innerHTML = filtered
      .map((p) => {
        const url = safeUrl(p.source_url);
        return `
          <article class="pick-mini-card">
            <div class="pick-mini-thumb">
              <span class="pick-date-pill">${escapeHtml(p.date)}</span>
              ${renderMedia(p.image_url, `${p.brand} ${p.model}`)}
            </div>
            <div class="pick-mini-body">
              <div class="badge-row">
                <span class="badge ${p.is_microbrand ? "micro" : "major"}">
                  ${p.is_microbrand ? "마이크로브랜드" : "메이저"}
                </span>
                ${p.genre ? `<span class="badge">${escapeHtml(p.genre)}</span>` : ""}
                ${p.price_krw_est ? `<span class="badge price">${escapeHtml(p.price_krw_est)}</span>` : ""}
              </div>
              <div>
                <div class="release-brand">${escapeHtml(p.brand)}</div>
                <h3 class="release-title">${escapeHtml(p.model)}</h3>
              </div>
              <div class="release-specs">
                <span>${escapeHtml(p.case_size || "크기 확인")}</span>
                <span>·</span>
                <span>${escapeHtml(p.price_original || "")}</span>
              </div>
              <p class="pick-mini-why">${escapeHtml(p.why_picked || "")}</p>
              <div class="card-footer-row">
                <button type="button" class="text-link jump-issue-btn" data-date="${escapeHtml(p.date)}" style="background:none;border:none;padding:0;cursor:pointer;font-family:inherit;">
                  이날 브리핑 보기 →
                </button>
                ${
                  url
                    ? `<a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a>`
                    : ""
                }
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    els.picksGrid.querySelectorAll(".jump-issue-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchView("issue", false);
        loadIssue(btn.dataset.date);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  // Wire events
  function bindEvents() {
    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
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

    els.picksFilterPills.querySelectorAll(".pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.picksFilterPills.querySelectorAll(".pill").forEach((b) => b.classList.remove("active"));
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
    } catch (err) {
      els.issueContainer.innerHTML = `
        <div class="empty-state">
          <p><strong>아직 발행된 브리핑이 없습니다.</strong></p>
          <p>GitHub Actions에서 첫 실행을 완료하면 이곳에 매일 아침 시계 브리핑이 쌓입니다.</p>
        </div>
      `;
      els.archiveList.innerHTML = `<li class="archive-empty">발행 내역 없음</li>`;
      return;
    }

    const issues = state.index.issues || [];
    if (!issues.length) {
      renderArchiveSidebar();
      els.issueContainer.innerHTML = `<div class="empty-state">아직 발행된 호가 없습니다.</div>`;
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
    const targetDate = matched ? matched.date : issues[0].date;
    await loadIssue(targetDate);
  }

  init();
})();
