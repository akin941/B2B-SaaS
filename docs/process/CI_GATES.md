# CI Kapıları

İş akışı: `.github/workflows/ci.yml`. Her `pull_request` (hedef `next` veya `main`) ve her `push` için koşar. `push` koşumları iptal edilmez ve sırada birbirinin yerini almaz (bir commit'i gören tek koşum olabilir); yalnız eskiyen PR koşumları iptal edilir.

## Branch protection'ın isteyeceği durum kontrolleri

| Dal | Zorunlu kontrol adı |
|---|---|
| `next` | `gate` |
| `main` | `gate`, `promotion-guard` |

Adlar sözleşmedir; değiştirmek koruma ayarını da değiştirmeyi gerektirir. Kontrolün kaynağı olarak GitHub Actions seçilmelidir.

## `gate`

`typecheck`, `lint` (ESLint ve Prettier), `boundaries`, `test`, `ci-selftest` (CI betiklerinin kendi testleri), `secret-scan`, `supply-chain` (bağımlılık politikası ve SBOM) ve `db-integration` (veritabanı testleri ve migration denetimi) işlerinin sonucunu toplar. Yalnız hepsi `success` ise yeşildir; `skipped`, `cancelled`, `failure` ve eksik sonuç kırmızıdır. Yeni bir iş `gate.needs` listesine girmezse yapı testi kırılır.

`push` koşumlarında bu iş `gate (push)` adıyla görünür: birleşme sonucunu değil dalı sınadığı için PR'ın `gate` kontrolünün yerine geçmemelidir.

## `db-integration`

`scripts/ci/db-integration.sh`: Compose veritabanını `-ci` ile biten bir projede başlatır, `pnpm test:db` ve `pnpm db:check --base <taban>` koşar. Taban: PR'da hedef dal; `next` veya `main`'e `push` sonrasında push'tan önceki commit (`github.event.before`, çözülemezse hata); diğer dallarda `origin/next`. Hata olursa container loglarını basar, her durumda ortamı siler. Geçmişin tamamı gerekir (`fetch-depth: 0`); bilinmeyen ref veya sığ klon hatadır. Migration kuralları: [infra/README.md](../../infra/README.md).

## `db:check` kuralları

**Migration ekleyen PR**, birleştirilmeden önce güncel hedef dalın üzerine alınır (rebase) ve `gate` yeniden koşar; bunu koordinatör yapar. Aksi hâlde daha eski zaman damgalı bir dosya sonradan birleşebilir: o dosyayı görmemiş, yenisini uygulamış veritabanları sonraki her migration'ı reddeder. `push` koşumu bunu ancak birleştikten sonra yakalar.

**Kırmızı olanlar (önceki sürüme göre):** silinen veya yeniden adlandırılan nesne; değişen tip; yeni zorunluluk veya kısıt; adı aynı kalıp tanımı değişen ya da silinen unique/primary key/exclusion; kaybolan varsayılan değer (nullable sütunda da); değişen fonksiyon argümanları veya sonuç tipi; policy, `CHECK` veya varsayılan değerin kullandığı fonksiyonun tanımı; mevcut tabloda yeni, değişen ya da silinen trigger veya rule; geri alınan yetki; açılan, zorlanan veya daraltılan RLS; her şemada `security_invoker = true` olmayan veya `scripts/ci/check-migrations/allowed-views.txt` içinde listelenmeyen view ve her materialized view.

**Ek açıklamalar** dosyanın başındaki satırlardır (ilk başka satırdan sonrası okunmaz): `-- contract: …`, `-- isolation: …`, `-- supersedes: …`. Bir dosyada `contract` veya `isolation`'dan yalnız biri bulunur; ikisi de gerekiyorsa iki dosyaya bölünür. `supersedes` ikisinden biriyle birlikte yazılabilir.

**İzolasyon kuralı (RLS'li mevcut tabloda; yeniden adlandırılsa da).**

| Değişiklik | Kural |
|---|---|
| RLS kapatma veya `FORCE` kaldırma | Reddedilir; hiçbir açıklama kabul ettiremez |
| Herhangi bir policy'nin eklenmesi, değiştirilmesi, yeniden adlandırılması, silinmesi (permissive veya restrictive) | `-- isolation: <önceki migration> covers policy app.t.ad -- <gerekçe>` |
| Bir policy'nin kullandığı fonksiyonun değişmesi | Aynı `isolation` açıklaması (`covers function app.f()`) |
| Diğer her şey | `contract` |

`contract` hiçbir izolasyon değişikliğini kabul ettirmez. Kabul edilen izolasyon değişiklikleri logda ve iş özetinde ayrı başlık altında listelenir. **Açıklama, genişletilmiş bir policy'yi kabul edilebilir yapmaz:** son durumu katalog sızıntı kapısı (H-09) yargılar; H-09 birleşmeden hiçbir ürün tablosu eklenmez. Yeni bir tabloyu RLS, `FORCE` ve policy ile kurmak açıklama gerektirmez.

**Contract (bilinçli kaldırma) ve `isolation` sözdizimi:** `-- <contract|isolation>: <migration dosyası> covers <tür> <ad>[; <tür> <ad>] -- <gerekçe>`. Dosya hedef dalda veya aynı değişiklikte daha önceki bir migration'dır. Türler: `table`, `foreign table`, `view`, `materialized view`, `sequence`, `composite type` (hepsi `şema.ad`); `column şema.tablo.sütun`; `constraint şema.tablo.ad`; `index şema.ad`; `function şema.ad(tipler)`; `type şema.ad` (enum, domain); `trigger`, `rule`, `policy` `şema.tablo.ad`; `schema ad`. Yalnız yazılan nesnelerin bulguları kabul edilir (`db:check` eksikleri yazdırır); kendi dosyasının yaptığı hiçbir şeyle eşleşmeyen bir ad hatadır. Aynı nesneyi yeniden değiştiren her dosya kendi açıklamasını taşır. Kabul edilenler her koşumda loga ve CI iş özetine yazılır.

**Sırası bozulan migration** (eski damgalı dosya `A`, yeni damgalı `B`'den sonra hedef dala ulaştıysa). `A` silinmez, yeniden adlandırılmaz, değiştirilmez. Tek onarım yolu:

1. Zaman damgası hepsinden sonra olan yeni bir dosya `C` eklenir; başında `-- supersedes: <A dosyasının adı> -- <gerekçe>` satırı bulunur; `C` bir şey kaldırıyorsa altına `contract` satırı yazılır.
2. `C`, `A`'nın yaptığını **idempotent** biçimde yapar (`IF NOT EXISTS`, koşullu `DO`): `A`'yı uygulamış veritabanında da uygulamamış olanda da aynı şema çıkmalıdır.
3. Koşucu `A`'yı yalnız sırası geçmiş olduğu veritabanında atlar ve bunu loglar; sırası gelen veritabanında yine uygular. `db:check`, `A`'sız veritabanını ayrıca kurup aynı şemaya ulaştığını doğrular (sütun sırası hariç).
4. PR kritik yoldadır; inceleyen `C`'nin `A`'yı gerçekten karşıladığına (veri değişiklikleri dahil) bakar.

İşaret silmeyi gizleyemez: `A` depoda durmak zorundadır (yoksa `db:check` ve koşucu reddeder). `A`'ya bağımlı bir sonraki migration varsa onarım ondan önce yapılmalıdır.

**Taban ve ilk koşum:** taban, denetlenen commit'in kendisiyse hiçbir şey karşılaştırılmayacağı için `db:check` hata verir (çıkış 2); istisna: commit edilmemiş migration değişikliği, tabanda hiç migration olmaması ya da `next`/`main` dışında, kendi commit'i olmayan bir dalın `push` koşumu ("nothing to check" yazılır). Kendi commit'i olmayan bir kopyada `DB_CHECK_BASE=HEAD~1 GATE_DB=1 pnpm gate`. Çıkış kodu: 1 bulgu, 2 denetlenemedi.

**Sınırlar.** `db:check` yalnız kataloğa bakar; şunları görmez: değişen view sorgusu; policy, `CHECK` ve varsayılan değerin kullanmadığı fonksiyonların gövdesi (trigger fonksiyonları dahil); değişen (kaldırılmayan) varsayılan değer; silinen unique olmayan index; mevcut veriye veya kilitlere bağlı hatalar. Bootstrap dosyası `initdb/per-database/database.sql` önceki sürümle karşılaştırılmaz. `app_owner` her korumayı kaldırabilir: denetimi aldatmak için yazılmış bir migration'ı yalnız inceleme yakalar.

**Kural:** katalog sızıntı kapısı (H-09) birleşmeden hiçbir ürün tablosu eklenmez.

## `promotion-guard`

Yalnız `main` hedefli PR'larda karar verir. Kritik yola (`scripts/ci/critical-paths.txt`) dokunmayan fark geçer.

**Onay nasıl verilir:** depo sahibi `owner-approved` etiketini **son commit'ten sonra** ekler. Kritik bir değişiklik yalnız bu etiketleme olayının başlattığı koşumda yeşil olur. Sonraki her olay (yeni commit, yeniden açma, etiket kaldırma, başka bir etiket ekleme) kontrolü yeniden kırmızıya çevirir; etiket kaldırılıp yeniden eklenmelidir. Betik ayrıca GitHub API'sinden etiketin hâlâ PR'da olduğunu ve PR'ın son commit'inin değerlendirilen commit olduğunu doğrular (eski bir koşumun yeniden çalıştırılması geçmez); API hatasında kırmızıdır.

**Neye bakılır:** PR'ın kendi farkı (`base...head`) ile birleşmenin hedef dalda değiştireceği dosyaların birleşimi.

**Hangi kurallarla:** hem PR'ın hem hedef dalın listesi ve betikleriyle; ikisi de geçmelidir. Hedef dalda kapı dosyalarından biri yoksa (ilk terfi dahil) onay şarttır.

`main` dışındaki PR'larda iş `promotion-guard (not applicable)` adıyla görünür, engel oluşturmaz ve kritik yolları iş özetine (job summary) yazar (`report-critical.sh`; varsa hedef daldaki kopyası koşar). Sınıflandırma hem PR'ın hem hedef commit'in listesiyle yapılır; sınıflandırılamayan değişiklik kritik sayılır. `push` koşumlarında bir şey yapmaz.

## Sır taraması (`secret-scan`)

`scripts/ci/secret-scan.ts`; motor sabit sürümlü `gitleaks` (MIT, `scripts/ci/gitleaks.ts`). Sürüm arşivi her kullanımdan önce SHA-256 ile doğrulanır; arşiv yoksa veya özet tutmuyorsa kırmızıdır. Tarama ağa çıkmaz; indirme yalnız `pnpm gitleaks:install` ile olur (token gerekmez).

- **Ne okunur:** izlenen dosyalar (index ve çalışma ağacı) ve aralıktaki her commit'in eklediği veya değiştirdiği dosyalar, dosya adları, commit mesajı ve commit başlığı (author/committer adı ve e-postası), aralıktaki commit'leri gösteren annotated tag'lerin mesajı. Eklenip sonra silinen sır da bulgudur. İçerik git'ten doğrudan okunur: `.gitattributes`, `.gitleaksignore`, `.gitleaks.toml`, `gitleaks:allow` yorumu ve gitleaks'in dosya adı istisnaları taramayı etkilemez. gitleaks büyük dosyayı parça parça okurken sınırdaki değeri kaçırdığı için içerik ona 48 KB'lık, 8 KB örtüşen parçalar halinde verilir.
- **Aralık** (`git-range.ts`): PR'da `base..head`; `next`/`main` push'unda bütün geçmiş (squash commit mesajı dahil); diğer dallarda ve yerelde `next` ile ortak atadan itibaren; o da yoksa bütün geçmiş. `push` olayında ayrıca `github.event.before` klonda varsa ondan itibaren olan commit'ler de okunur. Sığ (shallow) klon veya bilinmeyen ref hatadır.
- **Kurallar:** `secret-rules.toml` (depo kuralları; her birinin testte pozitif örneği vardır) ve ayrıca gitleaks'in varsayılan kuralları. Parola adları (`PGPASSWORD`, `*_PASSWORD`, `password:`, `*_PASS`, `pwd`), SQL `PASSWORD '…'` ve `Authorization: Basic/Bearer` 8 karakterden itibaren aranır; `<password>`, `changeme`, `example`, `${…}` gibi yer tutucular bulgu değildir. `.env*` (`.env.example` dışında) ve `.secrets/` altındaki dosyalar da bulgudur.
- **Çıktı** değeri hiçbir zaman yazmaz: dosya, satır, commit, kural.
- **Sınırlar:** sıkıştırılmış veya şifrelenmiş içerik açılmaz. Öneksiz belirteçler (ör. Cloudflare, Hetzner) yalnız yanlarındaki addan tanınır. 8 KB'tan uzun tek bir değer parça sınırında bölünebilir. Tag push'u bu iş akışını başlatmaz: eski bir commit'e sonradan eklenen tag'in mesajı ancak bütün geçmiş taramasında okunur.

**İstisna eklemek** (yalnız yanlış alarm için): `node scripts/ci/secret-scan.ts --hashes` çıktısındaki özetle `scripts/ci/secret-allowlist.txt` dosyasına `<yol> <kural> <sha256> <gerekçe>` satırı eklenir (commit mesajı için yol `commit-message`). Yalnız yol veya yalnız kural istisnası yoktur; izlenen dosyalarda ve geçmişte hiçbir bulguya uymayan satır kırmızıdır. `forbidden-file` bulgusunun istisnası yoktur.

## Bağımlılık politikası (`dependency-policy`)

`scripts/ci/dependency-policy.ts`:

- **Ortam:** ayarları ezen `pnpm_config_*` / `npm_config_*` değişkeni varsa kırmızı (`gate.sh` bunu her adımdan önce de denetler).
- **pnpm ayarları** (dosyada ve etkin yapılandırmada): `minimumReleaseAge` ≥ 4320 ve strict, `saveExact`, `strictDepBuilds`, `blockExoticSubdeps: true`, `trustPolicy: no-downgrade`, `verifyDepsBeforeRun: error` (`pnpm run` kendiliğinden kurup lockfile'ı düzeltemez). `pnpm-workspace.yaml` yalnız izinli anahtarları taşır (`pnpm-env.ts` içindeki `WORKSPACE_KEYS`); başka her anahtar kırmızıdır. `allowBuilds` ve `patchedDependencies` girdisi gerekçe yorumu ister; yama dosyası `patches/` altında olmalıdır. `.pnpmfile.*` yasaktır. Ortamda `verify_deps_before_run` yalnız `false` veya `error` olabilir.
- **Belirteçler:** dış bağımlılık tam sürüm, workspace bağımlılığı `workspace:*`.
- **Lockfile:** manifestlerle uyumlu; her paket npm registry'den ve sha512 özetli.
- **Lisans:** `license-allowlist.json`. Listede olmayan veya bilinmeyen lisans kırmızı. İstisna paket adı, tam sürüm, lisans ve gerekçe ister; MPL yalnız `devOnly` (gönderilmeyen geliştirme aracı) olabilir ve üretim bağımlılığı çıkarsa kırmızıdır. Lockfile'da olup bu platformda kurulmayan her paketin `exceptions` içinde adı, tam sürümü, lisansı ve gerekçesiyle bir girdisi olmalıdır (`lightningcss` platform derlemeleri için tek `family` girdisi); çıktı bunları tek tek listeler. Audit koştuğunda bu lisanslar registry'den (`pnpm view`) doğrulanır; alınamazsa kırmızıdır. `packageManager` veya bir aracın sürümü yükseltildiğinde girdiler de güncellenir.
- **Bilinen açıklar:** `pnpm audit`, `high` ve `critical` kırmızı. Manifest, lockfile, `.npmrc`, lisans listesi veya istisna dosyası değiştiyse (ve aralık bütün geçmişse) koşar; koşmadığında çıktıda `audit NOT RUN` yazar. Registry'ye ulaşılamazsa kırmızıdır. Gecelik koşum H-05'te eklenecek. İstisna: `audit-exceptions.txt` içinde `<GHSA> <YYYY-AA-GG> <gerekçe>`; süresi geçen, 90 günden uzun veya artık raporda olmayan bir açığa ait satır kırmızıdır.
- **Çıktı:** URL içindeki kullanıcı bilgisi maskelenir; tam sürüm olmayan belirteç yazılmaz.
- **Rapor:** bağımlılık değiştiren commit'leri listeler, `chore(deps)` olmayanları işaretler (engellemez).

## SBOM

`pnpm sbom:generate` CycloneDX dosyasını `dist/sbom/ai-business-os.cdx.json` olarak yazar; boş, okunamayan veya `apps/*` üretim bağımlılıklarından biri eksik dosya kırmızıdır. CI `sbom` adlı artifact olarak yükler. İmzalı imaj SBOM'u H-12'dedir.

## Modül sınırını atlatan yüklemeler

`apps/**`, `packages/**`, `modules/**` içinde ESLint şunları reddeder: değişkenli `import()`/`require`, doğrudan çağrı dışında `require`, `node:module`/`vm`/`worker_threads`/`child_process`, `createRequire`, `getBuiltinModule`, `eval`, `new Function`, `new Worker`. Bu dizinlerde `eslint-disable` yorumları **hiçbir kural için** çalışmaz (`noInlineConfig`); gerçek bir ihtiyaç `eslint.config.js` değişikliğiyle (kritik yol) karşılanır. Bu bir statik denetimdir, sandbox değildir: takma adla erişim (ör. `const p = process`) yakalanmayabilir. `boundaries` adımı ayrıca denetlenmeyen üretilmiş klasörlerde izlenen kaynak dosyayı reddeder.

## Kalan riskler (tedarik zinciri kapıları)

- Tarama push'tan sonra koşar: sızan sır artık herkese açıktır; silmek yetmez, **iptal edilip yenilenmelidir**.
- İzin listesi değerin SHA-256 özetini yayımlar; kısa bir parolanın özeti tahmin edilebilir. Listeye eklemeden önce değeri iptal edin.
- Kodlanmış, bölünmüş veya sıkıştırılmış sırlar kaçabilir.
- Bir paket lisansını yanlış beyan edebilir.
- Sonradan yayımlanan açıklar, gecelik koşum (H-05) gelene kadar görülmez.
- Depo sahibi GitHub'ın kendi secret scanning ve push protection ayarlarını depo ayarlarından açmalıdır.

## İstisnaları kim onaylar

Kurallar, izin listeleri, istisna dosyaları ve kapı betikleri `scripts/ci/**` altındadır, yani kritik yoldur: değişiklik ayrı güvenlik incelemesi ister ve `main`'e yalnız depo sahibinin `owner-approved` etiketiyle geçer. PR'da kapılar **PR'ın kendi** betik ve kural dosyalarıyla koşar: bir PR kendi kapısını değiştirebilir; kapı dosyalarının kritik yol olmasının nedeni budur.

## Kurtarma

Bir koruyucu betiğin adı değiştirilirse veya bozuk bir koruyucu `main`'e ulaşırsa onay yolu kilitlenir. Bu durumda yalnız depo sahibi, branch protection ayarından zorunlu kontrolü geçici olarak kaldırabilir ve işin hemen ardından geri koymalıdır. Yeniden adlandırma iki terfide yapılır: önce yenisi eklenir, sonra eskisi kaldırılır.

## Yerelde çalıştırma

Taze bir klonda ilk `pnpm test`, sabit sürümlü gitleaks arşivini github.com'dan indirir (SHA-256 ile doğrulanır, `node_modules/.cache/gitleaks/` altında kalır). Ağ yoksa arşivi başka bir yerden getirip `GITLEAKS_ARCHIVE=<yol>` verin; özet yine doğrulanır.


```sh
pnpm install --frozen-lockfile     # önce: pnpm run kendiliğinden kurmaz
pnpm gate                          # tüm adımlar
bash scripts/ci/gate.sh lint format   # seçili adımlar
```

Veritabanı adımı Docker ister; `GATE_DB=1 pnpm gate` ile veya `bash scripts/ci/gate.sh db` ile koşar (karşılaştırma tabanı `DB_CHECK_BASE`, varsayılan `origin/next`).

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
