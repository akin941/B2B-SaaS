# CI Kapıları

İş akışı: `.github/workflows/ci.yml`. Her `pull_request` (hedef `next` veya `main`) ve her `push` için koşar. `push` koşumları iptal edilmez ve sırada birbirinin yerini almaz (bir commit'i gören tek koşum olabilir); yalnız eskiyen PR koşumları iptal edilir.

## Branch protection'ın isteyeceği durum kontrolleri

| Dal | Zorunlu kontrol adı |
|---|---|
| `next` | `gate` |
| `main` | `gate`, `promotion-guard` |

Adlar sözleşmedir; değiştirmek koruma ayarını da değiştirmeyi gerektirir. Kontrolün kaynağı olarak GitHub Actions seçilmelidir.

## `gate`

`typecheck`, `lint` (ESLint ve Prettier), `boundaries`, `test`, `ci-selftest` (CI betiklerinin kendi testleri), `test-tamper`, `secret-scan` ve `supply-chain` (bağımlılık politikası ve SBOM) işlerinin sonucunu toplar. Yalnız hepsi `success` ise yeşildir; `skipped`, `cancelled`, `failure` ve eksik sonuç kırmızıdır. Yeni bir iş `gate.needs` listesine girmezse yapı testi kırılır.

`push` koşumlarında bu iş `gate (push)` adıyla görünür: birleşme sonucunu değil dalı sınadığı için PR'ın `gate` kontrolünün yerine geçmemelidir.

## `promotion-guard`

Yalnız `main` hedefli PR'larda karar verir. Kritik yola (`scripts/ci/critical-paths.txt`) dokunmayan **ve** test kurcalama denetiminde bulgusu olmayan fark geçer. Ötekiler `owner-approved` ister. Denetim sonucu yoksa veya okunamıyorsa kontrol, etiket olsa da kırmızıdır.

**Onay nasıl verilir:** depo sahibi `owner-approved` etiketini **son commit'ten sonra** ekler. Kritik ya da bulgulu bir değişiklik yalnız bu etiketleme olayının başlattığı koşumda yeşil olur. Sonraki her olay (yeni commit, yeniden açma, etiket kaldırma, başka bir etiket ekleme) kontrolü yeniden kırmızıya çevirir; etiket kaldırılıp yeniden eklenmelidir. Betik ayrıca GitHub API'sinden etiketin hâlâ PR'da olduğunu ve PR'ın son commit'inin değerlendirilen commit olduğunu doğrular (eski bir koşumun yeniden çalıştırılması geçmez); API hatasında kırmızıdır.

**Neye bakılır:** PR'ın kendi farkı (`base...head`) ile birleşmenin hedef dalda değiştireceği dosyaların birleşimi.

**Hangi kurallarla:** iş akışı önce hedef commit'in koşucusunu (`run-promotion-guard.sh`), sonra PR'ınkini başlatır; ikisi de geçmelidir. **Her koşucu yalnız yanındaki dosyalarla karar verir** (sınıflandırma listesi, `test-tamper.ts`, karar betiği): bir sürüm ötekinin betiklerini çağırmaz, bu yüzden bir betiğin adını ya da argümanlarını değiştirmek hedef dalın koşucusunu bozmaz. Hedef commit'te koruyucu dosyalarından biri yoksa (ilk terfi dahil) onay şarttır; eksik dosyaların yanında değişikliğin kritik yolları ve bulguları da listelenir.

**Test kurcalama denetimi burada yeniden koşar** (PR farkı için ve birleşme farkı için, `GITHUB_TOKEN` verilmeden), `test-tamper` işinin çıktısına güvenmez. Listede `hard` bulgular en üstte, sonra silinen veya zayıflayan testler, en sonda `gate-file` gelir; her satırda düzey, listeden önce kural başına sayı yazar. Sonuç hiç verilmezse (denetimden önceki koşucu) yalnız onaylı koşum geçer.

**Denetimin TypeScript'i:** hedef commit'in `package.json`'ında yazan sürüm `npm pack` ile indirilir, SHA-512 özeti **hedef commit'in `pnpm-lock.yaml`'ındaki** özetle karşılaştırılır; uymazsa veya girdi yoksa kırmızıdır. PR'ın kurulumu bu işte çalışmaz. Hedefte tam sürüm yoksa (ilk terfi) PR'ın sürümü PR'ın lockfile'ına karşı doğrulanır ve onay şart olur.

`main` dışındaki PR'larda iş `promotion-guard (not applicable)` adıyla görünür, engel oluşturmaz ve kritik yolları iş özetine (job summary) yazar (`report-critical.sh`; varsa hedef daldaki kopyası koşar). Sınıflandırma hem PR'ın hem hedef commit'in listesiyle yapılır; sınıflandırılamayan değişiklik kritik sayılır. `push` koşumlarında bir şey yapmaz.

## Test kurcalama denetimi (`test-tamper`)

`scripts/ci/test-tamper.ts`; yeni bağımlılık yoktur, test çağrılarını TypeScript derleyici API'si ile bulur (string ve yorum içindeki metin sayılmaz, biçimlendirme çağrıyı gizlemez).

**Ne karşılaştırılır:** `base` ile `head`'in ortak atası → `head`. PR'da PR'ın iki ucu; `next`/`main` push'unda push'tan önceki commit (yoksa bir önceki commit); diğer dallarda `next` ile ortak atadan itibaren, yerelde commit edilmemiş dosyalar dahil. Karşılaştıracak bir şey bulunamazsa, klon sığsa veya ref bilinmiyorsa kırmızıdır (çıkış 2). Elle: `node scripts/ci/test-tamper.ts --base <ref> --head <ref>`.

**`hard` (her yerde kırmızı; yalnız farkta **eklenen** sayılır):**

| Kural | Ne |
|---|---|
| `test-switched-off` | test dosyasına veya test yardımcısına (`__tests__/`, `test/`, `tests/`) eklenen `.only`, `.skip`, `.todo`, `.fails`, `.fixme`, `skipIf`/`runIf`, `xit`/`xtest`/`xdescribe`, `fit`/`fdescribe`, `{ skip/only/todo/fails }` seçeneği (aynı dosyada tanımlı nesne dahil), `ctx.skip()`/`context.skip()`, hesaplanan üye (`it[x]`), gövdesiz test. İçe aktarılan yardımcılarda değeri sayı olan seçenek (`{ skip: 10 }` sayfalama) anahtar sayılmaz. `vitest.setup.*` da taranır. Zaten atlanmış bir testin yalnız adını değiştirmek bulgu değildir |
| `test-commented-out` | yorum satırına alınmış test çağrısı |
| `failure-ignored` | workflow, `scripts/ci/` betiği veya `package.json` script'ine eklenen `\|\| true` (`\|\| :`, `\|\| exit 0`) ya da `continue-on-error` |
| `pass-with-no-tests` | testi olan bir paketin script'ine eklenen `--passWithNoTests` |

**`needsOwner` (PR'ı `next`'e girişte durdurmaz; `main`'e terfide owner onayı ister):** `test-file-removed` (silinen veya adı değişen test dosyası), `fewer-tests` (dosyadaki test sayısı, `each` tablo satırları dahil, azaldı), `fewer-assertions` (`expect`/`assert` çağrısı azaldı), `conditional-test` (test gövdesine erken `return` ya da test çağrısının çevresine koşul eklendi); bu iki kural iki tarafta da aynı başlığı taşıyan testlerde test test, diğerlerinde dosya toplamıyla karşılaştırır, `test-symlink`, `lowered-threshold` (`MIN_*` sabitleri, coverage eşikleri, `*threshold*.json|yaml`), `allowlist-entry`, `gate-file` (kapı dosyası; `package.json`'da bağımlılık dışındaki değişiklik dahil), `snapshots-bulk` (5'ten fazla snapshot dosyası), `snapshots-without-source`.

Bulgular çıktıya, iş özetine (job summary), uyarı notu (annotation) olarak ve `dist/test-tamper.json` dosyasına yazılır.

**İstisna yoktur.** `hard` bulgu `next`'e giren her PR'ı durdurur (`test-tamper` işi `gate` içindedir; `gate` `main`'de de zorunludur); yolu değişikliği geri almaktır. `promotion-guard` içinde ise `hard` bulgular owner etiketiyle onaylanabilir: hedef daldaki eski bir kopyanın yanlış alarmı terfiyi sonsuza dek kilitlemesin diye (koordinatör kararı, iki inceleme de doğruladı). `needsOwner` bulgusunu yalnız depo sahibi kabul eder. Yanlış alarm, betiğin kendisi düzeltilerek giderilir (kritik yol).

**Test fonksiyonu sayılanlar:** çatıların adları; hangi modülden gelirse gelsin test adı gibi okunan adlı içe aktarımlar (`dbTest`, `describeWithDb`); `import * as x` yalnız test çatısı (`vitest`, `node:test`, `@playwright/test`) veya adı/yolu test yardımcısı olduğunu söyleyen modüller için ve yalnız test fonksiyonu üyeleri (`x.it`).

**Sınırlar (bağımsız inceleme yakalamalıdır):** aynı sayıda doğrulamayla daha zayıf bir eşleştirici (`toBe` yerine `toBeDefined`), değiştirilen beklenen değer, inline snapshot düzenlemesi, test edilen kodun mock'lanması, bir kaynak değişikliğinin yanında güncellenen birkaç snapshot dosyası. Ayrıca döngüyle üretilen testlerin azalması ve alışılmadık bir adla içe aktarılan test fonksiyonu görülmez.

## Sır taraması (`secret-scan`)

`scripts/ci/secret-scan.ts`; motor sabit sürümlü `gitleaks` (MIT, `scripts/ci/gitleaks.ts`). Sürüm arşivi her kullanımdan önce SHA-256 ile doğrulanır; arşiv yoksa veya özet tutmuyorsa kırmızıdır. Tarama ağa çıkmaz; indirme yalnız `pnpm gitleaks:install` ile olur (token gerekmez).

- **Ne okunur:** izlenen dosyalar (index ve çalışma ağacı) ve aralıktaki her commit'in eklediği veya değiştirdiği dosyalar, dosya adları, commit mesajı ve commit başlığı (author/committer adı ve e-postası), aralıktaki commit'leri gösteren annotated tag'lerin mesajı. Eklenip sonra silinen sır da bulgudur. **Dokümantasyonda sır biçimli örnek metin yazılmaz;** kalıp sözle anlatılır (kapı ilk gerçek koşusunda koordinatörün kendi ilerleme notunu bildirdi). İçerik git'ten doğrudan okunur: `.gitattributes`, `.gitleaksignore`, `.gitleaks.toml`, `gitleaks:allow` yorumu ve gitleaks'in dosya adı istisnaları taramayı etkilemez. gitleaks büyük dosyayı parça parça okurken sınırdaki değeri kaçırdığı için içerik ona 48 KB'lık, 8 KB örtüşen parçalar halinde verilir.
- **Aralık** (`git-range.ts`): PR'da `base..head`; `next`/`main` push'unda bütün geçmiş (squash commit mesajı dahil); diğer dallarda ve yerelde `next` ile ortak atadan itibaren; o da yoksa bütün geçmiş. `push` olayında ayrıca `github.event.before` klonda varsa ondan itibaren olan commit'ler de okunur. Sığ (shallow) klon veya bilinmeyen ref hatadır.
- **Kurallar:** `secret-rules.toml` (depo kuralları; her birinin testte pozitif örneği vardır) ve ayrıca gitleaks'in varsayılan kuralları. Parola adları (`PGPASSWORD`, `*_PASSWORD`, `password:`, `*_PASS`, `pwd`), SQL `PASSWORD '…'` ve `Authorization: Basic/Bearer` 8 karakterden itibaren aranır; `<password>`, `changeme`, `example`, `${…}` gibi yer tutucular bulgu değildir. Adı açıkça parola olan atamalarda (ortam değişkeni, `_PASS` ile biten adlar, YAML anahtarı, SQL) değerin harf/rakam karışımı istisna sağlamaz; yalnız kaynak dosyalarda (`.ts`, `.js`) tırnaksız bir değişken adı ya da fonksiyon çağrısı ifade sayılır; başka dosyalarda parantezli değer de bulgudur. `.ts`/`.js` dosyalarındaki bu istisna yorumların ve template string'lerin (ör. gömülü YAML) içinde de geçerlidir: orada tırnaksız yazılan camelCase veya noktalı bir değer raporlanmaz. `.env*` (`.env.example` dışında) ve `.secrets/` altındaki dosyalar da bulgudur.
- **Çeviri dosyaları** (yalnız `apps/**` ve `modules/**` içindeki `**/locales/**` ve `**/i18n/**` altındaki `.json`): **rakam içermeyen** bir değer için yalnız ada bakan atama kuralları (parola ya da anahtar adına verilen değer) uygulanmaz; sağlayıcı biçimleri, private key, URL parolası ve gitleaks'in entropi kuralı aynen uygulanır.
- **Çıktı** değeri hiçbir zaman yazmaz: dosya, satır, commit, kural.
- **Sınırlar:** sıkıştırılmış veya şifrelenmiş içerik açılmaz. Öneksiz belirteçler (ör. Cloudflare, Hetzner) yalnız yanlarındaki addan tanınır. 8 KB'tan uzun tek bir değer parça sınırında bölünebilir. Tag push'u bu iş akışını başlatmaz: eski bir commit'e sonradan eklenen tag'in mesajı ancak bütün geçmiş taramasında okunur.

**İstisna eklemek** (yalnız yanlış alarm için): `node scripts/ci/secret-scan.ts --hashes` çıktısındaki özetle `scripts/ci/secret-allowlist.txt` dosyasına `<yol> <kural> <sha256> <gerekçe>` satırı eklenir (commit mesajı için yol `commit-message`). Yalnız yol veya yalnız kural istisnası yoktur; izlenen dosyalarda ve geçmişte hiçbir bulguya uymayan satır kırmızıdır. `forbidden-file` bulgusunun istisnası yoktur.

## Bağımlılık politikası (`dependency-policy`)

`scripts/ci/dependency-policy.ts`:

- **Ortam:** ayarları ezen `pnpm_config_*` / `npm_config_*` değişkeni varsa kırmızı (`gate.sh` bunu her adımdan önce de denetler).
- **pnpm ayarları** (dosyada ve etkin yapılandırmada): `minimumReleaseAge` ≥ 4320 ve strict, `saveExact`, `strictDepBuilds`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, `verifyDepsBeforeRun: error` (`pnpm run` kendiliğinden kurup lockfile'ı düzeltemez). `pnpm-workspace.yaml` yalnız izinli anahtarları taşır (`pnpm-env.ts` içindeki `WORKSPACE_KEYS`); başka her anahtar kırmızıdır. `allowBuilds` ve `patchedDependencies` girdisi gerekçe yorumu ister; yama dosyası `patches/` altında olmalıdır. `.pnpmfile.*` yasaktır. Ortamda `verify_deps_before_run` yalnız `false` veya `error` olabilir.
- **Belirteçler:** dış bağımlılık tam sürüm, workspace bağımlılığı `workspace:*`.
- **Lockfile:** manifestlerle uyumlu; her paket npm registry'den ve sha512 özetli.
- **Lisans:** `license-allowlist.json`. Listede olmayan veya bilinmeyen lisans kırmızı. İstisna paket adı, tam sürüm, lisans ve gerekçe ister; MPL yalnız `devOnly` (gönderilmeyen geliştirme aracı) olabilir ve üretim bağımlılığı çıkarsa kırmızıdır. Lockfile'da olup bu platformda kurulmayan her paketin `exceptions` içinde adı, tam sürümü, lisansı ve gerekçesiyle bir girdisi olmalıdır (`lightningcss` platform derlemeleri için tek `family` girdisi); çıktı bunları tek tek listeler. Audit koştuğunda bu lisanslar registry'den (`pnpm view`) doğrulanır; alınamazsa kırmızıdır (registry yanıt vermezse kalan sorgular denenmez; registry'de olmayan bir sürüm yalnız o paketi kırmızı yapar). `packageManager` veya bir aracın sürümü yükseltildiğinde girdiler de güncellenir.
- **Bilinen açıklar:** `pnpm audit`, `high` ve `critical` kırmızı. Manifest, lockfile, `.npmrc`, lisans listesi veya istisna dosyası değiştiyse (ve aralık bütün geçmişse) koşar; koşmadığında çıktıda `audit NOT RUN` yazar. Registry'ye ulaşılamazsa kırmızıdır. Gecelik koşum H-05'te eklenecek. İstisna: `audit-exceptions.txt` içinde `<GHSA> <YYYY-AA-GG> <gerekçe>`; süresi geçen, 90 günden uzun veya artık raporda olmayan bir açığa ait satır kırmızıdır.
- **Çıktı:** URL içindeki kullanıcı bilgisi maskelenir; tam sürüm olmayan belirteç yazılmaz.
- **Rapor:** bağımlılık değiştiren commit'leri listeler, `chore(deps)` olmayanları işaretler (engellemez).

## SBOM

`pnpm sbom:generate` CycloneDX dosyasını `dist/sbom/ai-business-os.cdx.json` olarak yazar; boş, okunamayan veya `apps/*` üretim bağımlılıklarından biri eksik dosya kırmızıdır. CI `sbom` adlı artifact olarak yükler. İmzalı imaj SBOM'u H-12'dedir.

## Modül sınırını atlatan yüklemeler

`apps/**`, `packages/**`, `modules/**` içinde ESLint şunları reddeder: değişkenli `import()`/`require`, doğrudan çağrı dışında `require`, `node:module`/`vm`/`worker_threads`/`child_process`, `createRequire`, `getBuiltinModule`, `eval`, `new Function`, global `Worker`/`SharedWorker` (bir kütüphaneden gelen `Worker` sınıfı serbesttir; `globalThis`/`self`/`window`'dan parçalayarak almak ve bu nesnelere başka ad vermek de reddedilir). `require` adının dolaylı kullanımı ve `module` üyeleri CommonJS dosyalarında (`.cjs`, `.cts`) tümüyle, diğerlerinde yalnız yükleme biçimleriyle reddedilir. Bu dizinlerde `eslint-disable` yorumları **hiçbir kural için** çalışmaz (`noInlineConfig`); gerçek bir ihtiyaç `eslint.config.js` değişikliğiyle (kritik yol) karşılanır. Bu bir statik denetimdir, sandbox değildir: takma adla erişim (ör. `const p = process`) yakalanmayabilir. `boundaries` adımı ayrıca denetlenmeyen üretilmiş klasörlerde izlenen kaynak dosyayı reddeder.

## Kalan riskler (tedarik zinciri kapıları)

- Tarama push'tan sonra koşar: sızan sır artık herkese açıktır; silmek yetmez, **iptal edilip yenilenmelidir**.
- İzin listesi değerin SHA-256 özetini yayımlar; kısa bir parolanın özeti tahmin edilebilir. Listeye eklemeden önce değeri iptal edin.
- Kodlanmış, bölünmüş veya sıkıştırılmış sırlar kaçabilir.
- Bir paket lisansını yanlış beyan edebilir.
- Sonradan yayımlanan açıklar, gecelik koşum (H-05) gelene kadar görülmez.
- Depo sahibi GitHub'ın kendi secret scanning ve push protection ayarlarını depo ayarlarından açmalıdır.

## İstisnaları kim onaylar

Kurallar, izin listeleri, istisna dosyaları ve kapı betikleri `scripts/ci/**` altındadır, yani kritik yoldur (her değişiklik `test-tamper`'da `gate-file` bulgusudur): değişiklik ayrı güvenlik incelemesi ister ve `main`'e yalnız depo sahibinin `owner-approved` etiketiyle geçer. PR'da kapılar **PR'ın kendi** betik ve kural dosyalarıyla koşar: bir PR kendi kapısını değiştirebilir; kapı dosyalarının kritik yol olmasının nedeni budur.

## Kurtarma

Koruyucu betiklerin adını veya argümanlarını değiştirmek onay yolunu kilitlemez: her koşucu kendi dosyalarıyla karar verir, yeni ad hedef dalda olmadığı için onay ister ve tek terfide geçer (testle kanıtlı: `promotion-guard.test.ts`). Kilit, hedef daldaki koruyucunun **kendisi çöküyorsa** oluşur. O durumda yalnız depo sahibi şu adımları izler:

1. `gate`'in yeşil ve incelemelerin temiz olduğunu kontrol eder.
2. `main`'in zorunlu kontrollerinden yalnız `promotion-guard`'ı çıkarır.
3. Yalnız o bir PR'ı birleştirir.
4. Kontrolü hemen geri koyar ve sonraki PR'da göründüğünü doğrular.

## Yerelde çalıştırma

Taze bir klonda ilk `pnpm test`, sabit sürümlü gitleaks arşivini github.com'dan indirir (SHA-256 ile doğrulanır, `node_modules/.cache/gitleaks/` altında kalır). Ağ yoksa arşivi başka bir yerden getirip `GITLEAKS_ARCHIVE=<yol>` verin; özet yine doğrulanır.


```sh
pnpm install --frozen-lockfile     # önce: pnpm run kendiliğinden kurmaz
pnpm gate                          # tüm adımlar
bash scripts/ci/gate.sh lint format   # seçili adımlar
```

CI aynı betiği kullanır. Betik Turborepo'yu her zaman zorlar (`TURBO_FORCE=true`) ve CI önbellek saklamaz; başka bir commit'in sonucu kanıt sayılmaz.

pnpm yalnız Corepack ile, `packageManager` alanındaki sürümden etkinleştirilir (Node 26 Corepack içermez; CI sabit sürümünü kurar ve doğrular). Kendini pnpm 12'ye yükselten bir pnpm 10, Turborepo'nun çalıştıramadığı bir taslak dosya bırakır (`Exec format error`).

## Branch protection için gereken ayarlar

Bunlar olmadan kontroller yalnız tavsiyedir:

- `next` ve `main` için PR zorunlu; yöneticiler dahil hiç kimse için atlama (bypass) yok.
- Force-push ve dal silme kapalı.
- `main` için `gate` ve `promotion-guard`, `next` için `gate` zorunlu; her kontrolün kaynağı GitHub Actions.

## Kalan riskler (dürüst sınırlar)

- `pull_request` iş akışı PR'daki sürümüyle koşar. `ci.yml`'yi değiştiren bir PR `promotion-guard`'ı (hedef dal kopyasının çağrılması dahil) ve `gate`'i boşaltabilir; bunu yalnız inceleme yakalar.
- Fork PR'ları kendi iş akışı kopyalarını salt okunur token ile çalıştırır: fork PR'ındaki yeşil `gate` hiçbir zaman birleştirme gerekçesi olamaz; fork PR'ları otomatik birleştirilmez.
- Hedefi değiştirilen PR (`main` → `next`) eski hedefe göre hesaplanmış `gate` sonucunu korur.
- Tek hesap sınırı: hesabı kullanan herkes etiketi ekleyebilir, branch protection'ı değiştirebilir veya kontrol sonucu yazabilir. İkinci bir kimlik veya GitHub App bu kuralları teknik zorlamaya çevirir. `promotion-guard` yanlışlıkla terfiyi engeller, kasıtlı aşmayı engelleyemez.
