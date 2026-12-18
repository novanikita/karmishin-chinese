/*
 * Слова для HSK 1 — схема-дерево.
 *
 * Тема выбирается кнопкой сверху; центральное понятие всегда стоит на одном
 * месте, а лучи с ветками «прорастают» из него. Линии рисуются в SVG по
 * реальным позициям текста, поэтому схема подстраивается под любую ширину:
 *   ≥ 1180px — лучи в обе стороны, как в PDF;
 *   < 1180px — дерево сверху вниз.
 */
(() => {
  "use strict";

  const TOPICS = window.HSK1_TOPICS;
  const stage = document.getElementById("stage");
  if (!stage || !Array.isArray(TOPICS) || !TOPICS.length) return;

  const map = stage.querySelector(".map");
  const svg = map.querySelector(".map-lines");
  const sideL = map.querySelector(".side--left");
  const sideR = map.querySelector(".side--right");
  const node = map.querySelector(".center-node");
  const cnHz = node.querySelector(".cn-hz");
  const cnPy = node.querySelector(".cn-py");
  const cnRu = node.querySelector(".cn-ru");
  const tabs = document.getElementById("topics");
  const pager = document.getElementById("pager");
  const bar = document.querySelector(".topics-bar");

  const SVG_NS = "http://www.w3.org/2000/svg";
  const mqSplit = window.matchMedia("(min-width: 1180px)");
  const mqHover = window.matchMedia("(hover: hover) and (pointer: fine)");
  const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");

  let current = -1;
  let layout = "";
  let token = 0;
  let focused = null;
  let animatingUntil = 0;
  let relayoutTimer = 0;
  let lastWidth = 0;

  /* ---------- helpers ---------- */

  const h = (tag, cls, text, lang) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    if (lang) el.lang = lang;
    return el;
  };

  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  const n = (v) => Math.round(v * 10) / 10;

  const plural = (count, forms) => {
    const m10 = count % 10;
    const m100 = count % 100;
    if (m10 === 1 && m100 !== 11) return forms[0];
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
    return forms[2];
  };

  /* ---------- счётчики в шапке ---------- */

  const unique = new Set();
  TOPICS.forEach((t) => {
    t.center.hanzi.split("/").forEach((s) => unique.add(s.trim()));
    t.branches.forEach((b) => b.words.forEach((w) => unique.add(w.hanzi)));
  });

  const countWords = document.getElementById("count-words");
  const countTopics = document.getElementById("count-topics");
  if (countWords) countWords.textContent = `${unique.size} ${plural(unique.size, ["слово", "слова", "слов"])}`;
  if (countTopics) countTopics.textContent = `${TOPICS.length} ${plural(TOPICS.length, ["тема", "темы", "тем"])}`;

  /* ---------- кнопки тем ---------- */

  const chips = TOPICS.map((t, i) => {
    const b = h("button", "chip");
    b.type = "button";
    b.id = `tab-${t.id}`;
    b.tabIndex = -1;
    b.dataset.index = String(i);
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", "false");
    b.setAttribute("aria-controls", "stage");
    b.append(
      h("span", "chip-hz", t.center.hanzi.replace(/\s*\/\s*/g, "/"), "zh-Hans"),
      h("span", "chip-t", t.title)
    );
    tabs.append(b);
    return b;
  });

  tabs.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (b) select(Number(b.dataset.index), { scroll: true });
  });

  tabs.addEventListener("keydown", (e) => {
    let i;
    if (e.key === "ArrowRight") i = (current + 1) % TOPICS.length;
    else if (e.key === "ArrowLeft") i = (current - 1 + TOPICS.length) % TOPICS.length;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = TOPICS.length - 1;
    else return;
    e.preventDefault();
    select(i);
    chips[i].focus();
  });

  function revealChip(chip, smooth) {
    if (tabs.scrollWidth <= tabs.clientWidth + 1) return;
    const left = chip.offsetLeft - (tabs.clientWidth - chip.offsetWidth) / 2;
    tabs.scrollTo({ left: Math.max(0, left), behavior: smooth && !mqReduce.matches ? "smooth" : "auto" });
  }

  /* ---------- прослушать ----------
   * 1) Сначала ищем запись слова на самом сайте: assets/audio/<иероглифы>.mp3
   *    (например, assets/audio/家人.mp3, для центра темы 1.9 — assets/audio/这那.mp3).
   * 2) Если записи нет — слово произносит встроенный в браузер синтезатор речи.
   * Значок показывается, если работает хотя бы один из способов. */

  const AUDIO_DIR = "assets/audio/";

  const audio = {
    files: false, // есть ли на сайте записи (проверяется при загрузке)
    missing: new Set(), // слова, для которых записи нет
    el: null, // текущий <audio>
    playing: null, // слово (элемент), которое сейчас звучит
  };

  const tts = {
    ok: "speechSynthesis" in window && "SpeechSynthesisUtterance" in window,
    voice: null,
  };

  const audioKey = (text) => text.replace(/[\s/]+/g, "");
  const audioUrl = (text) => `${AUDIO_DIR}${encodeURIComponent(audioKey(text))}.mp3`;

  const SPEAKER =
    '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">' +
    '<path d="M3 7.6h2.9L10 4.2v11.6l-4.1-3.4H3z" fill="currentColor"/>' +
    '<path class="wave wave-1" d="M12.8 7.4a3.6 3.6 0 0 1 0 5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
    '<path class="wave wave-2" d="M15.2 5a7 7 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
    "</svg>";

  function sayButton(text) {
    const b = h("button", "say");
    b.type = "button";
    b.setAttribute("aria-label", `Прослушать: ${text}`);
    b.innerHTML = SPEAKER;
    return b;
  }

  function setAvailable() {
    const ok = tts.ok || audio.files;
    if (ok === map.classList.contains("has-audio")) return;
    map.classList.toggle("has-audio", ok);
    if (current >= 0) relayoutLater();
  }

  // Китайский голос синтезатора: сначала материковый (zh-CN), потом любой китайский
  function pickVoice() {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return; // список ещё не загрузился — пробуем говорить с lang="zh-CN"
    const zh = voices.filter((v) => /^(zh|cmn)([-_]|$)/i.test(v.lang));
    const mainland = zh.filter((v) => !/(HK|TW|Hant|yue|MO)/i.test(v.lang));
    const pool = mainland.length ? mainland : zh;
    // «Шуточные» голоса macOS звучат хуже — берём их только если других нет
    const novelty = /Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley/i;
    tts.voice =
      pool.find((v) => /Tingting|Ting-Ting|Lili|Xiaoxiao|Yunxi|Huihui|Yaoyao|Kangkang|Google/i.test(v.name)) ||
      pool.find((v) => v.localService && !novelty.test(v.name)) ||
      pool.find((v) => !novelty.test(v.name)) ||
      pool[0] ||
      null;
    tts.ok = zh.length > 0;
    setAvailable();
  }

  function finish(el) {
    el.classList.remove("is-playing");
    if (audio.playing === el) audio.playing = null;
  }

  function stopAudio() {
    if (audio.el) {
      audio.el.pause();
      audio.el = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (audio.playing) finish(audio.playing);
  }

  function speakTTS(text, el) {
    if (!tts.ok) {
      finish(el);
      return;
    }
    const u = new SpeechSynthesisUtterance(text.replace(/\s*\/\s*/g, "，"));
    u.lang = tts.voice ? tts.voice.lang : "zh-CN";
    if (tts.voice) u.voice = tts.voice;
    u.rate = 0.85;
    u.onend = () => finish(el);
    u.onerror = () => finish(el);
    setTimeout(() => finish(el), 5000);
    window.speechSynthesis.speak(u);
  }

  function play(text, el) {
    if (!text) return;
    stopAudio();
    audio.playing = el;
    el.classList.add("is-playing");

    const key = audioKey(text);
    if (!audio.files || audio.missing.has(key)) {
      speakTTS(text, el);
      return;
    }

    const a = new Audio(audioUrl(text));
    audio.el = a;
    let fellBack = false;
    const fallback = () => {
      if (fellBack || audio.el !== a) return;
      fellBack = true;
      audio.el = null;
      audio.missing.add(key);
      speakTTS(text, el);
    };
    a.addEventListener("ended", () => {
      if (audio.el !== a) return;
      audio.el = null;
      finish(el);
    });
    a.addEventListener("error", fallback);
    const started = a.play();
    if (started && started.catch) {
      started.catch((err) => {
        if (err && err.name === "AbortError") return; // остановили сами
        fallback();
      });
    }
  }

  // Есть ли на сайте записи: пробуем загрузить запись первого центрального слова
  (() => {
    const probe = new Audio();
    probe.preload = "metadata";
    probe.addEventListener("loadedmetadata", () => {
      audio.files = true;
      setAvailable();
    });
    probe.src = audioUrl(TOPICS[0].center.hanzi);
  })();

  if (tts.ok) {
    pickVoice();
    if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener("voiceschanged", pickVoice);
    else window.speechSynthesis.onvoiceschanged = pickVoice;
  }
  map.classList.toggle("has-audio", tts.ok || audio.files);

  node.append(sayButton(""));

  map.addEventListener("click", (e) => {
    if (!map.classList.contains("has-audio")) return;
    const word = e.target.closest(".word");
    if (word) {
      play(word.querySelector(".hz").textContent, word);
      return;
    }
    if (e.target.closest(".center-node") && current >= 0) play(TOPICS[current].center.hanzi, node);
  });

  /* ---------- построение веток ---------- */

  function buildBranch(b, index) {
    const sec = h("section", "branch");
    sec.dataset.b = String(index);
    sec.style.setProperty("--c", `var(--c-${b.color})`);

    const label = h("div", "branch-label");
    label.append(h("span", null, b.label));

    const list = h("ul", "leaves");
    b.words.forEach((w) => {
      const li = h("li", "leaf");

      const word = h("div", "word");
      const head = h("div", "word-head");
      head.append(h("span", "hz", w.hanzi, "zh-Hans"), h("span", "py", w.pinyin, "zh-Latn-pinyin"));
      head.append(sayButton(w.hanzi));
      word.append(head, h("div", "ru", w.ru));
      li.append(word);

      if (w.ex) {
        li.classList.add("has-ex");
        const ex = h("div", "ex");
        ex.append(h("div", "ex-hz", w.ex, "zh-Hans"), h("div", "ex-py", w.exPinyin, "zh-Latn-pinyin"));
        li.append(ex);
      }
      list.append(li);
    });

    sec.append(label, list);
    return sec;
  }

  function fill(topic, left, right) {
    left.replaceChildren();
    right.replaceChildren();
    topic.branches.forEach((b, i) => (b.side === "left" ? left : right).append(buildBranch(b, i)));
  }

  /* ---------- высота сцены и место центра: одинаковые для всех тем ----------
   * Центр стоит на высоте centerY от верха сцены. Колонки веток центрируются
   * по нему; если колонка выше 2 × centerY, она просто начинается от верха.
   * Так центр не прыгает при смене темы и не уезжает далеко вниз экрана. */

  const CENTER_Y_MAX = 280;
  const centerEl = map.querySelector(".center");
  let centerY = 0;

  function place() {
    if (layout !== "split") {
      [centerEl, sideL, sideR].forEach((el) => (el.style.marginTop = ""));
      return;
    }
    centerEl.style.marginTop = `${Math.round(centerY - node.offsetHeight / 2)}px`;
    [sideL, sideR].forEach((s) => {
      s.style.marginTop = `${Math.round(Math.max(0, centerY - s.offsetHeight / 2))}px`;
    });
  }

  function measure() {
    if (layout !== "split") {
      map.style.height = "";
      place();
      return;
    }
    const probe = map.cloneNode(false);
    probe.classList.add("map--probe");
    probe.removeAttribute("aria-live");
    const left = h("div", "side side--left");
    const right = h("div", "side side--right");
    const center = h("div", "center");
    probe.append(left, center, right);
    stage.append(probe);

    let max = 0;
    TOPICS.forEach((t) => {
      fill(t, left, right);
      max = Math.max(max, left.offsetHeight, right.offsetHeight);
    });
    const cs = getComputedStyle(probe);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    probe.remove();

    const nodeH = node.offsetHeight;
    centerY = clamp(max / 2, nodeH / 2 + 8, CENTER_Y_MAX);
    const height = Math.max(max, centerY + max / 2, centerY + nodeH / 2);
    map.style.height = `${Math.ceil(height + pad)}px`;
    place();
  }

  /* ---------- линии ---------- */

  function draw(animate) {
    const mr = map.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${n(mr.width)} ${n(mr.height)}`);
    svg.replaceChildren();

    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left - mr.left, r: r.right - mr.left, t: r.top - mr.top, b: r.bottom - mr.top };
    };

    let maxEnd = 0;

    const group = (branch) => {
      const g = document.createElementNS(SVG_NS, "g");
      if (branch) {
        g.dataset.b = branch.dataset.b;
        g.style.setProperty("--c", branch.style.getPropertyValue("--c"));
      }
      svg.append(g);
      return g;
    };

    const path = (g, d, cls, delay, dur) => {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      p.setAttribute("class", cls);
      g.append(p);
      if (animate) {
        const len = p.getTotalLength() + 6;
        p.style.strokeDasharray = `${len} ${len}`;
        p.style.strokeDashoffset = String(len + 3);
        p.style.animation = `grow ${dur}ms cubic-bezier(.45, .05, .25, 1) ${Math.round(delay)}ms forwards`;
        maxEnd = Math.max(maxEnd, delay + dur);
      }
    };

    const delayVar = (el, ms) => {
      if (animate) el.style.setProperty("--d", `${Math.round(ms)}ms`);
      else el.style.removeProperty("--d");
    };

    const c = box(node);
    const branches = [...sideR.children, ...sideL.children];

    if (layout === "split") {
      const seen = { left: 0, right: 0 };

      branches.forEach((br) => {
        const isLeft = br.parentElement === sideL;
        const dir = isLeft ? -1 : 1;
        const base = seen[isLeft ? "left" : "right"]++ * 110;
        const g = group(br);
        const labelEl = br.querySelector(".branch-label");
        const lab = box(labelEl);

        // Толстый луч: от центра к подписи ветки и под ней
        const hy = lab.b - 1.5;
        const ix = isLeft ? lab.r : lab.l;
        const ox = isLeft ? lab.l : lab.r;
        const sx = isLeft ? c.l : c.r;
        const sy = clamp(hy, c.t + 20, c.b - 20);
        const dx = Math.abs(ix - sx) * 0.62;
        path(
          g,
          `M${n(sx)} ${n(sy)} C${n(sx + dir * dx)} ${n(sy)} ${n(ix - dir * dx)} ${n(hy)} ${n(ix)} ${n(hy)} L${n(ox)} ${n(hy)}`,
          "trunk",
          base,
          460
        );
        delayVar(labelEl, base + 240);

        // Тонкие веточки к каждому слову + подчёркивание
        br.querySelectorAll(".leaf").forEach((leaf, j) => {
          const lr = box(leaf);
          const wr = box(leaf.querySelector(".word"));
          const y = lr.b - 1;
          const start = isLeft ? lr.r : lr.l;
          const end = leaf.classList.contains("has-ex") ? (isLeft ? lr.l : lr.r) : isLeft ? wr.l : wr.r;
          const dx2 = Math.abs(start - ox) * 0.55;
          const delay = base + 340 + j * 38;
          path(
            g,
            `M${n(ox)} ${n(hy)} C${n(ox + dir * dx2)} ${n(hy)} ${n(start - dir * dx2)} ${n(y)} ${n(start)} ${n(y)} L${n(end)} ${n(y)}`,
            "twig",
            delay,
            560
          );
          delayVar(leaf, delay + 150);
        });
      });
    } else {
      const tx = c.l + (parseFloat(getComputedStyle(map).getPropertyValue("--trunk-x")) || 38);
      const labels = branches.map((br) => br.querySelector(".branch-label"));
      const hubs = labels.map((l) => box(l).b - 1.5);
      const top = c.b;
      const last = hubs[hubs.length - 1];
      const stemDur = clamp((last - top) * 0.8, 380, 1100);

      // Ствол от центра вниз
      const gs = group(null);
      path(gs, `M${n(tx)} ${n(top)} L${n(tx)} ${n(last - 14)}`, "stem", 0, stemDur);

      branches.forEach((br, k) => {
        const g = group(br);
        const labelEl = labels[k];
        const lab = box(labelEl);
        const textR = box(labelEl.firstElementChild).r;
        const hy = hubs[k];
        const base = ((hy - top) / Math.max(1, last - top)) * stemDur * 0.85;

        path(
          g,
          `M${n(tx)} ${n(hy - 14)} Q${n(tx)} ${n(hy)} ${n(tx + 14)} ${n(hy)} L${n(textR + 8)} ${n(hy)}`,
          "trunk",
          base,
          420
        );
        delayVar(labelEl, base + 140);

        const vx = lab.l + 13;
        br.querySelectorAll(".leaf").forEach((leaf, j) => {
          const lr = box(leaf);
          const y = lr.b - 1;
          const end = leaf.classList.contains("has-ex") ? lr.r : box(leaf.querySelector(".word")).r;
          const delay = base + 260 + j * 45;
          path(
            g,
            `M${n(vx)} ${n(hy)} L${n(vx)} ${n(y - 10)} Q${n(vx)} ${n(y)} ${n(vx + 10)} ${n(y)} L${n(end)} ${n(y)}`,
            "twig",
            delay,
            520
          );
          delayVar(leaf, delay + 120);
        });
      });
    }

    animatingUntil = animate ? performance.now() + maxEnd + 450 : 0;
  }

  /* ---------- подсветка ветки ---------- */

  function setFocus(b) {
    if (b === focused) return;
    focused = b;
    map.classList.toggle("is-focusing", b != null);
    map.querySelectorAll(".branch, .map-lines g[data-b]").forEach((el) => {
      el.classList.toggle("is-focus", el.dataset.b === b);
    });
  }

  map.addEventListener("pointerover", (e) => {
    if (layout !== "split" || !mqHover.matches || map.classList.contains("is-leaving")) return;
    const br = e.target.closest(".branch");
    setFocus(br ? br.dataset.b : null);
  });
  map.addEventListener("pointerleave", () => setFocus(null));

  /* ---------- отрисовка темы ---------- */

  function render(i, animate) {
    const t = TOPICS[i];
    focused = null;
    map.classList.remove("is-in", "is-focusing");
    map.classList.toggle("no-anim", !animate);

    fill(t, sideL, sideR);
    cnHz.textContent = t.center.hanzi;
    cnPy.textContent = t.center.pinyin;
    cnRu.textContent = t.center.ru;
    const centerSay = node.querySelector(".say");
    if (centerSay) centerSay.setAttribute("aria-label", `Прослушать: ${t.center.hanzi}`);
    stopAudio();
    stage.setAttribute("aria-labelledby", chips[i].id);

    map.classList.remove("is-leaving");
    place();
    draw(animate);

    if (animate) {
      requestAnimationFrame(() => requestAnimationFrame(() => map.classList.add("is-in")));
    } else {
      map.classList.add("is-in");
    }
  }

  function renderPager(i) {
    pager.replaceChildren();
    const add = (j, dir) => {
      const t = TOPICS[j];
      if (!t) {
        pager.append(h("span"));
        return;
      }
      const b = h("button", `pager-btn pager-btn--${dir}`);
      b.type = "button";
      b.append(
        h("span", "pager-dir", dir === "prev" ? "← Предыдущая тема" : "Следующая тема →"),
        h("span", "pager-title", t.title)
      );
      b.addEventListener("click", () => select(j, { scroll: true }));
      pager.append(b);
    };
    add(i - 1, "prev");
    add(i + 1, "next");
  }

  function ensureVisible() {
    const sticky = bar && getComputedStyle(bar).position === "sticky";
    const barH = sticky ? bar.getBoundingClientRect().height : 0;
    const behavior = mqReduce.matches ? "auto" : "smooth";

    if (layout === "split") {
      const r = node.getBoundingClientRect();
      if (r.top < barH + 8 || r.bottom > window.innerHeight - 8) {
        window.scrollTo({ top: window.scrollY + r.top + r.height / 2 - window.innerHeight / 2, behavior });
      }
    } else {
      const r = stage.getBoundingClientRect();
      if (r.top < barH) window.scrollTo({ top: window.scrollY + r.top - barH - 12, behavior });
    }
  }

  function select(i, opts = {}) {
    if (i === current || i < 0 || i >= TOPICS.length) return;
    const first = current === -1;
    current = i;

    chips.forEach((b, j) => {
      b.setAttribute("aria-selected", String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    revealChip(chips[i], !first);

    const hash = `#${TOPICS[i].id}`;
    if (location.hash !== hash && (!first || location.hash)) history.replaceState(null, "", hash);

    renderPager(i);

    const my = ++token;
    const animate = !mqReduce.matches;
    if (first || !animate) {
      render(i, animate);
    } else {
      setFocus(null);
      map.classList.add("is-leaving");
      setTimeout(() => {
        if (my === token) render(i, true);
      }, 180);
    }

    if (opts.scroll) ensureVisible();
  }

  /* ---------- перестройка при изменении ширины и загрузке шрифтов ---------- */

  function relayout() {
    clearTimeout(relayoutTimer);
    const want = mqSplit.matches ? "split" : "tree";
    if (want !== layout) {
      layout = want;
      map.dataset.layout = want;
      setFocus(null);
    }
    measure();
    if (current >= 0 && !map.classList.contains("is-leaving")) {
      map.classList.add("no-anim");
      draw(false);
    }
  }

  function relayoutLater() {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(relayout, Math.max(80, animatingUntil - performance.now()));
  }

  if ("ResizeObserver" in window) {
    new ResizeObserver(() => {
      const w = stage.clientWidth;
      if (w === lastWidth) return;
      lastWidth = w;
      if (current >= 0) relayout();
    }).observe(stage);
  } else {
    window.addEventListener("resize", () => relayoutLater());
  }

  if (document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener("loadingdone", relayoutLater);
  }

  /* ---------- шрифты: подгружаем глифы темы заранее ---------- */

  const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/g;

  function loadFonts(t) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    const text = t.branches
      .map((b) => b.words.map((w) => [w.hanzi, w.pinyin, w.ru, w.ex || "", w.exPinyin || ""].join(" ")).join(" "))
      .join(" ");
    const hanzi = (text.match(CJK) || []).join("");
    const latin = text.replace(CJK, "");
    const bold = t.branches.map((b) => b.label).join(" ") + t.center.pinyin + t.center.ru;
    return Promise.all([
      document.fonts.load('400 16px "Noto Sans"', latin),
      document.fonts.load('400 16px "Noto Sans SC"', hanzi),
      document.fonts.load('700 16px "Noto Sans"', bold),
      document.fonts.load('700 40px "Noto Sans SC"', t.center.hanzi),
    ]).catch(() => {});
  }

  /* ---------- старт ---------- */

  function indexFromHash() {
    const id = decodeURIComponent(location.hash.slice(1)).replace(".", "-");
    const i = TOPICS.findIndex((t) => t.id === id);
    return i < 0 ? 0 : i;
  }

  window.addEventListener("hashchange", () => select(indexFromHash(), { scroll: true }));

  layout = mqSplit.matches ? "split" : "tree";
  map.dataset.layout = layout;
  lastWidth = stage.clientWidth;

  const initial = indexFromHash();
  const timeout = new Promise((resolve) => setTimeout(resolve, 1500));

  Promise.race([loadFonts(TOPICS[initial]), timeout]).then(() => {
    measure();
    select(initial);
    // Остальные темы — в фоне, чтобы переключение было мгновенным
    setTimeout(() => TOPICS.forEach(loadFonts), 1200);
  });
})();
