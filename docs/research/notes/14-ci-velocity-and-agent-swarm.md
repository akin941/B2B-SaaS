# 14 — CI Hızı, Merge Train ve Agent Swarm

Tarih: 2026-12-22 · Durum: **Proposed** (owner kararı bekliyor) · Bu not yalnız araştırma ve tasarımdır; kod, CI workflow'u veya repository ayarı üretilmedi.

Etiketler: **[VERIFIED]** = bugün birincil kaynaktan (link) okundu. **[UNVERIFIED]** = ikincil kaynak, çıkarım veya denenmemiş davranış. Tablolardaki "hedef" değerleri ölçüm değildir.

## 0. Özet

1. **GitHub native merge queue bu repo için yok.** Yalnız organization'a ait public repolarda ve **Enterprise Cloud** kullanan organization'ların private repolarında var. Personal account private repo ve **Team planındaki organization private repo kapsam dışı** [VERIFIED] ([gated-features metni](https://raw.githubusercontent.com/github/docs/main/data/reusables/gated-features/merge-queue.md), [doc](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)).
2. **Branch protection / rulesets için bile ücretli plan gerekir.** Private personal repoda protected branches, rulesets ve auto-merge en az **GitHub Pro** ister [VERIFIED] ([protected branches](https://raw.githubusercontent.com/github/docs/main/data/reusables/gated-features/protected-branches.md), [rulesets](https://raw.githubusercontent.com/github/docs/main/data/reusables/gated-features/repo-rules.md), [auto-merge](https://raw.githubusercontent.com/github/docs/main/data/reusables/gated-features/auto-merge.md)). Pro olmadan hiçbir gate zorlanamaz.
3. Darboğaz çoğu zaman dakika fiyatı değil **seri merge + stale base + her PR'da full suite** olur. Çözüm sırası: (a) "branch must be up to date" kapalı, (b) affected-only PR gate, (c) train, (d) post-merge full run, (e) ancak sonra daha hızlı/ucuz runner.
4. Önerilen: **Aşama 1** train yok; **Aşama 2** olgun bir queue (Mergify Free denemesi veya organization + Enterprise Cloud native queue); kendi train script'imiz yalnız ikisi de olmazsa.

---

## A. Affected-only test (pnpm + Turborepo)

### A.1 Turborepo bugün etkiyi nasıl belirliyor

Güncel sürüm `turbo` 2.11.17, MIT (2026-12-17) [VERIFIED] (https://registry.npmjs.org/turbo).

| Mekanizma | Davranış | Kaynak |
|---|---|---|
| `--affected` | Varsayılan `--filter=...[main...HEAD]`; `TURBO_SCM_BASE` / `TURBO_SCM_HEAD` ile değiştirilir. Shallow checkout yetersizse **her package changed** sayılır (güvenli yön, ama yavaş). `actions/checkout`: `fetch-depth: 0`, `filter: blob:none` | [VERIFIED] https://turborepo.dev/docs/reference/run |
| Seçim düzeyi | Varsayılan **package düzeyi**. `futureFlags.affectedUsingTaskInputs` ile task `inputs` düzeyine iner (daha agresif) | [VERIFIED] https://turborepo.dev/docs/reference/configuration |
| `--filter=...[ref]` | Değişen package + ona bağımlı olanlar | [VERIFIED] https://turborepo.dev/docs/reference/run |
| Global hash | Root task tanımları, root'u etkileyen lockfile değişikliği, root'un bağımlı olduğu internal package'lar, `globalDependencies`, `globalEnv` | [VERIFIED] https://turborepo.dev/docs/crafting-your-repository/caching |
| Task hash | package `turbo.json`, `package.json`, package'ı etkileyen lockfile kısmı, package dosyaları (`inputs`) | aynı |
| Env | Varsayılan **Strict Mode**: task yalnız `env`/`globalEnv` içinde beyan edilen değişkenleri görür | [VERIFIED] https://turborepo.dev/docs/crafting-your-repository/using-environment-variables |
| `turbo boundaries` | **Experimental**; güvenlik kapısı yapılmamalı | [VERIFIED] https://turborepo.dev/docs/reference/boundaries |

### A.2 Remote cache

| Seçenek | Maliyet / lisans | Not |
|---|---|---|
| Vercel Remote Cache | Tüm planlarda ücretsiz [VERIFIED] https://turborepo.dev/docs/core-concepts/remote-caching | Build çıktıları ve loglar üçüncü tarafa gider; owner kararı |
| `ducktors/turborepo-remote-cache` | MIT, 3.0.7 (2026-12-18) [VERIFIED] https://registry.npmjs.org/turborepo-remote-cache | Self-host; bir servis daha |
| `brunojppb/turbo-cache-server` | MIT [VERIFIED] https://raw.githubusercontent.com/brunojppb/turbo-cache-server/main/LICENSE | Self-host |
| Yalnız local cache + `actions/cache` | 10 GB/repo dahil, 7 gün erişilmeyen silinir [VERIFIED] https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching | Aşama 1 için yeterli |

Remote cache kuralları:
- `remoteCache.signature: true` + `TURBO_REMOTE_CACHE_SIGNATURE_KEY` (HMAC-SHA256; doğrulanamayan artefakt miss sayılır) [VERIFIED].
- **PR job'ları remote cache'i yalnız okusun** (`--cache=local:rw,remote:r`); yazma yalnız post-merge `main` [VERIFIED flag] https://turborepo.dev/docs/reference/run. Gerekçe: cache poisoning; PR kodu agent üretimi ve henüz incelenmemiş.
- **Nightly `--force`** (cache okumadan) koşar; "cache yeşili" ile gerçek yeşil arasındaki sapmayı yakalar.

### A.3 Sound / unsound

| Unsound kaynağı | Ne olur | Önlem |
|---|---|---|
| Beyan edilmemiş input (root'taki fixture, SQL, JSON, docs'tan okunan dosya) | Test seçilmez veya cache hit ile sahte yeşil | `globalDependencies` / `$TURBO_ROOT$` inputs; dosyayı bir package'a taşı |
| Beyan edilmemiş env | Cache yanlış yeniden kullanılır | Strict Mode açık kalsın; `env` listesi |
| Generated code (ORM client, OpenAPI tipleri) | Üretici değişir, tüketici seçilmez | `codegen` task'ı `dependsOn` zincirinde ve `outputs` beyanlı; "generated diff temiz mi" gate'i |
| DB migration | TypeScript graph'ında görünmeyen runtime bağımlılık | Migration değişikliği = FULL |
| Paylaşılan test fixture/seed | Birçok modülü etkiler | `packages/testing` package'ı; herkes `devDependencies` ile beyan eder; değişince FULL |
| Runtime bağımlılık (event adı, queue, HTTP, dynamic `import()`, registry) | Graph'ta edge yok | Contract package'ları; tüketici contract testi; post-merge full |
| Root config, CI workflow | Turbo hash'ine otomatik girmeyebilir (`.github/**`) | FULL listesi |
| DB'ye dokunan testin cache'lenmesi | Dış state hash'te yok | Integration/e2e/eval task'ları `cache: false` |

**Öneri:** başlangıçta `affectedUsingTaskInputs` **kapalı** (package düzeyi). Aynı anda iki seçicilik katmanı (Turbo + Vitest `--changed`) CI'da kullanılmasın: Turbo package seçer, seçilen package'ın **tüm** testleri koşar.

### A.4 Tek package'a oturmayan testler

| Test türü | Seçim yöntemi |
|---|---|
| Module integration (PostgreSQL) | Modülün kendi package'ında; Turbo affected ile. Service container: https://docs.github.com/en/actions/tutorials/use-containerized-services/create-postgresql-service-containers [VERIFIED sayfa mevcut]; paralellik için template database / worker başına DB |
| Cross-tenant leak + authz suite | **Seçime tabi değil: her PR'da tam koşar.** %100 kapısı; hızlı kalması tasarım hedefi (PostgreSQL + API düzeyi, UI yok) |
| Cross-module integration | Ayrı `tests/integration` package'ı; tüm modüllere bağımlı olduğundan neredeyse her değişiklikte seçilir, bu yüzden **batch** tier'da |
| E2E (Playwright) | Modül tag'leri (`@orders`, `@smoke`); affected package → tag eşlemesi; batch/post-merge |
| AI eval | Yol/etiket tetikli (prompt, model config, tool tanımı, retrieval, agent package'ları); küçük set batch'te, tam set nightly/on-demand |

Vitest (`vitest` 5.1.2, MIT) [VERIFIED registry]:
- `--changed [since]`, `related <files>` import graph'a dayanır; `related` **dynamic import'ları görmez**; `--shard` + `--merge-reports`, `--tagsFilter` var [VERIFIED] https://vitest.dev/guide/cli
- `forceRerunTriggers` varsayılanı `**/package.json`, `**/vitest.config.*`, `**/vite.config.*` [VERIFIED] https://vitest.dev/config/forcereruntriggers
- Kullanım yeri: agent'ın **lokal** hızlı döngüsü; CI gate'i değil.

Playwright (1.66.1, Apache-2.0):
- `--only-changed` test dosyası bağımlılık grafına dayanan bir **heuristic**; doküman full suite'in ardından koşmasını söyler [VERIFIED] https://playwright.dev/docs/ci . E2E testleri uygulama kodunu import etmediği için uygulama değişikliğini büyük ölçüde göremez [UNVERIFIED, çıkarım]; gate olarak kullanılmasın.
- `--shard`, `merge-reports`, `--grep`, `tag:`, `--last-failed`, `--fail-on-flaky-tests` [VERIFIED] https://playwright.dev/docs/test-cli , https://playwright.dev/docs/test-annotations
- Browser cache önerilmiyor [VERIFIED] https://playwright.dev/docs/ci

Test impact analysis (coverage tabanlı): Datadog TIA Vitest destekliyor (ticari); CircleCI'ınki CircleCI'a bağlı [UNVERIFIED, arama özeti] https://docs.datadoghq.com/tests/test_impact_analysis/setup/javascript/ . **Şimdilik gerekmez**; package sınırları zaten ana seçiciliği verir.

Alternatifler (kısa): **Nx affected** (24.1.1, MIT): input tabanlı, `--explain` var, lockfile varsayılan olarak her şeyi etkiler [VERIFIED] https://nx.dev/docs/features/ci-features/affected — daha güçlü, daha çok kavram. **moon** (2.6.10, MIT) [VERIFIED registry]. **Bazel**: en sıkı hermeticity, TypeScript küçük ekip için aşırı [UNVERIFIED, mühendislik yargısı]. Öneri: Turborepo'da kal.

### A.5 Tier tasarımı

| Tier | Ne koşar | Tetik | Hedef süre (ölçülecek) |
|---|---|---|---|
| **0 Lokal (agent)** | typecheck, lint, `vitest --changed`, ilgili package testleri | commit/bitirmeden önce (Stop hook) | < 2-3 dk |
| **1 PR gate** (affected + sabit güvenlik) | install (frozen lockfile), typecheck, lint, boundary (dependency-cruiser), affected unit + module integration, **tam tenant-leak/authz**, migration lint (migration varsa), secret scan, lisans/dependency kontrolü (manifest değişince), test-tamper kontrolü | her push; eskisi `cancel-in-progress` | p50 ≤ 5 dk, p90 ≤ 10 dk |
| **2 Batch gate** | birleşik tree üzerinde union affected: build, cross-module integration, E2E smoke + etkilenen tag'ler, küçük eval seti (yalnız tetiklenirse) | train / merge_group | ≤ 15 dk |
| **3 Post-merge (main)** | **FULL**: tüm unit + integration, tüm E2E (shard), cache yazımı, image build | her train merge'i | ≤ 30 dk |
| **4 Nightly / on-demand** | `--force` full, tam eval, sıfırdan + bir önceki release'ten migration testi, mutation/negative control'ler, flaky tespiti, dependency audit | cron / elle | sabaha hazır |

### A.6 FULL suite'i zorunlu kılan değişiklikler

- `pnpm-lock.yaml`, `pnpm-workspace.yaml`, root `package.json`
- `turbo.json` / package `turbo.json`, `tsconfig*` base, Vitest/Playwright/ESLint/dependency-cruiser config
- `.github/**`, `scripts/ci/**`, Dockerfile, compose, `.nvmrc`/toolchain
- DB migration ve schema tanımı, RLS policy
- authorization, authentication, tenancy, session, audit kodu
- shared kernel / `core`, `contracts`, `db`, `testing` package'ları
- module manifest / registry (modül kayıt, capability, event kataloğu)
- yeni veya silinen package, package `dependencies` değişikliği
- hiçbir package'a ait olmayan dosya (docs hariç) — **bilinmeyen = FULL** (fail-closed)
- `ci:full` etiketi (elle)

Bu seçim tek bir küçük script'te yaşamalı ve **kendisi testli olmalı** (her kural için bir pozitif, bir negatif örnek).

### A.7 Affected-only neyi kaçırır

| Kaçan hata sınıfı | Yakalayan |
|---|---|
| İki PR'ın semantik çakışması (ayrı ayrı yeşil, birlikte kırık) | Batch gate (birleşik tree) |
| Graph'ta olmayan runtime bağımlılık | Post-merge full, E2E |
| Yanlış cache hit | Nightly `--force` |
| Test sırası / paylaşılan DB state | Post-merge full, nightly |
| Model/provider davranış kayması (kod değişmeden) | Nightly eval |
| Seçim script'inin kendi hatası | Nightly full + escape kaydı |

**Yanlış beyan edilmiş graph'ı tespit:**
1. dependency-cruiser (18.9.1, MIT) ile: `package.json`'da olmayan import, `exports` dışı derin import, root'a göreli kaçış yasak; her kural pozitif/negatif testli.
2. pnpm'in izole `node_modules` yapısı + `knip` (ISC) ile kullanılmayan/eksik dependency [VERIFIED lisans/sürüm: registry].
3. **Escape metriği:** post-merge/nightly'de kırılan her testin package'ı, ilgili PR'ın affected setinde miydi? Değilse graph/FULL listesi hatasıdır ve düzeltilmeden kapanmaz.
4. Aşama 1'de birkaç hafta **shadow mode**: affected seçimi hesaplanır ama full koşulur; kaçaklar ölçülür, sonra gate'e alınır.

---

## B. Merge train / batching

### B.1 Native merge queue

| Repo | Merge queue |
|---|---|
| Personal account, private (bugün) | **Yok** |
| Organization Free/Team, private | **Yok** |
| Organization, public | Var |
| Organization **Enterprise Cloud**, private | Var |

[VERIFIED] yukarıdaki §0.1 linkleri.

Davranış [VERIFIED] ([doc](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)):
- Workflow'da `merge_group` tetikleyicisi zorunlu; yoksa required check hiç raporlanmaz.
- Her giriş için `gh-readonly-queue/...` geçici branch'i: base + öndeki PR'lar + kendisi (speculative).
- Ayarlar: build concurrency 1–100; min/max merge group 1–100; bekleme süresi ("N hazır olunca" davranışı = minimum + wait time); "only merge non-failing"; status check timeout.
- **Merge limits build'leri birleştirmez**: yalnız base'e merge'i gruplar; CI dakikasını tek başına azaltmaz.
- Fail: ilgili PR kuyruktan çıkar, arkasındakiler yeniden kurulur (klasik "bisect" değil, speculative eleme).

Organization'a geçiş + plan: Team **$4/kullanıcı/ay**, Enterprise **$21/kullanıcı/ay** [VERIFIED] https://github.com/pricing . Enterprise Cloud hesabına **$300/ay dahil compute** (≈50.000 standart Linux dakikası) [VERIFIED] https://docs.github.com/en/billing/reference/product-usage-included . Az kullanıcıda bu, sürpriz derecede rekabetçi olabilir. Tek/az seat'in self-serve satın alınabilirliği, taahhüt ve ilk-yıl indirimi koşulları **[UNVERIFIED]** — satın alma ekranından teyit edilmeli. Team planı merge queue **vermez**.

### B.2 Üçüncü parti queue'lar

| Ürün | Ücret | Batch / bisect | Personal private repo |
|---|---|---|---|
| **Mergify** | ≤5 aktif contributor private **$0**; Max $21/seat [VERIFIED] https://mergify.com/pricing | `batch_size` 1–128, fail'de batch bölme (bisect), parallel checks, monorepo scopes [VERIFIED] https://docs.mergify.com/merge-queue/batches/ , https://docs.mergify.com/merge-queue/scopes/ | 2023 tarihli Mergify yazısı private kullanıcıların kullanabileceğini söylüyor; **güncel teyit [UNVERIFIED]** https://articles.mergify.com/github-pull-request-merge-queue-faq/ |
| **Trunk** | ≤5 committer $0 (batching dahil) [VERIFIED] https://trunk.io/pricing | parallel queues, batching, anti-flake [VERIFIED] https://docs.trunk.io/merge-queue | Kurulum dokümanları organization varsayıyor; **[UNVERIFIED]** |
| **Graphite** | Queue yalnız Team $40/kullanıcı/ay ve üstü [VERIFIED] https://graphite.com/pricing | stack odaklı | Personal repo desteği yalnız ücretsiz (queue'suz) tier'da listeli |
| **Aviator** | Team $20; monorepo-aware queue Scale $50; self-host Enterprise [VERIFIED] https://www.aviator.co/pricing | var | [UNVERIFIED] |
| **bors-ng** | Repo 2024-04'te arşivlendi [UNVERIFIED, arama özeti] https://github.com/bors-ng/bors-ng | — | Önerilmez |
| **Kodiak** | Bakımsız görünüyor [UNVERIFIED] | batch yok | Önerilmez |

Üçüncü parti app private repoya yazma yetkisi alır ve ruleset'te bypass actor olur ([Mergify ruleset dokümanı](https://docs.mergify.com/merge-queue/github-rulesets) [VERIFIED]); bu bir supply-chain ve sır yüzeyidir, owner kararıdır. Mergify ile "branch must be up to date" ve native `merge_queue` kuralı kapalı olmalı [VERIFIED].

### B.3 Sürpriz: native Stacked Pull Requests

2026-10-06'da GA, **tüm github.com planlarında** [VERIFIED] https://blog.github.com/changelog/2026-10-06-stacked-pull-requests-generally-available/

- Bir stack'i merge etmek tüm katmanları **tek atomik işlemle** indirir; merge queue gerekmez [VERIFIED] https://docs.github.com/en/pull-requests/reference/stacked-pull-requests
- Actions her katmanda "base'i hedefliyormuş gibi" tetiklenir; `github.event.pull_request.stack.position/size` ile pahalı job **yalnız en üst katmanda** koşturulabilir [VERIFIED] https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/optimizing-ci-for-stacked-pull-requests
- `gh stack link` mevcut branch/PR'ları stack'e bağlar; doğrusal geçmiş zorunludur.

Bağımsız agent PR'larını "train" yapmak için kullanmak mümkün görünüyor ama **[UNVERIFIED, denenmedi]** ve riskleri var: (a) doğrusallık için rebase/force-push gerekir, branch'te hâlâ çalışan agent ile çakışır; (b) alt katmanlarda `if` ile atlanan job "success" sayılır, dolayısıyla alt PR **tek başına** batch gate'siz merge edilebilir; (c) bisect elle; (d) her katman PR gate'i yeniden koşar. Asıl değeri: **bağımlı iş zincirleri** (contract → backend → UI). Train olarak kullanımı ayrı bir PoC.

### B.4 Kendi hafif train'imiz (yedek plan)

Akış: coordinator, onaylı ve PR gate'i yeşil PR head'lerini **SHA'ya sabitleyerek** `train/N` branch'ine merge eder → `train/N → main` **train PR'ı** açar → batch gate bu PR'da koşar → yeşilse merge commit ile merge. İçerilen PR'lar commit'leri base'e ulaştığı için "merged" görünür ([indirect merges](https://docs.github.com/en/pull-requests/reference/pull-request-merges) [VERIFIED]; aynı doküman bu PR'larda kendi protection kurallarının aranmadığını da söyler). Kırmızıysa: affected bilgisine göre şüpheliyi çıkar ya da ikiye böl, yeniden koş.

`main`'e doğrudan fast-forward push yerine train PR tercih edilmeli: protection bypass gerekmez ve `main` yalnız train ile ilerlerse test edilen tree = merge edilen tree olur.

| Failure mode | Önlem |
|---|---|
| Train kurulduktan sonra PR'a push | Head SHA pin; merge öncesi karşılaştır |
| `main` başka yoldan ilerledi (hotfix) | Train'i iptal et, yeniden kur |
| Bir agent PR'ı tek başına merge eder (aynı owner kimliği) | Worker agent'larda merge komutu deny; merge yalnız coordinator |
| Flaky test masum PR'ı düşürür | Fail'de bir kez aynı SHA'da retry, flaky olarak **kaydet** |
| Coordinator çöker, yarım train | State yalnız git/PR'da; idempotent yeniden kurma |
| `GITHUB_TOKEN` ile açılan PR CI'ı otomatik başlatmaz (approval bekler), push hiç tetiklemez | Coordinator kullanıcı/GitHub App kimliğiyle çalışır [VERIFIED] https://docs.github.com/en/actions/concepts/security/github_token |
| Script büyüyüp "kendi queue framework'ümüz" olur | Sınır: conflict çözmez, paralel speculative yapmaz; ihtiyaç büyürse hazır ürüne geç |

### B.5 Speculative queue mu, batch train mi

| | Speculative per-PR queue (native) | Batch train (Mergify batch / kendi) |
|---|---|---|
| CI maliyeti | PR başına ~1 batch koşusu | Batch başına ~1 koşu (N'de 1'e yakın) |
| Fail maliyeti | Arkadakiler yeniden kurulur | Bölme/bisect turları |
| Bekleme | Düşük | Batch dolma süresi |
| Flaky'ye duyarlılık | Orta | Yüksek (tüm batch etkilenir) |
| Çok sayıda küçük, farklı package'a dokunan agent PR'ı | İyi ama runner tüketir | **Daha uygun**: çakışma ve fail olasılığı düşük, tasarruf yüksek |

Başlangıç batch boyutu 3–5, bekleme ~5 dk; fail oranına göre ayarla (öneri, ölçülecek). Migration, auth/tenancy, lockfile, CI değişikliği **tek başına (batch'e girmeden)** gider.

### B.6 Targeted test, required checks, rulesets etkileşimi

- Batch'in affected seti, batch içindeki PR'ların **birleşimidir**: base = `main` HEAD, head = birleşik commit (`TURBO_SCM_BASE/HEAD`). İçlerinden biri FULL tetikliyorsa batch FULL.
- **"Pending forever":** `paths` filtresiyle atlanan *workflow* required check'i Pending bırakır ve merge'i bloklar; `if` ile atlanan *job* "Success" raporlar [VERIFIED] https://docs.github.com/en/enterprise-cloud@latest/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
- Standart çözüm: workflow'a path filtresi koyma; her zaman koşan `changes` job'u + koşullu job'lar + **tek required aggregator job `gate`** (`if: always()`, `needs:` hepsi). `gate`, "skipped"i yalnız seçim script'i o job'un gereksiz olduğunu söylediyse kabul etmeli; `failure`/`cancelled` kırmızı. Yoksa atlanan güvenlik job'u sessizce yeşil olur.
- Ruleset'te **"require branches to be up to date" kapalı**; bu ayar seri merge darboğazının ana sebebidir. Bedeli (stale base) batch + post-merge ile karşılanır.
- Post-merge kırmızıysa: train durur, revert veya fix-forward tek sahibe atanır ("red main = stop the line").

---

## C. GitHub Actions throughput ve maliyet

### C.1 Planlar

| Plan | Dahil compute / ay | Eşzamanlı standart job | Private repoda protection |
|---|---|---|---|
| Free | $12 (≈2.000 dk) | 20 | yok |
| Pro (personal) | $18 (≈3.000 dk) | 40 | var |
| Team (org) | $18 (≈3.000 dk) | 60 | var |
| Enterprise Cloud | $300 (≈50.000 dk) | 500 | var + merge queue |

[VERIFIED] https://docs.github.com/en/billing/reference/product-usage-included , https://docs.github.com/en/actions/reference/limits . Dahil miktar artık dakika değil **dolar** olarak ifade ediliyor. Pro fiyatı ($4/ay) **[UNVERIFIED]** (yalnız ikincil kaynak).

### C.2 Dakika fiyatı [VERIFIED] https://docs.github.com/en/billing/reference/actions-runner-pricing

| Runner | $/dk |
|---|---|
| Linux 1-core | 0.002 |
| Linux 2-core x64 | 0.006 |
| Linux 2-core arm64 | 0.005 |
| Linux 4 / 8 / 16-core x64 (larger) | 0.012 / 0.022 / 0.042 |
| Linux 4 / 8-core arm64 (larger) | 0.008 / 0.014 |

Her job **yukarı tam dakikaya yuvarlanır** (çok sayıda kısa job pahalıdır). Larger runner yalnız Team/Enterprise Cloud'da ve dahil dakika kapsamı plana bağlı.

**Varsayımsal örnek (ölçüm değil):** günde 20 PR × 2 push × 12 job-dakika × 22 gün ≈ 10.560 dk ≈ $63/ay (2-core x64), dahil $18 düşülmeden. Yani bu ölçekte sorun fiyattan çok **geri bildirim süresi ve seri merge** olur. Aynı varsayımda her push full suite (ör. 40 dk) koşsaydı ≈ $211/ay.

### C.3 Self-hosted runner

- **Bugün ücretsiz** [VERIFIED] https://docs.github.com/en/billing/concepts/product-billing/github-actions . Aralık 2025'te 1 Mart 2026 için duyurulan $0.002/dk platform ücreti ertelendi; yeni tarih bulunamadı [UNVERIFIED, ikincil] https://www.runners.io/blog/does-github-charge-for-self-hosted-runners , ilk duyuru https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/ . Maliyet planında risk olarak tut.
- Güvenlik: self-hosted makine kalıcı olarak ele geçirilebilir; GitHub **ephemeral/JIT** runner önerir ve aynı donanımı yeniden kullanmanın sızıntı riskini belirtir [VERIFIED] https://docs.github.com/en/actions/reference/security/secure-use . Bu projede "güvenilmeyen kod" = agent'ın yazdığı kod + npm bağımlılıkları. Kurallar: iş başına temiz VM/container, production sırrı yok, iç ağa erişim yok, kişisel makine runner olmaz.
- Autoscaling: ARC (Kubernetes) [VERIFIED] https://docs.github.com/en/actions/reference/runners/self-hosted-runners ; Kubernetes'siz **Runner Scale Set Client** (`actions/scaleset`, MIT, public preview) [VERIFIED] https://github.com/actions/scaleset ; en sade yol: tek VPS'te JIT runner döngüsü.
- Ucuz VPS: Hetzner 2026'da iki kez zam yaptı (ikincil kaynaklar) [UNVERIFIED]; resmi ürün sayfasında paylaşımlı planlar "€5.49 / €5.99'dan", dedicated vCPU "€36.99'dan" [VERIFIED] https://www.hetzner.com/cloud ; stok ve plan eşlemesi teyit edilmeli. Güncelleme, temizlik, disk dolması ve izleme **işletim maliyeti**dir (önceki projede runner diski darboğaz olmuştu).

### C.4 Üçüncü parti runner'lar

| Sağlayıcı | Fiyat modeli | Personal account |
|---|---|---|
| Blacksmith | $0.004/dk x64, $0.0025 arm64; 3.000 dk ücretsiz [VERIFIED] https://www.blacksmith.sh/pricing | **Desteklemiyor** [VERIFIED] https://docs.blacksmith.sh/introduction/quickstart |
| Depot | $20/ay (2.000 dk dahil), aşım $0.006 [VERIFIED] https://depot.dev/pricing | Organization gerekiyor [UNVERIFIED, arama özeti] |
| Namespace | unit-minute (2 vCPU ≈ $0.002–0.003/dk), Team $100/ay [VERIFIED] https://namespace.so/pricing | Destekliyor görünüyor [UNVERIFIED] |
| Ubicloud | 2 vCPU $0.00125 (standard) / $0.002 (premium) [VERIFIED] https://www.ubicloud.com/docs/about/pricing | [UNVERIFIED] |
| RunsOn | Kendi AWS hesabında; yıllık lisans $350+ [VERIFIED] https://runs-on.com/pricing/ | [UNVERIFIED]; AWS yoksa anlamsız |

### C.5 Hız teknikleri

| Konu | Öneri |
|---|---|
| pnpm store cache | lockfile hash anahtarlı; PR cache'i yalnız o PR'ın merge ref'inde kalır, `main` cache'i PR'lardan okunur [VERIFIED, dependency-caching dokümanı] — bu yüzden post-merge cache'i ısıtsın |
| Turbo cache | A.2 |
| Docker layer cache | Image build yalnız batch/post-merge; GHA cache backend 10 GB kotasını paylaşır [UNVERIFIED] |
| PostgreSQL | service container; migration'lı template DB'den kopya |
| `concurrency` | PR ref'inde `cancel-in-progress: true`. `main`'de iptal etme; varsayılan yalnız **bir** pending run tutar ve eskisini iptal eder, gerekirse `queue: max` (100'e kadar; cancel-in-progress ile birleşmez) [VERIFIED] https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency |
| Reusable workflow | PR/batch/nightly aynı job tanımını kullansın; gate tanımı tek yerde [VERIFIED] https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows |
| Job bölme | Install maliyeti + dakika yuvarlaması nedeniyle 3–5 job; "her kontrol ayrı job" yapma |
| Draft PR | Draft'ta yalnız ucuz kontroller; agent hazır olunca ready işaretler |

---

## D. Gevşetilmeyecekler

**İlke:** Her gate **pozitif kontrol** (bilerek eklenen ihlalde kırmızı) ve **negatif kontrol** (temiz girdide yeşil) ile kanıtlanmadan "kurulmuş" sayılmaz. Gate script'i değiştiğinde kontroller yeniden koşar (bkz. `security/SECURITY_ARCHITECTURE.md` T8 mutation testi).

| Gate | Zorunlu yer | Araç adayı |
|---|---|---|
| Tenant isolation (%100) | her PR + batch + post-merge | katalog/RLS testi + iki-tenant sızıntı paketi |
| Authorization | her PR | route/tool fixture'ı olmayan CI'ı kırar |
| Migration safety | migration değişen PR + nightly | `squawk` (Apache-2.0 OR MIT) [VERIFIED registry]; expand/contract; boş + önceki release'ten apply |
| Secret scanning | her PR (tüm yeni commit'ler) | `gitleaks` CLI (MIT). `gitleaks-action` farklı lisanslı; organization'da (ücretsiz) anahtar ister [VERIFIED] https://github.com/gitleaks/gitleaks-action |
| Lisans taraması | manifest/lockfile değişince + nightly | allowlist |
| Typecheck, boundary | her PR | tsc, dependency-cruiser |
| Test-tamper | her PR | silinen test, yeni `.skip`/`.only`, düşen assertion/threshold, snapshot toplu güncellemesi, gate/CI dosyası değişikliği → insan onayı |

**Pahalı suite bütçesi**
- AI eval: (1) PR'da **ücretsiz** deterministik testler (MockProvider / kayıtlı yanıt); (2) batch'te küçük canlı set, yalnız AI yüzeyi değiştiyse; (3) nightly tam set; (4) on-demand etiket. Ayrı API key, **sağlayıcı tarafında aylık hard limit**, koşu başına maliyet kaydı, aynı girdi+prompt+model için cache, eşik ve tekrar sayısı tanımlı. Eval key'i PR'dan gelen kodun okuyabileceği genel job'lara verilmez.
- Playwright: PR'da yok (veya 2–3 dk'lık smoke), batch'te smoke + etkilenen tag, post-merge tam (shard). Otomatik retry en çok 1; retry ile geçen test flaky kaydı açar.

---

## E. Agent swarm

### E.1 Claude Code'un bugün sundukları [VERIFIED] https://code.claude.com/docs/en/agents

| Yetenek | Ne işe yarar | Sınır / not |
|---|---|---|
| Subagents | Ayrı context, `model`/`tools` seçimi, `isolation: worktree` | [worktrees](https://code.claude.com/docs/en/worktrees) |
| Worktrees | `claude -w`; `.worktreeinclude`; bağımlılık her worktree'de ayrıca kurulur; subagent worktree'leri default branch'ten açılır | port/DB adı çakışmasını repo script'i çözmeli |
| Agent view | Arka plan session'ları tek ekrandan (research preview) | |
| Agent teams | Lead + paylaşılan task list + mesajlaşma; **experimental, varsayılan kapalı**; 3–5 teammate önerisi; **worktree izolasyonu yok** | [agent-teams](https://code.claude.com/docs/en/agent-teams); teammate hook'ları `TaskCompleted` vb. |
| Dynamic workflows | Script ile çok sayıda subagent; varsayılan 16 eşzamanlı, run başına 1.000 agent | [workflows](https://code.claude.com/docs/en/workflows) |
| Projects | Coordinator konuşması + cloud thread'leri, her biri branch/PR, auto-fix; public beta | [claude-projects](https://code.claude.com/docs/en/claude-projects); plan limitini hızlı tüketir |
| Cloud sessions + Auto-fix | CI fail ve review yorumuna otomatik yanıt | [claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web); base ilerleyip conflict oluşunca webhook gelmez |
| Code Review / PR Steward | Çok agent'lı PR review; PR Steward fix push eder, merge/approve etmemek üzere tasarlanmış | yalnız **Team/Enterprise** ([code-review](https://code.claude.com/docs/en/code-review), [pr-steward](https://code.claude.com/docs/en/pr-steward)); diğer planlarda `/code-review` |
| Hooks | `Stop` hook ile "test geçmeden bitti deme" | [best-practices](https://code.claude.com/docs/en/best-practices) |

Harici orchestration framework **önerilmiyor**: yukarıdakiler + `gh` yeterli; somut bir boşluk görülmeden eklenmemeli.

### E.2 Pratik

1. **Tek sahiplik:** görev = bir package (veya açık dosya listesi) + kabul kriteri + dokunulmayacaklar. Aynı dosya ailesinde tek aktif sahip.
2. **Contract-first:** modüller arası tip/Zod şeması, event ve permission kataloğu **önce** küçük bir PR ile iner; tüketici stub/fake'e karşı yazar. Contract değişikliği tek sıradan geçer.
3. **Çakışma mıknatıslarını yok et:** elle düzenlenen merkezi registry yerine dosya-başına keşif; changelog için fragment dosyaları; migration isimleri timestamp (sıra/graph kontrolü gate'te); lockfile değiştiren PR tek başına.
4. **Coordinator:** görev dağıtır, merge sırasını ve train'i yönetir, red main'i sahiplendirir; kod yazmaz veya çok az yazar. Görev durumu issue/PR'da yaşar, sohbet hafızasında değil.
5. **Bağımsız reviewer:** yazarın context'ini görmeyen, yalnız okuma yetkili; spec + diff ile; "yalnız doğruluk/güvenlik, stil değil" (aşırı bulgu aşırı mühendislik üretir [VERIFIED best-practices]).
6. **Kanıt zorunlu:** "testler geçti" değil komut + çıktı.
7. **Küçük PR**, kısa ömürlü branch; `main`'i normal merge ile al.

### E.3 Model ve context maliyeti

| İş | Model |
|---|---|
| Arama, envanter, log özetleme | Haiku/Sonnet, read-only subagent |
| Tek modül implementasyon, test, mekanik migration, dar review | Sonnet |
| Mimari, authz/tenancy, migration tasarımı, çelişkili review | Opus |

Claude Code dokümanı teammate'ler için Sonnet önerir; agent teams plan modunda standart session'a göre yaklaşık 7 kat token kullanabilir [VERIFIED] https://code.claude.com/docs/en/costs . CLAUDE.md hedefi **200 satır altı**; uzun dosya uyumu düşürür; yola özel kurallar path-scoped rules'a [VERIFIED] https://code.claude.com/docs/en/memory .

Gerçek ölçekten bir veri noktası: Anthropic'in 16 agent'lı C compiler deneyinde (≈2.000 session, ≈$20.000) başarıyı testlerin kalitesi belirledi; tek büyük iş (Linux kernel derleme) paralelleşmedi, agent'lar aynı bug'a yığılıp birbirinin fix'ini ezdi; geç aşamada regresyonlar için sıkı CI eklendi [VERIFIED] https://www.anthropic.com/engineering/building-c-compiler . (Bu bir araştırma deneyidir; hız çarpanı olarak genellenemez.)

### E.4 Kalite riskleri

| Risk | Karşı önlem |
|---|---|
| Makul görünen ama yanlış kod | Önce kabul testi/spec; bağımsız reviewer; property/negative test |
| Test tampering (skip, zayıflatma, mock'a kaçma) | Test-tamper gate; güvenlik testleri ve gate dosyaları ayrı insan onayı; test yazan ≠ implement eden (kritik akışta) |
| Sessiz scope creep | Görevde izinli path listesi; CI "allowed paths dışı" uyarısı; diff boyutu eşiği |
| Çift/çakışan iş | Claim (issue assignee/label); bulan ikinci agent fix yazmaz, bildirir |
| Uydurma API/sürüm, gereksiz dependency | Lockfile değişikliği ayrı PR + onay; release cooldown |
| Review darboğazı (insan) | Risk sınıfı: düşük risk = gate + agent review ile merge; yüksek risk = insan |

### E.5 Swarm nerede hızlandırır

| Gerçek hız | Hız yok / risk |
|---|---|
| Contract'ı hazır bağımsız modüller | Çekirdek mimari, shared kernel |
| Test yazımı, fixture üretimi | authz/tenancy/RLS |
| Mekanik codemod/migration | Sıkı bağlı, sıralı değişiklikler |
| Paralel araştırma, review, bug triyajı | Tek kök nedenli büyük hata |
| UI ekranları (design system oturduktan sonra) | Henüz oturmamış şema/domain modeli |

Sınır insan review kapasitesi, merge hattı ve görev bağımsızlığıdır; agent sayısı değil.

### E.6 Ağır süreç yerine hafif karşılıklar

| Ağır | Hafif |
|---|---|
| Çok uzun CLAUDE.md, gerekçe arşivi içinde kural | < 200 satır + path-scoped rules; kural yerine hook/CI |
| Uzun karar defteri, her PR'da merkezi doküman güncellemesi (çakışma kaynağı) | Karar başına bir kısa ADR dosyası; otomatik changelog |
| Merkezden numara dağıtımı (karar/migration) | Timestamp/slug |
| Seri merge, up-to-date zorunluluğu, "en fazla 2 PR CI'da" | Affected gate + train + post-merge |
| Her adımda insan onayı | Risk tabanlı onay listesi |

---

## F. Önerilen pipeline

Ön koşul (her aşama): `main` korumalı, PR zorunlu, tek required check `gate`, "up to date" kapalı, merge commit, worker agent'lar merge edemez, action'lar commit SHA'ya sabit, CI'da production sırrı yok.

### Aşama 1 — ilk haftalar, 1–3 agent

| | |
|---|---|
| Setup | Personal repo + **GitHub Pro**; GitHub-hosted runner; `actions/cache`; train **yok**, auto-merge |
| PR gate | Tier 1; affected **shadow mode** (hesapla, raporla, full koş) — repo küçükken full ucuz |
| Batch | yok |
| Post-merge | FULL |
| Nightly | `--force` full, audit, (AI kodu başlayınca) eval |
| Hedef | PR geri bildirimi p50 ≤ 5 dk |
| Aşama 2'ye geçiş sinyali | PR gate p90 > 10 dk, aynı anda > 4–5 açık hazır PR, haftada ≥1 "birlikte kırdı" olayı |

### Aşama 2 — ~10 paralel agent

| | |
|---|---|
| Setup | Affected gate açık (escape metriği temizse); signed remote cache (yalnız `main` yazar); **train** |
| Train seçimi (tercih sırası) | 1) **Mergify Free** — önce 1 günlük PoC: personal private destek, batch/bisect, app izinleri. 2) App istenmiyorsa/desteklemiyorsa: **organization + Enterprise Cloud native merge queue** ($21/seat; satın alma koşulu teyitli). 3) Ücret ve app ikisi de reddedilirse: B.4 küçük train-PR script'i. Stacked PR yalnız bağımlı zincirler için |
| PR gate | Tier 1 affected + tam güvenlik seti |
| Batch | Tier 2, batch 3–5 |
| Post-merge | Tier 3 |
| Nightly | Tier 4 |
| Hedef | PR p50 ≤ 5 / p90 ≤ 10 dk; ready→merged p50 ≤ 30 dk; post-merge ≤ 30 dk |
| Runner | Dakika/kuyruk verisi gerektirirse: ephemeral self-hosted VPS (personal repoda çalışır) veya organization ile üçüncü parti |

### Aşama 3 — daha büyük ekip

| | |
|---|---|
| Setup | Organization; CODEOWNERS; native queue (Enterprise Cloud) veya Mergify Max; `merge_group` |
| PR gate | aynı + risk yollarında zorunlu insan review |
| Batch | paralel/speculative; package scope'lu kuyruk |
| Post-merge | full + otomatik staging deploy |
| Nightly | full + eval + mutation + performans |
| Değerlendir | coverage tabanlı TIA, Nx'e geçiş yalnız ölçüm gerektirirse; ARC yalnız Kubernetes zaten varsa |

### İzlenecek metrikler

| Metrik | Tanım | Alarm (başlangıç önerisi) |
|---|---|---|
| Queue time | job oluşturuldu → runner başladı | p90 > 2 dk |
| Time-to-green | son push → `gate` yeşil | p90 > 10 dk |
| Ready-to-merge | PR ready → merged | p50 > 30 dk |
| Rerun rate | elle tekrar / toplam run | > %5 |
| Flaky rate | aynı SHA'da fail→pass | > %1; flaky test 48 saatte düzeltilir/karantina (güvenlik testi karantinaya alınamaz) |
| Batch fail / bisect oranı | | > %15 ise batch küçült |
| Main red süresi | | > 1 saat/gün |
| Escape sayısı | affected'ın kaçırdığı | > 0 her biri incelenir |
| Cost per merged PR | (Actions + eval API + agent token) / merged PR | trend |
| Agent idle | CI beklerken boş geçen süre | trend |

---

## Açık noktalar / [UNVERIFIED]

1. Mergify ve Trunk'ın **personal account private repo** ile bugün çalışması; agent commit'lerinin "active contributor" sayımı.
2. Enterprise Cloud'un az seat ile self-serve satın alma, taahhüt ve indirim koşulları.
3. GitHub Pro güncel fiyatı.
4. Stacked PR'ların bağımsız PR train'i olarak davranışı (PoC).
5. Self-hosted runner platform ücretinin geleceği.
6. Hetzner güncel plan fiyatları/stok.
7. Tüm süre hedefleri, batch boyutu ve maliyet örneği ölçülmedi.

## Owner'ın vereceği kararlar

1. GitHub Pro alınsın mı (öneri: evet, ilk gün).
2. Train için sıra: Mergify app'ine private repo yetkisi mi, organization + Enterprise Cloud mu, kendi script'imiz mi.
3. Remote cache: Vercel mi, self-host mu, yalnız `actions/cache` mi (öneri: başlangıçta `actions/cache`).
4. Self-hosted runner ne zaman (öneri: ölçüm göstermeden değil).
5. AI eval aylık bütçe tavanı.
