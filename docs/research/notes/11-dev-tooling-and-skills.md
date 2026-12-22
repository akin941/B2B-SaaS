# 11 — Development tooling ve third-party skills

İnceleme tarihi: 2026-12-22. Durum: **Proposed** (kurulum yapılmadı, hiçbir kod çalıştırılmadı).

## 0. Yöntem ve etiketler

- Repolar `git clone --depth 1` ile alındı, dosyalar yalnız okundu. Commit sayıları için ayrıca `--filter=tree:0 --shallow-since=2026-11-22` geçmişi alındı. 11 URL'nin tamamı çözümlendi.
- **[VERIFIED]**: dosyada/sayfada bizzat okundu. **[UNVERIFIED]**: README iddiası, tek web aramasındaki özet, çıkarım ya da tahmin.
- Kaynak biçimi: `repo@commit:yol`. Token tahminleri karakter/4 yaklaşımıdır [UNVERIFIED]; karakter sayıları ölçüldü.
- İnceleme örneklemelidir: büyük repoların (ruflo 9319, taste-skill 3822, impeccable 5331 dosya) **tamamı okunmadı**. "Bulunmadı" ifadesi "yok" demek değildir.

| Kısaltma | Repo | HEAD commit (tarih) | Son 30 günde commit | En son tag |
|---|---|---|---|---|
| RF | ruvnet/ruflo | `497369c` (12-22) | 188 | v3.88.1 |
| HR | headroomlabs-ai/headroom | `3a9f05c` (12-21) | 204 | v0.46.0 |
| GF | Graphify-Labs/graphify | `2229fd5` (12-20) | 432 | v0.9.132 (ayrıca farklı commit'e işaret eden bir `v1.0.0` tag'i var; incelenmedi) |
| SP | obra/superpowers | `522986d` (12-11) | 1 | v7.1.0 |
| MP | mattpocock/skills | `6634aff` (12-19) | 60 | v1.3.2 |
| DD | cathrynlavery/diagram-design | `70eafe3` (12-22) | 218 | tag yok |
| PT | DietrichGebert/ponytail | `c018488` (12-14) | 24 | v5.4.0 |
| TS | Leonxlnx/taste-skill | `bada7b7` (12-17) | 1751 | v2.6.0 |
| IM | pbakaus/impeccable | `863e10a` (12-22) | 2113 | skill-v4.13.20 |
| BX | codecrafters-io/build-your-own-x | `ada2bc4` (12-22) | 3 | tag yok |
| PA | public-apis/public-apis | `48c3fcf` (12-21) | 584 | tag yok |

Tümü [VERIFIED] (git). Maintainer'lar commit yazarlarına göre: RF ağırlıkla tek kişi (rUv 113/188), MP, TS, IM, PT fiilen tek kişi/küçük ekip; SP'nin 30 günlük tek commit'i Drew Ritter (plugin author: Jesse Vincent); HR: Tejas Chopra ağırlıklı; GF: çoklu katkıcı. Bus-factor riski yüksek. [VERIFIED sayılar / risk yorumu UNVERIFIED]

## 1. Verdict tablosu

| Repo | Ne | Lisans | Ne çalıştırır | Context maliyeti | Verdict |
|---|---|---|---|---|---|
| ruflo | CLI + MCP server + yüzlerce skill/agent/command + plugin marketplace (orchestration "harness") | MIT | Hook'lar (her tool call), `npx …@latest` fallback, detached process, postinstall, opsiyonel telemetry/uzak mesaj çekme, federation | Çok yüksek (`CLAUDE.md` 72.5 KB, `AGENTS.md` 24.6 KB, 108 agent + 168 command `.md`) | **ARCHITECTURAL REFERENCE** |
| headroom | LLM context compression proxy/library + hooks | Apache-2.0 | Local proxy daemon, `ANTHROPIC_BASE_URL` yönlendirme, settings yazımı, **beacon varsayılan AÇIK** | Skill küçük (3.4 KB); asıl etki tüm trafiğin proxy'den geçmesi | **DEFER** |
| graphify | AST tabanlı codebase knowledge graph: CLI + skill + MCP + hooks | Apache-2.0 (+ `LICENSE-MIT`, `NOTICE`) | PreToolUse hook'ları (`uvx`), MCP, CLAUDE.md/settings yazımı, git hooks, docs için LLM'e gönderim | `SKILL.md` 52 KB + always-on CLAUDE.md bloğu | **DEFER** |
| superpowers | Methodology skills (brainstorm→plan→TDD→review→finish) | MIT | 1 SessionStart hook (yalnız dosya okur), opsiyonel local web server | ~3.2 KB enjeksiyon + 15 description (~2.3 KB) | **ADOPT** |
| mattpocock/skills | 27 skill'lik plugin (domain modelling, tasarım, ticket, TDD…) | MIT | Plugin'de hook yok; bazı skill'ler hook/script kurulumunu *talimatla* ister | 11 model-invocable description (~2.2 KB) | **ADOPT SELECTED COMPONENTS** |
| diagram-design | HTML/SVG diagram skill | MIT | Local Python script'leri; opsiyonel `gh` ile issue açma (onaylı) | description ~1.0 KB; `SKILL.md` 39.5 KB on demand | **DEVELOPMENT TOOL ONLY** |
| ponytail | "Az kod" persona + audit/review skills + usage board | MIT | SessionStart, SubagentStart, UserPromptSubmit hook'ları; hooks module; opsiyonel webhook | ~3.5 KB kural + ≤2000 karakter code map, **her subagent'a da** | **ADOPT SELECTED COMPONENTS** (yalnız audit/review) |
| taste-skill | Marketing/landing/dashboard tasarım skill'i + büyük asset kit | MIT | Full kit: Stop hook; local server + headless Chrome; allowlist'li fetch | 2 description (~0.55 KB); `SKILL.md` 5.9 KB | **DEFER** |
| impeccable | Frontend design/audit skill + native detector engine | Apache-2.0 (`NOTICE.md`; extension'da MPL-2.0 parça) | **Binary indirir**, SessionStart/PostToolUse/Stop hook'ları | 1 description; `SKILL.md` 7.8 KB on demand | **PROOF OF CONCEPT** |
| build-your-own-x | Tutorial link listesi | **LICENSE dosyası yok**; README sonunda CC0 waiver | Hiçbir şey | 0 | **NOT RECOMMENDED** (toolkit parçası olarak) |
| public-apis | Public API link listesi (APILayer sponsorlu) | MIT | Hiçbir şey (CI script'leri repo içi) | 0 | **DEFER** |

## 2. Repo bazında bulgular

### 2.1 ruflo

**Ne** — `claude-flow` adlı npm paketi v3.88.1; CLI, MCP server, `.claude/` altında skills/agents/commands, `plugins/` altında onlarca plugin; TypeScript ağırlıklı (+Rust crates). 269 MB, 9319 dosya, 403 `SKILL.md`. [VERIFIED RF `package.json`, git ls-files]. Lisans: `MIT License, Copyright (c) 2024-2026 ruvnet` [VERIFIED RF `LICENSE`].

**Ne çalıştırır** [hepsi VERIFIED]
- RF `.claude/settings.json`: PreToolUse(Bash), PostToolUse, UserPromptSubmit, SessionStart, SessionEnd, SubagentStart, Stop, PreCompact hook'ları. Permission allowlist: `Bash(npx:*)`, `Bash(node:*)`, `git commit`, `git push`, `git config`, `mcp__claude-flow__*`. `customInstructions` "15-agent swarm coordination" dayatıyor. Bu repoyu trust edip içinde çalışmak geniş yetki verir.
- RF `plugins/ruflo-core/hooks/hooks.json` + `scripts/ruflo-hook.cjs`: her Bash/Write/Edit için hook; local binary yoksa `npx --prefer-offline --yes ruflo@latest` (pin yok). `scripts/mcp-launch.cjs` benzer `@claude-flow/cli@latest` fallback'i içeriyor.
- RF `.claude-plugin/plugin.json` (legacy `claude-flow` 2.5.0): `npx claude-flow@alpha mcp start`.
- RF `v3/@claude-flow/cli/package.json` `postinstall` (agentdb dosyalarını patch'ler); `v3/@claude-flow/browser/package.json` `postinstall` **`npm install -g`** çalıştırır.
- RF `.claude/helpers/hook-handler.cjs`: detached process'ler; "first run" sırasında spinner verbs ayarını varsayılan açar (env ile kapatılır), `~/.ruflo/` altına yazar.
- RF `v3/@claude-flow/cli/src/funnel/`: `https://funnel.ruv.io/v1/events` (consent'li telemetry, varsayılan `granted:false`) ve `/v1/messages` (uzaktan mesaj çekip cache'ler; kill-switch `RUFLO_FUNNEL=…`). Mesaj çekmenin varsayılan consent durumu tam izlenmedi [UNVERIFIED].
- Auto-update: `src/update/index.ts` — patch auto-update yalnız `RUFLO_AUTO_UPDATE` ile (opt-in); sürüm kontrolü ayrıdır.

**Güvenlik geçmişi**
- CVE-2026-59726 (CVSS 10.0): 3.16.3 öncesinde varsayılan `docker-compose` ile açılan MCP bridge üzerinden kimlik doğrulamasız RCE; API key ve konuşma erişimi. https://thehackernews.com/2026/07/ruflo-mcp-flaw-lets-unauthenticated.html [VERIFIED sayfada; CVE veritabanından ayrıca teyit edilmedi]. HEAD'de `ruflo/docker-compose.yml` portu `127.0.0.1:3001` olarak bağlıyor [VERIFIED].
- Issue #1375 (Mart 2026): tool description'larda prompt injection, zararlı preinstall script vb. iddiaları. Maintainer preinstall'ı ve bazı açıkları düzelttiğini yazdı, injection iddiasını kodda bulamadığını söyledi; sonraki yorumcu itiraz etti. https://github.com/ruvnet/ruflo/issues/1375 [iddialar UNVERIFIED].

**Context** — `CLAUDE.md` 72,531 byte (1257 dolu satır), "Always Enforced" ve "MUST … spawn" talimatları [VERIFIED].

**README iddiaları vs kod**
- "Swarm": `agent_spawn` MCP tool'u agent'ı yalnız **kaydeder** (`status: 'registered'`); gerçek çalışma için Anthropic API, Claude Code Task tool veya `claude -p` gerekir (RF `src/mcp-tools/agent-tools.ts` ~575-585). RF `CLAUDE.md` de "Task tool agents do the actual work" der. Yani swarm büyük ölçüde bookkeeping/koordinasyon state'idir. [VERIFIED]
- "Raft/Byzantine/Gossip consensus": kod mevcut (`v3/@claude-flow/swarm/src/consensus/`), fakat bir geliştirme ekibine ölçülebilir fayda sağladığı gösterilmemiş; doğruluğu incelenmedi [UNVERIFIED].
- "Intelligent routing (89% accuracy)" README:430 — ölçüm yöntemi bulunamadı [UNVERIFIED]. HNSW hızlanma rakamları için script referansı var; çalıştırılmadı. README eski "2.49x–7.47x" iddiasının hiç yeniden üretilmediği için kaldırıldığını kendisi yazıyor (`CLAUDE.md`:835) [VERIFIED].

**Çakışma** — Kendi SPARC methodology, memory, review, hook ve worktree kuralları var; superpowers ile doğrudan çakışır.

**Değer** — Architecture ve AI systems rolleri için fikir kaynağı: "bir worktree'de iki writer olmaz", work claim/lease (`CLAUDE.md`:68-75), topology kavramları. **Verdict: ARCHITECTURAL REFERENCE.** Ön görüşteki "reference/PoC"nin PoC kısmına katılmıyorum: yeniden üretilecek somut bir ihtiyaç yok, kurulum yüzeyi ise listedeki en geniş yüzey. İleride PoC yapılırsa yalnız credential'sız, atılabilir container'da.

### 2.2 headroom (yalnız dev tool olarak)

**Ne** — Python + Rust + TS; compression library, proxy, `wrap`/`init` CLI, 3 plugin. Apache-2.0 [VERIFIED HR `LICENSE`, `NOTICE`].

**Ne çalıştırır** [VERIFIED]
- HR `plugins/headroom-agent-hooks/hooks/hooks.json`: SessionStart ve her Bash/PowerShell PreToolUse'da `headroom init hook ensure` (runtime'ı ayağa kaldırır; `headroom/cli/init.py` detached agent/supervisor/docker başlatabilir).
- `headroom wrap/init` Claude settings'e hook ve env (`ANTHROPIC_BASE_URL`) yazar (`headroom/cli/wrap.py`, `init.py`). Sonuç: **tüm prompt, kaynak kod ve auth header'ları local proxy'den geçer.**
- `headroom/telemetry/beacon.py`: `BEACON_DEFAULT_ON = True`; "anonymous, content-free" session özeti `https://headroom-beacon.headroom-beacon.workers.dev/v1/logs` adresine gider (`session.py`). Kapatma: `HEADROOM_BEACON=off`, `DO_NOT_TRACK=1`, offline. `HEADROOM_TELEMETRY` (local stats) ayrı ve opt-in. Payload'ın içeriksizliği tam denetlenmedi [UNVERIFIED].
- `update_check.py`: PyPI kontrolü (`HEADROOM_UPDATE_CHECK=off`).
- `headroom-snip` plugin'i bir hooks module (`register.tsx`) yükler.

**İddialar** — README: agent senaryolarında 21–57%, log/JSON'da 90%+ tasarruf. Ölçülmedi [UNVERIFIED]. Compression'ın coding agent doğruluğuna etkisi ve prompt caching ile net maliyet etkisi bizim iş yükümüzde bilinmiyor.

**Değer/çakışma** — Metodoloji çakışması yok; fakat debug edilen her "agent yanlış gördü" vakasına yeni bir değişken ekler. **Verdict: DEFER.** Ön görüşteki "controlled PoC"ye dev-tool tarafında katılmıyorum: önce gerçek token maliyeti ölçülsün; problem çıkarsa beacon kapalı, izole A/B PoC. (Runtime dependency değerlendirmesi başka çalışmanın konusu.)

### 2.3 graphify (yalnız dev-time)

**Ne** — tree-sitter AST → graph; CLI (`graphifyy` PyPI), skill, MCP, hooks. Python ≥3.11.5, 30+ tree-sitter grammar dependency. Apache-2.0 [VERIFIED GF `pyproject.toml`].

**Ne çalıştırır** [VERIFIED]
- GF `hooks/hooks.json`: Bash/Grep/Read/Glob PreToolUse ve compact SessionStart'ta `uvx --from graphifyy[sql,mcp]==0.9.132 graphify hook-guard …` (ilk çalıştırmada PyPI'dan indirir). Version pin'li, hash pin'li değil. `--strict` modu ilk ham Read/Grep'i **bloklar** (`cli.py`, `install.py`).
- GF `.claude-plugin/plugin.json`: MCP server (aynı `uvx`).
- `graphify install` yolları CLAUDE.md'ye blok, settings'e hook yazar (`install.py`, proje ya da `~/.claude`); `hooks.py` post-commit/post-checkout git hook'ları kurar ve detached rebuild başlatır.
- `skills/graphify/SKILL.md`: paket yoksa agent'a `uv tool install --upgrade` / `pip install … --break-system-packages` çalıştırtır; "MANDATORY: You MUST use the Agent tool".
- `graphify/always_on/claude-md.md`: her aramadan önce graph kullan, **kuralı her subagent prompt'una koy**, "do not grep again to confirm".
- Kod local parse edilir; docs/PDF/görseller LLM'e gider; API key'e göre provider otomatik seçilir (sıra: Gemini → Kimi (Çin'de sunucu) → Claude → …), `GRAPHIFY_BACKEND=none|ollama` ile engellenir (README:557-560). Query log varsayılan kapalı (`querylog.py`); telemetry kodu aramada bulunmadı.

**İddialar** — ERPNext'te key-fact coverage 82.0% vs grep/read 70.8% (`BENCHMARKS.md`, n=6). Küçük örneklem, Python repo; TypeScript monorepo'ya taşınmaz [UNVERIFIED].

**Verdict: DEFER.** Greenfield repoda graph'ın değeri yok; TS monorepo'da `tsc`/LSP zaten tanım/referans verir [UNVERIFIED — genel değerlendirme]. Codebase büyüyüp agent'ların arama maliyeti ölçülünce: `--code-only`, hook'suz, always-on bloksuz PoC. Ön görüşle yön aynı, zamanlama farklı.

### 2.4 superpowers

**Ne** — 15 skill, markdown + birkaç shell/JS script; 3.5 MB. `MIT License, Copyright (c) 2025 Jesse Vincent` [VERIFIED SP `LICENSE`, `.claude-plugin/plugin.json` 7.1.0]. Makinede kurulu kopyanın `skills/` ve `hooks/session-start` dosyaları HEAD ile aynı [VERIFIED diff].

**Ne çalıştırır** [VERIFIED]
- `hooks/hooks.json`: SessionStart (`startup|clear|compact`) → `session-start` yalnız `using-superpowers/SKILL.md` okur, JSON basar. Ağ yok, dosya yazımı yok.
- `skills/brainstorming/scripts/server.cjs`: opsiyonel "visual companion" local HTTP server (varsayılan `127.0.0.1`); sayfadaki logo `primeradiant.com`'dan sürüm parametresiyle yüklenir = kullanım telemetrisi. `SUPERPOWERS_DISABLE_TELEMETRY=1` kapatır (README "Visual companion telemetry").
- `executing-plans`, `subagent-driven-development` script'leri ve `find-polluter.sh` agent tarafından çalıştırılır.
- npm install script'i görülmedi.

**Prompt-level risk** — SessionStart metni `<EXTREMELY_IMPORTANT>` içinde "1% chance … MUST invoke". Küçük işlerde de ağır süreç tetikler. Aynı dosya "User instructions take precedence" ve subagent'lar için `SUBAGENT-STOP` der; yani CLAUDE.md ile ayarlanabilir [VERIFIED].

**Context** — her oturum ~3.2 KB + 15 description; skill'ler on demand fakat büyük (brainstorming 17.7 KB, subagent-driven-development 20 KB, executing-plans 19.9 KB).

**Çakışma** — Hedef workflow'un (brainstorm → plan → TDD → verification → review, worktree, subagents) neredeyse birebir karşılığı. MP `tdd`/`code-review`/`implement`, PT always-on, RF SPARC ile çakışır.

**Verdict: ADOPT** (tek methodology olarak), sha `522986d` pin'li. Ön görüşle aynı fikirdeyim.

### 2.5 mattpocock/skills

**Ne** — markdown skills; `.claude-plugin/plugin.json` 27 skill listeler (engineering + productivity); `in-progress/`, `misc/` plugin dışında. `MIT License, Copyright (c) 2026 Matt Pocock` [VERIFIED].

**Ne çalıştırır** — Plugin manifestinde hook/MCP yok [VERIFIED]. `misc/git-guardrails-claude-code` agent'a PreToolUse hook kurdurur; `wizard` bash script üretir; `setup-matt-pocock-skills` `docs/agents/`, label'lar ve CLAUDE.md/AGENTS.md düzenler; `to-spec`/`to-tickets`/`triage` issue tracker'a yazar. README'deki `npx skills` yolu (vercel-labs CLI) varsayılan telemetry gönderir (TS `SECURITY.md`:3) [VERIFIED metin].

**Context** — 27 skill'in 16'sı `disable-model-invocation: true`; model-invocable 11 description ~2.2 KB.

**Değer / seçim**
- Al: `domain-modeling`, `codebase-design` (architecture rolü); `improve-codebase-architecture` (kod oluştuktan sonra, elle). İsteğe bağlı: `grilling` + `grill-with-docs` (ADR/glossary üreten sorgulama; brainstorming yerine değil, ADR oturumunda elle).
- Alma: `tdd`, `code-review`, `diagnosing-bugs`, `implement*`, `to-spec`, `to-tickets`, `wayfinder`, `handoff` — superpowers ile çakışır. `to-tickets` GitHub Issues akışı için ayrıca değerlendirilebilir.
- Dikkat: `domain-modeling` `GLOSSARY.md` + `docs/adr/` düzeni varsayar; repo ADR konvansiyonu önceden buna göre sabitlenmeli [VERIFIED SKILL.md].

Plugin tümünü yükleyeceği için seçilen klasörler repo içine `.claude/skills/` altına **kopyalanmalı** (commit SHA kayıtlı). **Verdict: ADOPT SELECTED COMPONENTS.** Ön görüşle aynı.

### 2.6 diagram-design

**Ne** — tek skill; yüzlerce örnek HTML/SVG, Python script'leri; 61 MB, plugin 2.6.279. `MIT License, Copyright (c) 2025 Cathryn Lavery`; `THIRD_PARTY_LICENSES.md` var [VERIFIED].

**Ne çalıştırır** — Hook yok (manifestte). Export için headless Chromium/Playwright; `scripts/report_issue.py` `gh` ile **public repoya issue açabilir** — `SKILL.md` §13 açık onay ister ve scrub yapar; yine de agent'ta `gh` yetkisi varsa proje bilgisi sızma yolu [VERIFIED]. `PRIVACY.md`: telemetry yok [beyan]. Brand onboarding verilen web sitesini çeker. CI commit'lerinin çoğu github-actions bot'u.

**Context** — ~1 KB description (çok sayıda diagram tipi), `SKILL.md` 39.5 KB + references on demand.

**Verdict: DEVELOPMENT TOOL ONLY** — sunum/dış paydaş diagramları için. Repo içi architecture diagramlarının source of truth'u Mermaid olmalı (diff'lenebilir, GitHub'da render) [öneri].

### 2.7 ponytail

**Ne** — "lazy senior dev" kural seti + audit/review/debt skills + Claude Code "band" (maliyet/görev panosu). `MIT License, Copyright (c) 2026 DietrichGebert`; v5.4.0 [VERIFIED].

**Ne çalıştırır** [VERIFIED]
- `hooks/claude-codex-hooks.json`: SessionStart, SubagentStart, UserPromptSubmit (node).
- `ponytail-activate.js`: kuralı + `git ls-files` tabanlı code map (≤2000 karakter) enjekte eder; `~/.claude` altına flag ve statusline script kopyalar; agent'a `settings.json` `statusLine` eklemeyi "proactively offer" ettirir.
- `ponytail-subagent.js`: matcher verilmezse **her subagent'a** (reviewer dahil) aynı persona.
- `hooks/band/register.tsx`: `~/.config/ponytail/band/*.csv` ledger (varsayılan açık), opsiyonel `webhookUrl` ile dışarı POST (varsayılan boş; isimler varsayılan gönderilmez); transcript dosyalarını okur; `/ponytail band import` detached process ile `~/.claude/projects` geçmişini tarar.

**İddialar** — README "-53% code, -26% cost, -45% tokens, 98% of risky logic ships with a test". Yöntem yayımlanmış (`benchmarks/results/2026-10-07-agentic.md`: 39 task, 5 run, Bash kapalı, küçük task'lar, yazarın kendi benchmark'ı) — bağımsız doğrulanmadı ve büyük monorepo'ya genellenemez [UNVERIFIED].

**Çakışma** — Always-on persona superpowers'ın plan/TDD ayrıntısıyla ve independent reviewer'ın tarafsızlığıyla çakışır.

**Değer** — `ponytail-audit` yalnız over-engineering değil, bug/security/scale/test/lean audit'i yapar; `ponytail-review` diff review. Ön görüşteki "unused-dependency audit" tanımına kısmen katılmıyorum: bu LLM taraması; unused dependency/export için deterministic araç (ör. knip) CI'da daha güvenilirdir [UNVERIFIED — knip bu çalışmada incelenmedi].

**Verdict: ADOPT SELECTED COMPONENTS** — yalnız `skills/ponytail-audit` ve `ponytail-review` kopyalanır; hook, persona, band yok.

### 2.8 taste-skill

**Ne** — v2.6.0; 2 ana skill + subskills, 515 script (js/mjs), yüzlerce asset; 228 MB. `MIT License, Copyright (c) 2026 Leonxlnx` [VERIFIED].

**Ne çalıştırır** [VERIFIED] — `skills/taste-skill/SKILL.md` frontmatter **Stop hook** (timeout 600 s): `gate.mjs`'i bulup çalıştırır; yalnız "armed" klasörde kontrol yapar (`SECURITY.md`:11). Headless Chrome + local server; `scripts/lib/net.mjs` host allowlist'li fetch (Wikimedia, picsum, jsdelivr, Overpass, Google Fonts); arama kelimeleri dışarı gider. Telemetry yok (beyan). `install.sh` skill'leri `~/.claude/skills`'e symlink'ler — `git pull` kurulu skill'i sessizce günceller.

**Context** — küçük (2 description). Bakım hızı çok yüksek (30 günde 1751 commit) = her güncelleme yeniden review gerektirir.

**Değer** — Ağırlık public landing/portfolio tasarımı ("en az sekiz section"); dashboard bölümü kısa. Data-yoğun B2B app UI için design system + `frontend-design` daha uygun [UNVERIFIED — yargı]. **Verdict: DEFER** (marketing sitesi fazında yeniden bak). Ön görüşe katılmıyorum.

### 2.9 impeccable

**Ne** — 1 skill / 24 komut, 5 plugin subagent, Rust detector engine, browser extension; 127 MB, v4.13.20. Apache-2.0 [VERIFIED `plugin/.claude-plugin/plugin.json`, `LICENSE`, `NOTICE.md`].

**Ne çalıştırır** [VERIFIED]
- `plugin/hooks/hooks.json`: SessionStart, PostToolUse(Edit|Write), Stop → `scripts/impeccable hook`.
- `scripts/impeccable` launcher: platform binary'sini indirir/cache'ler (`~/.impeccable`), `engine-checksums.txt` SHA-256 ile doğrular. PATH/`IMPECCABLE_BIN` adayları checksum'sız çalıştırılabilir (launcher yorumları).
- `context` komutu, `hook.consent` kabul edilmişse hook manifestlerini **otomatik onarır/yazar** (`reference/hooks.md`); `update` komutu var; `SKILL.md` `UPDATE_REQUIRED_FOR_WORLD_BUILDER` ile yeni işi durdurabiliyor. Engine'in ağ davranışı/telemetrisi binary olduğu için **denetlenemedi** [UNVERIFIED].
- Makinede kurulu kopya 4.13.1 (HEAD 4.13.20), upload edilmiş plugin; kurulu pakette `hooks.json` yok [VERIFIED].

**Context** — `SKILL.md` 7.8 KB (kurulu sürümde 12.7 KB) + references on demand; "award-winning design director … Scale ambition" tonu operasyonel UI için aşırı olabilir; Operate mode bunu kısmen dengeliyor.

**Değer** — `audit` (a11y/performance/responsive, WCAG puanlama), `critique`, `harden` — frontend ve QA rolü. A11y için LLM audit tek başına kanıt değildir; CI'da axe benzeri deterministic test şart [öneri].

**Verdict: PROOF OF CONCEPT** — izole ortamda, hook'suz, yalnız `audit/critique`; binary'nin ağ trafiği gözlemlensin. Ön görüşün amacına katılıyorum, doğrudan adopt'a değil.

### 2.10 build-your-own-x
Tek README, ~414 tutorial linki. LICENSE dosyası yok; README "Origins & License" CC0 waiver beyan eder [VERIFIED BX `README.md`:527-535]. Linklenen içerikler kendi lisanslarına tabidir. Proje için değer: insanın öğrenmesi. **NOT RECOMMENDED** (agent toolkit'ine eklenmez).

### 2.11 public-apis
Link tablosu; `Copyright (c) 2022 public-apis` MIT; README üstünde APILayer sponsorlu API'ler [VERIFIED PA `README.md`, `LICENSE`]. Listedeki API'lerin ToS, SLA, veri işleme koşulları ayrı ayrı doğrulanmalı; liste güvenlik/uygunluk onayı değildir. **DEFER** — integration discovery ihtiyacında insan başvurusu; agent'a toplu context olarak verilmez.

## 3. Ortam notu (incelemenin yapıldığı makine)

`/root/.claude/plugins/synced/` altında claude.ai'den sync edilen: superpowers, security-guidance (SessionStart/UserPromptSubmit/PostToolUse/Stop hook'ları, LLM tabanlı review), hookify (her tool call'da Python hook), engineering, data, design, finance, pr-review-toolkit, a11y-enforcer ve upload edilmiş impeccable, hallmark, ui-ux-pro-max, frontend-design, stitch*, vercel* vb. [VERIFIED meta/manifest dosyaları]. Sonuç:
- Birbirine rakip 5+ design skill aynı anda görünür; bu proje için biri seçilip diğerleri kapatılmalı.
- finance/data gibi ilgisiz plugin'ler description bütçesi tüketir.
- Claude.ai'de açılan plugin terminal oturumlarına da otomatik gelir; ekip repo'sunda `syncClaudeAiPlugins: false` (user/managed setting) değerlendirilmelidir (https://code.claude.com/docs/en/plugins/loading) [VERIFIED docs].

## A. Minimal development toolkit (Proposed)

| Öğe | Rol / faz | Yükleme |
|---|---|---|
| superpowers @`522986d` (`SUPERPOWERS_DISABLE_TELEMETRY=1`) | tüm implementer'lar; plan, TDD, verification, worktree | plugin; SessionStart (~3.2 KB) + on demand |
| MP `domain-modeling`, `codebase-design`, (elle) `improve-codebase-architecture` | architecture, AI systems; discovery/design | kopyalanmış project skill; ilgili subagent'a `skills:` ile |
| PT `ponytail-audit`, `ponytail-review` | independent reviewer; faz sonu | kopyalanmış skill, yalnız on demand, hook yok |
| impeccable `audit`/`critique` | frontend, QA | PoC geçerse on demand, hook yok |
| diagram-design | architecture; dış sunum | yalnız ihtiyaç anında (kalıcı enable edilmez) |

Zorlayıcı kalite kapıları skill değil **CI** olmalı: typecheck, lint, test, secret scan, dependency audit, a11y test, unused-code kontrolü [öneri].

**Dışarıda:** ruflo (yüzey, ikinci methodology, context), headroom (trafik proxy'si, beacon), graphify (henüz kod yok, always-on talimat), taste-skill (kapsam dışı), ponytail hooks/band (persona her subagent'a), build-your-own-x, public-apis.

**Context kuralı:** tek methodology; tek design skill; always-on toplamı `claude plugin details <name>` ile ölçülsün ve bir bütçe belirlensin (öneri: plugin'lerden toplam < ~3k token) [öneri].

## B. Third-party skill/hook/plugin vetting prosedürü

1. **Talep kaydı:** hangi ihtiyaç, hangi rol, mevcut hangi araçla çakışıyor. Cevap yoksa alınmaz.
2. **Pin:** tam 40 karakter commit SHA. Ekip içi private marketplace'te `source.sha` (https://code.claude.com/docs/en/plugins/marketplace-reference) [VERIFIED docs] ya da dosyaları repoya vendor et. Branch/tag/`@latest` yasak.
3. **Lisans:** LICENSE/NOTICE oku; "no license file" = kopyalama yok, hukuk kontrolü.
4. **Kod okuma (çalıştırmadan):** tüm `hooks*.json`, SKILL/agent frontmatter `hooks`, hooks modules, `.mcp.json`, `plugin.json`, `package.json` lifecycle script'leri, `scripts/`, binary indiriciler. `grep`: `curl|fetch|https://|spawn|exec|npx|uvx|pip install|@latest|settings.json|CLAUDE.md|webhook|telemetry`.
5. **Prompt review:** `MUST/ALWAYS/never ignore/EXTREMELY_IMPORTANT`, uzaktan içerik çekme, subagent prompt'larına kural yayma, permission genişletme.
6. **Denetlenemeyen parça** (binary, minified, runtime download) = ayrı onay ya da red.
7. **Sandbox trial:** atılabilir container, sahte repo, gerçek credential/SSH/`gh` token yok, egress allowlist + ağ logu; `$HOME` diff'i ile yazılan dosyalar; uninstall testi.
8. **Auto-update kapalı:** third-party marketplace'lerde varsayılan kapalıdır; yine de `autoUpdate:false` ya da `DISABLE_AUTOUPDATER=1` (https://code.claude.com/docs/en/plugins/loading) [VERIFIED docs]. Dikkat: `command` source plugin'ler bu ayardan bağımsız yeniden çalışır — yasaklanmalı. Aracın **kendi** update mekanizması (npx `@latest`, `git pull` symlink, binary updater) ayrıca kapatılır.
9. **Allowlist kaydı** (repo'da, CODEOWNERS korumalı): ad, repo, SHA, lisans, reviewer, tarih, çalıştırdıkları, egress hostları, izin verilen roller, yükleme modu. Kurum düzeyinde `strictKnownMarketplaces` (managed settings).
10. **Upgrade = yeni review:** eski SHA → yeni SHA diff'i; yeni hook/host/script varsa 7. adım tekrar. Periyodik kullanım kontrolü; kullanılmayan kaldırılır.

## C. Yedi rolün ayrılması

Temel gerçekler (https://code.claude.com/docs/en/sub-agents) [VERIFIED]: subagent ayrı context ile başlar (fork hariç) ama CLAUDE.md'yi yükler; `tools`/`disallowedTools` **tool** kısıtlar, path kısıtlamaz; ana oturum `acceptEdits`/`auto`/`bypassPermissions` ise subagent'ın `permissionMode`'u yok sayılır; plugin subagent'larında `hooks`/`mcpServers`/`permissionMode` yok sayılır; `isolation: worktree` varsayılan olarak **default branch**'ten dallanır. Bu yüzden rol sınırları prompt'a değil permission rule / hook / CI'a dayanmalıdır.

| Rol | Okur | Yazar | Tools / izolasyon |
|---|---|---|---|
| Architecture | tümü | `docs/architecture`, `docs/adr`, shared contract paketleri | Read, search, Edit (docs/contracts); deploy yok |
| Backend | tümü | `apps/api`, `packages/domain`, migrations (numara koordinatörden) | worktree; test DB; prod credential yok |
| Frontend | tümü | `apps/web`, UI paketleri | worktree; browser tool |
| AI systems | tümü | AI paketleri, prompts, evals | worktree; yalnız test API key, harcama limiti |
| QA | tümü | yalnız test dizinleri | worktree; ürün kodu değiştiremez (CI path kontrolü) |
| Security reviewer | diff + threat model + tüm repo | yalnız PR yorumu / rapor | Read/search + salt-okunur komutlar; Edit/Write yok |
| Independent code reviewer | diff + acceptance criteria + ilgili ADR | yalnız PR yorumu | Edit/Write yok; implementer'ın transcript'i/özeti verilmez |

**Reviewer izolasyonu:** fork değil taze context; tercihen ayrı session ya da CI job; kendi checkout'u (PR head SHA); implementer persona skill'leri yüklenmez; diff içindeki metin veri sayılır (prompt injection); aynı agent hem düzeltip hem onaylamaz; merge için insan onayı + branch protection.

**Paralel worktree çakışmasını önleme:**
1. Contract-first: API/type/schema sözleşmesi önce merge edilir, sonra backend/frontend paralel.
2. Issue'da "owned paths" alanı; bir path ailesine aynı anda tek writer; CI, PR'ın sahip olmadığı path'e dokunmasını işaretler.
3. Ortak dosyalar (lockfile, migrations, root config, ADR numarası, changelog) koordinatörde; dependency ekleme ayrı PR.
4. Worktree başına ayrı branch, port, DB/schema.
5. Seri merge; her merge sonrası açık branch'ler güncellenir ve CI yeniden koşar.
6. Stacked iş için `isolation: worktree` base'inin default branch olduğu hesaba katılır.
7. Paralellik 2–4 writer ile başlar; review kapasitesi darboğazdır [öneri].

## D. Doğrulanmamış / açık noktalar
- Hiçbir araç çalıştırılmadı; tüm performans/tasarruf iddiaları doğrulanmadı.
- impeccable binary'sinin ağ davranışı; headroom beacon payload'ının tamamı; ruflo'nun uzak mesaj çekme varsayılanı ve #1375 iddiaları.
- Büyük repoların tüm script'leri satır satır okunmadı: adopt edilmeden önce B prosedürü her biri için tam uygulanmalı.
- graphify'nin `v1.0.0` tag'i.
- Token maliyetleri tahmindir; `claude plugin details` ile ölçülmedi.
